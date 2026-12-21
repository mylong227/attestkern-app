import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SessionEvent } from '../../src/host/kernel/contracts.ts';
import { OperationsRepository } from '../../src/apps/server/operations/OperationsRepository.ts';
import { Metrics } from '../../src/apps/server/services/Metrics.ts';
import { StorageRuntime } from '../../src/apps/server/storage/StorageRuntime.ts';

export interface SoakOptions {
  readonly iterations?: number | undefined;
  readonly durationMs?: number | undefined;
  readonly intervalMs?: number | undefined;
  readonly maxSessions?: number | undefined;
}

export interface SoakReport {
  readonly ok: true;
  readonly iterations: number;
  readonly durationMs: number;
  readonly targetDurationMs: number | null;
  readonly intervalMs: number;
  readonly recoveredRunningOperations: number;
  readonly persistedTerminalOperations: number;
  readonly maxSessions: number;
  readonly observedMaxSessions: number;
  readonly foldedLabels: number;
  readonly memory: {
    readonly rssStartBytes: number;
    readonly rssPeakBytes: number;
    readonly rssEndBytes: number;
    readonly heapUsedStartBytes: number;
    readonly heapUsedPeakBytes: number;
    readonly heapUsedEndBytes: number;
  };
  readonly scope: string;
}

/**
 * Bounded repeated storage/operation/metrics workload on an isolated temporary home.
 * It closes and reopens the real SQLite runtime every cycle so startup recovery runs.
 * This is a short engineering soak, not the full 24-hour release acceptance.
 */
export class SoakRunner {
  public async run(options: SoakOptions = {}): Promise<SoakReport> {
    const durationMs = this.positiveOptional(options.durationMs, 'durationMs');
    const explicitIterations = this.positiveOptional(options.iterations, 'iterations');
    if (durationMs !== undefined && explicitIterations !== undefined) {
      throw new Error('Choose either iterations or durationMs, not both');
    }
    const iterationsTarget = explicitIterations ?? (durationMs === undefined ? 100 : undefined);
    const intervalMs = this.nonNegative(options.intervalMs ?? (durationMs === undefined ? 0 : 1000), 'intervalMs');
    const maxSessions = this.positiveOptional(options.maxSessions, 'maxSessions') ?? 32;
    const home = mkdtempSync(join(tmpdir(), 'attestkern-soak-cycle-'));
    const workspace = join(home, 'workspace');
    const startedAt = Date.now();
    const metrics = new Metrics({ maxSessions });
    let previousOperationId: string | undefined;
    let iterations = 0;
    let recoveredRunningOperations = 0;
    let persistedTerminalOperations = 0;
    let observedMaxSessions = 0;
    let rssPeakBytes = 0;
    let heapUsedPeakBytes = 0;
    const sample = (): NodeJS.MemoryUsage => {
      const usage = process.memoryUsage();
      rssPeakBytes = Math.max(rssPeakBytes, usage.rss);
      heapUsedPeakBytes = Math.max(heapUsedPeakBytes, usage.heapUsed);
      return usage;
    };
    const initialMemory = sample();
    const deadline = durationMs === undefined ? undefined : startedAt + durationMs;
    try {
      while (iterationsTarget === undefined ? Date.now() < (deadline ?? 0) : iterations < iterationsTarget) {
        iterations += 1;
        const now = new Date().toISOString();
        const runtime = StorageRuntime.open({ home });
        try {
          const workspaceId = runtime.metadata.workspaceId(workspace);
          const repository = new OperationsRepository(runtime.database, runtime.metadata);
          const epoch = iterations;
          recoveredRunningOperations += repository.recover(workspaceId, epoch);
          if (previousOperationId !== undefined) {
            const previous = repository.require(previousOperationId);
            assertEqual(previous.state, 'needs_reconciliation', 'a running operation across restart must require reconciliation');
            persistedTerminalOperations += 1;
            repository.transition(previous.id, previous.version, 'failed', {
              error: {
                code: 'unavailable', message: 'bounded soak cycle finished; this attempt does not replay external work',
                retryable: false, effect: 'possible',
              },
            });
            assertEqual(repository.require(previous.id).state, 'failed', 'terminalized recovered operation');
          }
          const started = repository.start({
            workspaceId, workspaceRoot: workspace, kind: 'turn', idempotencyKey: `soak-cycle:${String(iterations)}`,
            input: { prompt: `bounded storage and recovery cycle ${String(iterations)}` }, ownerEpoch: epoch,
            sessionId: `soak-session-${String(iterations)}`, targetType: 'session', targetId: `soak-session-${String(iterations)}`,
          });
          if (!started.created) throw new Error('unique soak idempotency key must create a new operation');
          repository.transition(started.operation.id, started.operation.version, 'running');
          previousOperationId = started.operation.id;
          const eventBase = { id: `soak-event-${String(iterations)}`, sessionId: `soak-session-${String(iterations)}`, timestamp: now, payload: {} } as const;
          const assistant: SessionEvent = { ...eventBase, type: 'assistant' } as SessionEvent;
          const user: SessionEvent = { ...eventBase, id: `${eventBase.id}-user`, type: 'user' } as unknown as SessionEvent;
          metrics.recordEvent(assistant);
          metrics.recordEvent(user);
          metrics.recordToolCall(`untrusted-tool-${String(iterations)}`, iterations % 7);
          metrics.recordTokens(`untrusted-model-${String(iterations)}`, 2, 1);
          metrics.recordTurn(iterations % 13);
          const snapshot = metrics.snapshot();
          observedMaxSessions = Math.max(observedMaxSessions, snapshot.sessions);
          if (snapshot.sessions > maxSessions) throw new Error(`metrics sessions exceeded bound ${String(maxSessions)}`);
          const forbiddenLabel = Object.keys(snapshot.toolCalls).some((key) => key.startsWith('untrusted-tool-'));
          if (forbiddenLabel) throw new Error('untrusted tool label escaped into metrics snapshot');
        } finally {
          runtime.close();
        }
        sample();
        if (intervalMs > 0) await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, intervalMs));
      }
      if (iterations === 0) throw new Error('SoakRunner completed zero iterations; refusing a false pass');

      // Reopen once after the loop and terminalize its last running operation via recovery.
      const finalRuntime = StorageRuntime.open({ home });
      try {
        const repository = new OperationsRepository(finalRuntime.database, finalRuntime.metadata);
        const workspaceId = finalRuntime.metadata.workspaceId(workspace);
        recoveredRunningOperations += repository.recover(workspaceId, 1_000_000 + iterations);
        if (previousOperationId !== undefined) {
          const last = repository.require(previousOperationId);
          assertEqual(last.state, 'needs_reconciliation', 'final cycle recovery');
          repository.transition(last.id, last.version, 'failed', {
            error: {
              code: 'unavailable', message: 'final soak cycle recovery; no automatic replay',
              retryable: false, effect: 'possible',
            },
          });
          persistedTerminalOperations += 1;
        }
        const terminal = finalRuntime.database.get<{ count: number }>(
          "SELECT count(*) AS count FROM operations WHERE state='failed'",
        )?.count ?? 0;
        if (Number(terminal) !== persistedTerminalOperations) {
          throw new Error(`terminal operation count mismatch: ${String(terminal)} vs ${String(persistedTerminalOperations)}`);
        }
        const snapshot = metrics.snapshot();
        if (observedMaxSessions <= 0) throw new Error('metrics did not observe any sessions in soak');
        const finalMemory = sample();
        return {
          ok: true,
          iterations,
          durationMs: Date.now() - startedAt,
          targetDurationMs: durationMs ?? null,
          intervalMs,
          recoveredRunningOperations,
          persistedTerminalOperations,
          maxSessions,
          observedMaxSessions,
          foldedLabels: snapshot.foldedLabels ?? 0,
          memory: {
            rssStartBytes: initialMemory.rss,
            rssPeakBytes,
            rssEndBytes: finalMemory.rss,
            heapUsedStartBytes: initialMemory.heapUsed,
            heapUsedPeakBytes,
            heapUsedEndBytes: finalMemory.heapUsed,
          },
          scope: 'repeated SQLite migration/open/close, operation recovery without external replay, bounded metric labels and session cap; not a full 24-hour acceptance',
        };
      } finally {
        finalRuntime.close();
      }
    } finally {
      rmSync(resolve(home), { recursive: true, force: true });
    }
  }

  private positiveOptional(value: number | undefined, label: string): number | undefined {
    if (value === undefined) return undefined;
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${label} must be a positive integer`);
    return value;
  }

  private nonNegative(value: number, label: string): number {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label} must be a non-negative integer`);
    return value;
  }
}

function assertEqual<T>(actual: T, expected: T, label: string): void {
  if (actual !== expected) throw new Error(`${label}: expected ${String(expected)}, received ${String(actual)}`);
}

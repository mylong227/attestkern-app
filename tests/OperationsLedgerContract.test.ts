import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { OPERATION_TRANSITIONS, OPERATION_STATE_VALUES } from '@attestkern/app-contracts';
import { OperationsRepository } from '../src/apps/server/operations/OperationsRepository.ts';
import { OperationService } from '../src/apps/server/operations/OperationService.ts';
import { StorageRuntime } from '../src/apps/server/storage/StorageRuntime.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';

const scratch = (): string => mkdtempSync(join(tmpdir(), 'attestkern-operation-ledger-'));

test('state machine is explicit, terminal states never reopen, and every state has a row', () => {
  assert.deepEqual([...OPERATION_STATE_VALUES].sort(), Object.keys(OPERATION_TRANSITIONS).sort());
  for (const terminal of ['succeeded', 'failed', 'canceled', 'interrupted'] as const) {
    assert.deepEqual(OPERATION_TRANSITIONS[terminal], []);
  }
  for (const [from, tos] of Object.entries(OPERATION_TRANSITIONS)) {
    for (const to of tos) {
      if (from === 'succeeded' || from === 'failed' || from === 'canceled' || from === 'interrupted') {
        throw new Error(`终态 ${from} 不允许迁移到 ${to}`);
      }
    }
  }
});

test('start is idempotent on same digest, rejects changed input, and scopes reads to a workspace', () => {
  const home = scratch();
  const root = join(home, 'workspace');
  try {
    const storage = StorageRuntime.open({ home });
    try {
      const repo = new OperationsRepository(storage.database, storage.metadata);
      const mission = {
        workspaceId: storage.metadata.workspaceId(root), workspaceRoot: root, kind: 'turn',
        idempotencyKey: 'double-submit', input: { prompt: 'check the tree' }, ownerEpoch: 1,
      };
      const first = repo.start(mission);
      assert.equal(first.created, true);
      assert.equal(first.operation.state, 'queued');
      assert.equal(first.operation.version, 1);
      const duplicate = repo.start({ ...mission, input: { prompt: 'check the tree' } });
      assert.equal(duplicate.created, false);
      assert.equal(duplicate.operation.id, first.operation.id);
      assert.throws(
        () => repo.start({ ...mission, input: { prompt: 'different task' } }),
        (error: unknown) => error instanceof AppError && error.appCode === 'conflict',
      );
      assert.equal(repo.events(first.operation.id, 0, 100).length, 1);
      assert.throws(() => repo.requireForWorkspace(first.operation.id, 'another-workspace'), AppError);
    } finally {
      storage.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('running work becomes needs_reconciliation after restart, never replayed', () => {
  const home = scratch();
  const root = join(home, 'workspace');
  try {
    const storage = StorageRuntime.open({ home });
    try {
      const repo = new OperationsRepository(storage.database, storage.metadata);
      const input = {
        workspaceId: storage.metadata.workspaceId(root), workspaceRoot: root, kind: 'turn',
        input: { threadId: 'sess-1', prompt: 'do something' }, ownerEpoch: 1,
      };
      const started = repo.start(input);
      repo.transition(started.operation.id, 1, 'running');
      const recovered = repo.recover(input.workspaceId, 2);
      assert.equal(recovered, 1);
      const next = repo.require(started.operation.id);
      assert.equal(next.state, 'needs_reconciliation');
      assert.equal(next.error?.effect, 'possible');
      assert.equal(next.ownerEpoch, 2);
      assert.equal(next.version, 3);
      assert.equal(repo.recoveryCandidates(input.workspaceId, 2).some((record) => record.id === next.id), true);
      const events = repo.events(next.id, 0, 100);
      assert.deepEqual(events.map((event) => event.type), ['operation.queued', 'operation.running', 'operation.needs_reconciliation']);
    } finally {
      storage.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('service cancel reaches canceled only from runner completion, and reports busy signal effect', async () => {
  const home = scratch();
  const root = join(home, 'workspace');
  try {
    const storage = StorageRuntime.open({ home });
    try {
      const repo = new OperationsRepository(storage.database, storage.metadata);
      let release: (() => void) | undefined;
      let cancelled = 0;
      const redispatched: string[] = [];
      const service = new OperationService({
        repository: repo,
        workspaceId: () => storage.metadata.workspaceId(root),
        workspaceRoot: () => root,
        ownerEpoch: () => 7,
        execute: async (_operation, signal) => {
          await new Promise<void>((resolve, reject) => {
            release = resolve;
            signal.addEventListener('abort', () => reject(AppError.aborted('执行器确认取消')), { once: true });
          });
          return { completed: true };
        },
        cancelExecution: () => { cancelled += 1; },
        notify: (event) => { redispatched.push(event); },
      });
      const started = await service.start({ kind: 'turn', input: { prompt: 'long work' }, idempotencyKey: 'cancel-race' });
      while (repo.require(started.id).state === 'queued') await new Promise<void>((resolve) => setTimeout(resolve, 5));
      assert.equal(repo.require(started.id).state, 'running');
      const canceling = service.cancel(started.id);
      assert.equal(canceling.state, 'canceling');
      assert.equal(cancelled, 1);
      release?.();
      await service.awaitTerminal(started.id, undefined, 1000);
      const final = repo.require(started.id);
      assert.equal(final.state, 'canceled');
      assert.equal(final.error?.effect, 'possible');
      assert.equal(redispatched.includes('operation.canceled'), true);
      assert.equal(redispatched.every((event) => event.startsWith('operation.')), true);
      await service.close();
    } finally {
      storage.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { LocalDay } from '../src/host/kernel/util.ts';
import { SessionArchive } from '../src/apps/server/services/session/SessionArchive.ts';
import { SessionTokenUsage } from '../src/apps/server/services/session/SessionTokenUsage.ts';
import { QuotaService } from '../src/apps/server/services/QuotaService.ts';
import { QuotaStore } from '../src/apps/server/services/QuotaStore.ts';
import { DeliveryUsageCollector } from '../src/apps/server/services/delivery/DeliveryUsageCollector.ts';
import type { SessionEvent } from '../src/host/kernel/contracts.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

const MAX = Number.MAX_VALUE;
const now = new Date();
now.setHours(12, 0, 0, 0);
const today = now.toISOString();
const day = new LocalDay(now);

function archiveAt(directory: string): SessionArchive {
  return new SessionArchive({
    workspaceRoot: () => directory,
    storageLocation: () => directory,
    configuredStorageDir: () => undefined,
  });
}

function line(model: string, usage: unknown, timestamp = today): string {
  return JSON.stringify({ type: 'model', timestamp, payload: { model, usage } });
}

async function withArchive(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-token-usage-'));
  try { await run(directory); } finally { rmRfSync(directory); }
}

test('session usage rejects invalid token measurements without inventing or coercing usage', async () => {
  await withArchive(async (directory) => {
    const rows = [
      line('alpha', { promptTokens: 3, completionTokens: 2 }),
      line('alpha', { promptTokens: 0, completionTokens: 0 }),
      line('alpha', { promptTokens: -10, completionTokens: 3 }),
      line('alpha', { promptTokens: '7', completionTokens: 2 }),
      line('alpha', { promptTokens: 20, completionTokens: -5 }),
      line('alpha', { promptTokens: null, completionTokens: 2 }),
      line('beta', { completionTokens: 4 }),
      line('gamma', { promptTokens: MAX, completionTokens: 0 }),
      line('gamma', { promptTokens: MAX, completionTokens: 0 }),
      `{"type":"model","timestamp":${JSON.stringify(today)},"payload":{"model":"gamma","usage":{"promptTokens":1e309,"completionTokens":0}}}`,
      line('unreported', undefined),
      JSON.stringify({ type: 'tool', timestamp: today, payload: { usage: { promptTokens: 500, completionTokens: 500 } } }),
    ];
    writeFileSync(join(directory, 's1.jsonl'), [...rows, '{broken json'].join('\n') + '\n');
    const usage = await archiveAt(directory).usage() as {
      source: string;
      byModel: Record<string, { calls: number; prompt: number; completion: number; total: number }>;
      total: { calls: number; prompt: number; completion: number; total: number };
      sessions: { sessionId: string; calls: number; total: number }[];
    };
    assert.equal(usage.source, 'disk');
    assert.deepEqual(usage.byModel['alpha'], { calls: 6, prompt: 3, completion: 2, total: 5 });
    assert.deepEqual(usage.byModel['beta'], { calls: 1, prompt: 0, completion: 4, total: 4 });
    assert.deepEqual(usage.byModel['gamma'], { calls: 3, prompt: MAX, completion: 0, total: MAX });
    assert.equal('unreported' in usage.byModel, false);
    assert.equal(usage.total.calls, 10);
    assert.equal(usage.total.prompt, MAX);
    assert.equal(usage.total.completion, 6);
    assert.equal(usage.total.total, MAX);
    assert.equal(Number.isFinite(usage.total.total), true);
    assert.deepEqual(usage.sessions, [{ sessionId: 's1', calls: 10, total: MAX }]);
    assert.equal(Object.values(usage.byModel).every((row) => Object.values(row).every(Number.isFinite)), true);
  });
});

test('daily quota usage refuses negative or coerced samples while valid usage stays finite', async () => {
  await withArchive(async (directory) => {
    const rows = [
      line('alpha', { promptTokens: 3, completionTokens: 2 }),
      line('alpha', { promptTokens: 0, completionTokens: 0 }),
      line('alpha', { promptTokens: -10, completionTokens: 30 }),
      line('alpha', { promptTokens: '7', completionTokens: 2 }),
      line('alpha', { promptTokens: 20, completionTokens: -5 }),
      line('alpha', { promptTokens: [], completionTokens: 2 }),
      line('beta', { completionTokens: 4 }),
      line('alpha', { promptTokens: 100, completionTokens: 100 }, '2026-01-01T12:00:00.000Z'),
    ];
    writeFileSync(join(directory, 's1.jsonl'), rows.join('\n') + '\n');
    const archive = archiveAt(directory);
    assert.deepEqual(archive.dailyUsage(day), { byModel: { alpha: 5, beta: 4 }, total: 9 });
    // The archive cache must remain valid for later reads of the same day and other calendar days.
    assert.deepEqual(archive.dailyUsage(day), { byModel: { alpha: 5, beta: 4 }, total: 9 });
    assert.deepEqual(archive.dailyUsage(new LocalDay(new Date('2026-01-01T12:00:00.000Z'))), { byModel: { alpha: 200 }, total: 200 });

    const quotaStore = new QuotaStore(() => directory);
    quotaStore.write({ dailyTokens: 100 });
    const quota = new QuotaService({
      store: quotaStore,
      usage: archive,
      catalog: () => ({ activeModel: 'gpt-5', models: ['alpha', 'beta'] }),
      now: () => now,
    });
    const status = quota.status();
    assert.equal(status.effectiveTokens, 300);
    assert.equal(status.usedTokens, 9);
    assert.equal(status.models.find((row) => row.name === 'alpha')?.used, 5);
    assert.equal(status.models.find((row) => row.name === 'alpha')?.remainingPercent, 98);
    assert.equal(status.models.find((row) => row.name === 'beta')?.used, 4);
    assert.equal(Number.isFinite(status.usedTokens), true);
    assert.equal(status.models.every((row) => Number.isFinite(row.used) && Number.isFinite(row.remainingPercent)), true);
  });
});

test('token totals that overflow only after combining files stay finite while per-session amounts remain bounded', async () => {
  await withArchive(async (directory) => {
    writeFileSync(join(directory, 'a.jsonl'), line('alpha', { promptTokens: MAX, completionTokens: 0 }) + '\n');
    writeFileSync(join(directory, 'b.jsonl'), line('alpha', { promptTokens: MAX, completionTokens: 0 }) + '\n');
    const archive = archiveAt(directory);
    const usage = await archive.usage() as {
      byModel: Record<string, { calls: number; prompt: number; completion: number; total: number }>;
      total: { calls: number; prompt: number; completion: number; total: number };
      sessions: { sessionId: string; calls: number; total: number }[];
    };
    assert.deepEqual(usage.byModel['alpha'], { calls: 2, prompt: MAX, completion: 0, total: MAX });
    assert.deepEqual(usage.total, { calls: 2, prompt: MAX, completion: 0, total: MAX });
    assert.equal(usage.sessions.length, 2);
    assert.equal(usage.sessions.every((row) => row.calls === 1 && row.total === MAX), true);
    assert.deepEqual(archive.dailyUsage(day), { byModel: { alpha: MAX }, total: MAX });
    for (const amount of [usage.total.prompt, usage.total.completion, usage.total.total, archive.dailyUsage(day).total]) {
      assert.equal(Number.isFinite(amount), true);
    }
  });
});

test('invalid token sums cannot enter a validated accumulator or overflow its total', () => {
  assert.equal(SessionTokenUsage.fromParts(-1, 0), undefined);
  assert.equal(SessionTokenUsage.fromParts('4', 0), undefined);
  assert.equal(SessionTokenUsage.fromParts(MAX, MAX), undefined);
  const first = SessionTokenUsage.fromParts(MAX, 0)!;
  assert.equal(first.total, MAX);
  assert.equal(first.plus(first), undefined);
  assert.equal(SessionTokenUsage.fromParts(0, 0)?.total, 0);
  assert.equal(SessionTokenUsage.add(MAX, MAX), undefined);
});

test('delivery usage keeps reported and estimated totals finite and preserves their status independently', () => {
  const usage = (value: unknown): SessionEvent => ({ type: 'model', payload: { usage: value } }) as unknown as SessionEvent;
  assert.deepEqual(DeliveryUsageCollector.from([]), { status: 'not_reported' });
  assert.deepEqual(DeliveryUsageCollector.fromUsage({ promptTokens: 12 }), { status: 'reported', inputTokens: 12 });
  assert.deepEqual(DeliveryUsageCollector.fromUsage({ promptTokens: 3, completionTokens: 4, estimated: true }), {
    status: 'estimated', estimatedInputTokens: 3, estimatedOutputTokens: 4,
  });
  assert.deepEqual(DeliveryUsageCollector.from([usage({ promptTokens: 3, completionTokens: 4 }), usage({ estimated: true, promptTokens: 5, completionTokens: 6 })]), {
    status: 'reported', inputTokens: 3, outputTokens: 4, estimatedInputTokens: 5, estimatedOutputTokens: 6,
  });
  // Strings, negative values, null entries, arrays and non-finite numbers are not measurements.
  for (const bad of [-1, NaN, Infinity, -Infinity, '9', true, [], null]) {
    assert.deepEqual(DeliveryUsageCollector.fromUsage({ promptTokens: bad, completionTokens: 3 }), {
      status: 'reported', outputTokens: 3,
    });
  }
  assert.deepEqual(DeliveryUsageCollector.fromUsage({ inputTokens: 4, outputTokens: 0, estimated: false }), {
    status: 'reported', inputTokens: 4, outputTokens: 0,
  });
  const reported = { promptTokens: MAX, completionTokens: 0 };
  // A large but finite first sample is retained. An overflowing input keeps its prior value,
  // while an independently valid output in the same sample can still accumulate.
  const combined = DeliveryUsageCollector.from([usage(reported), usage(reported)]);
  assert.deepEqual(combined, { status: 'reported', inputTokens: MAX, outputTokens: 0 });
  assert.deepEqual(DeliveryUsageCollector.fromUsage(reported), { status: 'reported', inputTokens: MAX, outputTokens: 0 });
  assert.equal(Number.isFinite(combined.inputTokens), true);
  assert.deepEqual(DeliveryUsageCollector.from([usage(reported), usage({ promptTokens: 1, completionTokens: 3 })]), {
    status: 'reported', inputTokens: MAX, outputTokens: 3,
  });
  assert.deepEqual(DeliveryUsageCollector.from([usage({ promptTokens: 1, completionTokens: 2 }), usage({ promptTokens: MAX, completionTokens: 3 })]), {
    status: 'reported', inputTokens: MAX, outputTokens: 5,
  });
  const estimate = { estimated: true, promptTokens: MAX - 1, completionTokens: 2 };
  assert.deepEqual(DeliveryUsageCollector.from([usage(estimate), usage(estimate)]), {
    status: 'estimated', estimatedInputTokens: MAX - 1, estimatedOutputTokens: 4,
  });
  // Invalid reported values do not suppress a valid estimate or fabricate a reported total.
  assert.deepEqual(DeliveryUsageCollector.from([usage({ estimated: true, promptTokens: 4, completionTokens: 2 }), usage({ promptTokens: -1, completionTokens: NaN })]), {
    status: 'estimated', estimatedInputTokens: 4, estimatedOutputTokens: 2,
  });
  assert.deepEqual(DeliveryUsageCollector.from([usage({ promptTokens: -1, completionTokens: NaN }), usage({ estimated: true, promptTokens: 4, completionTokens: 2 })]), {
    status: 'estimated', estimatedInputTokens: 4, estimatedOutputTokens: 2,
  });
});

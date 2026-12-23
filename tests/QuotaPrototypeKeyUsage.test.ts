import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { QuotaService } from '../src/apps/server/services/QuotaService.ts';
import { QuotaStore } from '../src/apps/server/services/QuotaStore.ts';
import { SessionArchive } from '../src/apps/server/services/session/SessionArchive.ts';
import { LocalDay } from '../src/host/kernel/util.ts';

const noon = new Date(2026, 11, 23, 12, 0, 0);

function modelEvent(model: string, usage: unknown): string {
  return JSON.stringify({ type: 'model', timestamp: noon.toISOString(), payload: { model, usage } });
}

async function realQuota(directory: string): Promise<QuotaService> {
  const sessions = join(directory, '.attestkern', 'sessions');
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, 'today.jsonl'), [
    modelEvent('constructor', { promptTokens: 3, completionTokens: 2 }),
    modelEvent('hasOwnProperty', { promptTokens: 4, completionTokens: 1 }),
    modelEvent('gpt-5', { promptTokens: 6, completionTokens: 4 }),
    modelEvent('__proto__', { promptTokens: 7, completionTokens: 2 }),
  ].join('\n') + '\n', 'utf8');
  const store = new QuotaStore(() => directory);
  store.write({ dailyTokens: 100 });
  const archive = new SessionArchive({
    workspaceRoot: () => directory,
    storageLocation: () => sessions,
    configuredStorageDir: () => undefined,
  });
  const usage = archive.dailyUsage(new LocalDay(noon)).byModel;
  assert.deepEqual(Object.entries(usage), [
    ['constructor', 5],
    ['hasOwnProperty', 5],
    ['gpt-5', 10],
    ['__proto__', 9],
  ], 'real archive accepts prototype-like model names as ordinary own model keys');
  assert.equal(Object.getPrototypeOf(usage), Object.prototype);
  return new QuotaService({
    store,
    usage: archive,
    models: () => ['constructor', 'hasOwnProperty', 'gpt-5', '__proto__', 'toString', 'valueOf', 'isPrototypeOf'],
    activeModel: () => 'gpt-5',
    now: () => noon,
  });
}

test('catalog names colliding with Object.prototype never surface inherited values in real quota rows', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-quota-prototype-'));
  try {
    const status = (await realQuota(directory)).status();
    assert.equal(status.dailyTokens, 100);
    assert.equal(status.effectiveTokens, 300);
    assert.equal(status.planModel, 'gpt-5');
    assert.equal(status.usedTokens, 29);
    assert.equal(status.remainingPercent, 99, 'aggregate quota arithmetic is unaffected: (2100 - 29) / 2100');
    assert.deepEqual(status.models.map((row) => [row.name, row.used, row.remainingPercent]), [
      ['constructor', 5, 98],
      ['hasOwnProperty', 5, 98],
      ['gpt-5', 10, 97],
      ['__proto__', 9, 97],
      ['toString', 0, 100],
      ['valueOf', 0, 100],
      ['isPrototypeOf', 0, 100],
    ]);
    const serialized = JSON.stringify(status);
    assert.equal(serialized.includes('"used":{}'), false);
    assert.equal(serialized.includes('null'), false);
    for (const row of status.models) {
      assert.equal(typeof row.used, 'number');
      assert.equal(Number.isFinite(row.remainingPercent), true);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('unused prototype-like catalog names get an own zero row even when stored usage has no such key', () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-quota-prototype-empty-'));
  try {
    const store = new QuotaStore(() => directory);
    store.write({ dailyTokens: 100 });
    const archive = {
      dailyUsage: () => ({ byModel: {} as Record<string, number>, total: 0 }),
    } as unknown as SessionArchive;
    const service = new QuotaService({
      store,
      usage: archive,
      models: () => ['toString', 'constructor', 'gpt-5'],
      activeModel: () => undefined,
      now: () => noon,
    });
    const status = service.status();
    assert.deepEqual(status.models, [
      { name: 'toString', used: 0, limit: 300, remainingPercent: 100 },
      { name: 'constructor', used: 0, limit: 300, remainingPercent: 100 },
      { name: 'gpt-5', used: 0, limit: 300, remainingPercent: 100 },
    ]);
    assert.equal(status.usedTokens, 0);
    assert.equal(status.remainingPercent, 100);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('valid own usage values remain unchanged while malformed or inherited lookalikes do not leak through', () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-quota-prototype-own-'));
  try {
    const store = new QuotaStore(() => directory);
    store.write({ dailyTokens: 100 });
    const byModel: Record<string, number> = Object.assign(Object.create({ gpt: 99, toString: 88 }), { gpt: 10 });
    let getterReads = 0;
    Object.defineProperty(byModel, 'hidden', { get() { getterReads += 1; return 42; }, enumerable: false });
    Object.defineProperty(byModel, 'safeHidden', { value: 2, enumerable: false });
    const service = new QuotaService({
      store,
      usage: { dailyUsage: () => ({ byModel, total: 10 }) } as unknown as SessionArchive,
      models: () => ['gpt', 'toString', 'hidden', 'safeHidden'],
      activeModel: () => 'gpt',
      now: () => noon,
    });
    const rows = service.status().models;
    assert.deepEqual(rows.map((row) => [row.name, row.used]), [
      ['gpt', 10], ['toString', 0], ['hidden', 0], ['safeHidden', 2],
    ]);
    assert.equal(getterReads, 0, 'projection does not invoke an accessor while reading a row');
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { QuotaService } from '../src/apps/server/services/QuotaService.ts';
import { QuotaStore } from '../src/apps/server/services/QuotaStore.ts';
import { SessionArchive } from '../src/apps/server/services/session/SessionArchive.ts';
import { LocalDay } from '../src/host/kernel/util.ts';

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

function withWorkspace(run: (workspace: string) => Promise<void> | void): Promise<void> | void {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-quota-bound-'));
  try {
    const result = run(workspace);
    if (result instanceof Promise) return result.finally(() => rmSync(workspace, { recursive: true, force: true }));
  } catch (error) {
    rmSync(workspace, { recursive: true, force: true });
    throw error;
  }
  rmSync(workspace, { recursive: true, force: true });
}

function quotaServiceAt(workspace: string, store: QuotaStore): QuotaService {
  const archive = new SessionArchive({
    workspaceRoot: () => workspace,
    storageLocation: () => join(workspace, '.attestkern', 'sessions'),
    configuredStorageDir: () => undefined,
  });
  return new QuotaService({
    store,
    usage: archive,
    models: () => ['gpt-5'],
    activeModel: () => 'gpt-5',
    now: () => new Date(2026, 11, 22, 12, 0, 0),
  });
}

test('quota store rejects values that would persist as zero or overflow and falls back on corrupt settings', async () => {
  await withWorkspace((workspace) => {
    const store = new QuotaStore(() => workspace);
    assert.deepEqual(store.read(), { dailyTokens: 1_000_000 }, 'missing file uses the default daily budget');
    assert.deepEqual(store.write({ dailyTokens: 1.9 }), { dailyTokens: 1 });
    assert.deepEqual(JSON.parse(readFileSync(store.filePath(), 'utf8')), { dailyTokens: 1 });
    assert.deepEqual(store.read(), { dailyTokens: 1 });
    assert.deepEqual(store.write({ dailyTokens: MAX_SAFE }), { dailyTokens: MAX_SAFE });
    assert.deepEqual(store.read(), { dailyTokens: MAX_SAFE });
    const preserved = readFileSync(store.filePath());
    for (const invalid of [0, -1, 0.5, 0.9999, Number.NaN, Infinity, -Infinity, MAX_SAFE + 1, Number.MAX_VALUE, '500' as unknown as number]) {
      assert.throws(
        () => store.write({ dailyTokens: invalid }),
        (error: unknown) => error instanceof AppError && error.appCode === 'validation_failed',
        `reject invalid quota budget: ${String(invalid)}`,
      );
      assert.deepEqual(readFileSync(store.filePath()), preserved);
      assert.deepEqual(store.read(), { dailyTokens: MAX_SAFE });
    }
    // Legacy/corrupt file values degrade to the default without rewriting their original bytes.
    for (const raw of ['{"dailyTokens":0.5}', '{"dailyTokens":0}', '{"dailyTokens":-10}', '{"dailyTokens":1e309}',
      `{"dailyTokens":${MAX_SAFE + 1}}`, '{"dailyTokens":"10"}']) {
      writeFileSync(store.filePath(), raw);
      assert.deepEqual(store.read(), { dailyTokens: 1_000_000 }, raw);
      assert.equal(readFileSync(store.filePath(), 'utf8'), raw);
    }
    writeFileSync(store.filePath(), '{"dailyTokens":3.9}');
    assert.deepEqual(store.read(), { dailyTokens: 3 }, 'finite legacy positive settings keep the floor semantics');
    assert.equal(readFileSync(store.filePath(), 'utf8'), '{"dailyTokens":3.9}');
  });
});

test('quota updates normalize fractional budgets and keep effective limits finite with real local usage storage', async () => {
  await withWorkspace(async (workspace) => {
    const store = new QuotaStore(() => workspace);
    store.write({ dailyTokens: 100 });
    const service = quotaServiceAt(workspace, store);
    const normalized = service.update({ dailyTokens: 1.9 });
    assert.deepEqual({ daily: normalized.dailyTokens, effective: normalized.effectiveTokens }, { daily: 1, effective: 3 });
    assert.equal(store.read().dailyTokens, 1);

    const large = service.update({ dailyTokens: MAX_SAFE });
    assert.equal(large.dailyTokens, MAX_SAFE);
    assert.equal(large.effectiveTokens, MAX_SAFE * 3);
    assert.equal(large.source, 'local-budget');
    assert.equal(large.plan.id, 'pro');
    assert.equal(large.models[0]?.limit, MAX_SAFE * 3);
    const statusValues = [
      large.dailyTokens, large.effectiveTokens, large.usedTokens, large.remainingPercent,
      ...large.models.flatMap((row) => [row.used, row.limit, row.remainingPercent]),
    ];
    assert.equal(statusValues.every((value) => Number.isFinite(value)), true, JSON.stringify(large));
    const saved = readFileSync(store.filePath(), 'utf8');
    for (const invalid of [0, -1, 0.5, Number.NaN, Infinity, MAX_SAFE + 1, Number.MAX_VALUE]) {
      assert.throws(
        () => service.update({ dailyTokens: invalid }),
        (error: unknown) => error instanceof AppError && error.appCode === 'validation_failed',
        `quota update rejects ${String(invalid)}`,
      );
      assert.equal(readFileSync(store.filePath(), 'utf8'), saved);
      assert.equal(service.status().dailyTokens, MAX_SAFE);
      assert.equal(service.status().effectiveTokens, MAX_SAFE * 3);
    }
    assert.equal(new LocalDay(new Date(2026, 11, 22, 12, 0, 0)).key, service.status().dayKey);
  });
});

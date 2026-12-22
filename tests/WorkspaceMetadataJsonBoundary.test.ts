import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { QuotaStore } from '../src/apps/server/services/QuotaStore.ts';
import { SessionModeStore } from '../src/apps/server/services/session/SessionModeStore.ts';
import { StorageRuntime } from '../src/apps/server/storage/StorageRuntime.ts';

type MetadataRow = {
  namespace: string;
  key: string;
  value_json: string;
  version: number;
  updated_at: string;
};

function corruptMetadata(error: unknown): boolean {
  assert.ok(error instanceof AppError);
  if (!(error instanceof AppError)) return false;
  assert.equal(error.appCode, 'internal');
  assert.equal(error.effect, 'none');
  assert.equal(error.retryable, false);
  assert.equal(error.message, '工作区状态记录损坏，已保留原数据');
  return true;
}

test('corrupt SQLite workspace metadata fails with one bounded error across direct reads and dependent stores, without modifying rows', () => {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-metadata-json-corrupt-'));
  const workspace = join(home, 'workspace');
  mkdirSync(workspace);
  const storage = StorageRuntime.open({ home });
  try {
    const quota = new QuotaStore(() => workspace, storage.metadata);
    const modes = new SessionModeStore(() => workspace, storage.metadata);
    quota.write({ dailyTokens: 2468 });
    modes.set('session-one', { goal: 'keep working', planMode: true, sketchMode: false });
    modes.set('session-two', { goal: 'neighbor remains readable', planMode: false, sketchMode: true });
    const workspaceId = storage.metadata.workspaceId(workspace);
    const rows = (): MetadataRow[] => storage.database.all<MetadataRow>(
      'SELECT namespace,key,value_json,version,updated_at FROM workspace_kv WHERE workspace_id=? ORDER BY namespace,key',
      workspaceId,
    );
    const setRaw = (namespace: string, key: string, raw: string): void => {
      storage.database.run(
        'UPDATE workspace_kv SET value_json=? WHERE workspace_id=? AND namespace=? AND key=?',
        raw, workspaceId, namespace, key,
      );
    };
    const marker = 'workspace-metadata-secret-sentinel';
    const malformed: readonly [string, string][] = [
      ['plain text', marker],
      ['truncated object', `{"dailyTokens":1234,"secret":"${marker}"`],
      ['trailing garbage', `{"dailyTokens":1234} ${marker}`],
      ['bad escape', `"${marker}\\q"`],
      ['BOM before object', `\ufeff${JSON.stringify({ dailyTokens: 1234, marker })}`],
    ];
    for (const [label, raw] of malformed) {
      setRaw('quota', 'settings', raw);
      setRaw('session-mode', 'session-one', raw);
      const before = rows();
      assert.equal(before.some((row) => row.value_json === raw), true, label);
      const attempts: readonly [string, () => unknown][] = [
        ['metadata.read', () => storage.metadata.read(workspace, 'quota', 'settings')],
        ['metadata.read mode', () => storage.metadata.read(workspace, 'session-mode', 'session-one')],
        ['quota.read', () => quota.read()],
        ['quota.write', () => quota.write({ dailyTokens: 1357 })],
        ['modes.get', () => modes.get('session-one')],
        ['modes.set', () => modes.set('session-one', { planMode: false })],
        ['modes.clear', () => modes.clear('session-one')],
      ];
      for (const [operation, attempt] of attempts) {
        assert.throws(attempt, (error: unknown) => {
          const bounded = corruptMetadata(error);
          if (error instanceof Error) {
            assert.equal(error.message.includes(marker), false, `${label} ${operation} must not echo raw content`);
            assert.equal(/Unexpected|position|JSON|escape|token/iu.test(error.message), false, `${label} ${operation} must not echo parser details`);
          }
          return bounded;
        }, `${label} ${operation}`);
      }
      assert.deepEqual(rows(), before, `${label} must preserve corrupt bytes, versions and unrelated rows`);
      assert.equal(modes.get('session-two').goal, 'neighbor remains readable', label);
    }
    // Restoring decodable values recovers normal reads and writes in the same open runtime.
    setRaw('quota', 'settings', JSON.stringify({ dailyTokens: 1800 }));
    setRaw('session-mode', 'session-one', JSON.stringify({ goal: 'recovered', planMode: true, sketchMode: false }));
    assert.deepEqual(quota.read(), { dailyTokens: 1800 });
    assert.deepEqual(quota.write({ dailyTokens: 1900 }), { dailyTokens: 1900 });
    assert.deepEqual(quota.read(), { dailyTokens: 1900 });
    assert.deepEqual(modes.get('session-one'), { goal: 'recovered', planMode: true, sketchMode: false });
    assert.deepEqual(modes.set('session-one', { planMode: false }), { goal: 'recovered', planMode: false, sketchMode: false });
    assert.deepEqual(modes.get('session-two'), { goal: 'neighbor remains readable', planMode: false, sketchMode: true });
  } finally {
    storage.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('valid workspace metadata still preserves ordinary JSON values and missing rows remain distinguishable', () => {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-metadata-json-values-'));
  const workspace = join(home, 'workspace');
  mkdirSync(workspace);
  const storage = StorageRuntime.open({ home });
  try {
    assert.equal(storage.metadata.read(workspace, 'quota', 'missing'), undefined);
    const cases: readonly [string, unknown][] = [
      ['object', { dailyTokens: 42, enabled: true }],
      ['array', ['a', 1, null]],
      ['null', null],
      ['string', ' plain text '],
      ['number', 7],
      ['boolean', false],
    ];
    for (const [key, value] of cases) {
      storage.metadata.write(workspace, 'legacy-shape', key, value);
      assert.deepEqual(storage.metadata.read(workspace, 'legacy-shape', key), value);
    }
    const quota = new QuotaStore(() => workspace, storage.metadata);
    const modes = new SessionModeStore(() => workspace, storage.metadata);
    assert.deepEqual(quota.read(), { dailyTokens: 1_000_000 }, 'missing quota metadata keeps the default budget');
    assert.deepEqual(quota.write({ dailyTokens: 4200 }), { dailyTokens: 4200 });
    assert.deepEqual(quota.read(), { dailyTokens: 4200 });
    assert.deepEqual(modes.get('absent'), { goal: '', planMode: false, sketchMode: false });
    assert.deepEqual(modes.set('s', { goal: '  trim goal  ', sketchMode: true }), { goal: 'trim goal', planMode: false, sketchMode: true });
    assert.deepEqual(modes.get('s'), { goal: 'trim goal', planMode: false, sketchMode: true });
    assert.deepEqual(modes.clear('s'), { goal: '', planMode: false, sketchMode: false });
    assert.deepEqual(modes.get('s'), { goal: '', planMode: false, sketchMode: false });
  } finally {
    storage.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

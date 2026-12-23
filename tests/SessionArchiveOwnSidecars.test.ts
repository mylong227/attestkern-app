import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { SessionArchive } from '../src/apps/server/services/session/SessionArchive.ts';
import { SessionRanking } from '../src/apps/server/services/session/SessionRanking.ts';

interface SessionList {
  readonly sessions: ReadonlyArray<{ readonly sessionId: string; readonly label: unknown }>;
}

const at = Date.now() - 60_000;

function archiveWith(ids: readonly string[]): { readonly archive: SessionArchive; readonly root: string } {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-archive-own-sidecars-'));
  for (const [index, id] of ids.entries()) {
    const path = join(root, `${id}.jsonl`);
    writeFileSync(path, JSON.stringify({
      type: 'session_meta',
      timestamp: new Date(at + index * 1000).toISOString(),
      payload: { workspace: root },
    }) + '\n', 'utf8');
    const stamp = new Date(at + index * 1000);
    utimesSync(path, stamp, stamp);
  }
  return {
    root,
    archive: new SessionArchive({
      workspaceRoot: () => root,
      storageLocation: () => root,
      configuredStorageDir: () => undefined,
    }),
  };
}

function labelsOf(list: SessionList): ReadonlyArray<readonly [string, unknown]> {
  return list.sessions
    .map(({ sessionId, label }): readonly [string, unknown] => [sessionId, label])
    .sort(([a], [b]) => a.localeCompare(b));
}

test('real archive list shows custom prototype-like titles across fresh readers and clearing preserves the rest', async () => {
  const { archive, root } = archiveWith(['__proto__', 'constructor', 'toString', 'normal']);
  try {
    assert.deepEqual(labelsOf(await archive.list() as SessionList), [
      ['__proto__', ''], ['constructor', ''], ['normal', ''], ['toString', ''],
    ], 'absent titles retain the archive strings instead of inherited prototype values');
    assert.deepEqual(archive.rename('__proto__', ' proto title '), { ok: true });
    assert.deepEqual(archive.rename('constructor', 'ctor title'), { ok: true });
    assert.deepEqual(archive.rename('normal', 'ordinary title'), { ok: true });
    const titleFile = join(root, 'sessions.meta.json');
    const stored = JSON.parse(readFileSync(titleFile, 'utf8')) as Record<string, unknown>;
    assert.equal(Object.hasOwn(stored, '__proto__'), true, 'own __proto__ title reaches the JSON file');
    assert.equal(Object.getPrototypeOf(stored), Object.prototype, 'storing a title must not modify the map prototype');
    assert.equal(stored['__proto__'], 'proto title');
    assert.equal(stored['constructor'], 'ctor title');
    assert.equal(stored['normal'], 'ordinary title');
    const reread = await new SessionArchive({
      workspaceRoot: () => root,
      storageLocation: () => root,
      configuredStorageDir: () => undefined,
    }).list() as SessionList;
    assert.deepEqual(labelsOf(reread), [
      ['__proto__', 'proto title'], ['constructor', 'ctor title'], ['normal', 'ordinary title'], ['toString', ''],
    ]);
    // Clearing an existing title deletes its own key without touching the others or leaving undefined inherited lookups.
    assert.deepEqual(archive.rename('__proto__', '  '), { ok: true });
    const cleared = JSON.parse(readFileSync(titleFile, 'utf8')) as Record<string, unknown>;
    assert.equal(Object.hasOwn(cleared, '__proto__'), false);
    assert.equal(cleared['constructor'], 'ctor title');
    assert.deepEqual(labelsOf(await archive.list() as SessionList), [
      ['__proto__', ''], ['constructor', 'ctor title'], ['normal', 'ordinary title'], ['toString', ''],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('legacy title file containing an own __proto__ title is read and survives unrelated renames', async () => {
  const { archive, root } = archiveWith(['__proto__', 'constructor', 'normal']);
  try {
    const raw = JSON.stringify({ rev: 7, ['__proto__']: 'stored proto', ['constructor']: 'stored ctor', normal: 'stored normal' });
    writeFileSync(join(root, 'sessions.meta.json'), raw, 'utf8');
    const initial = await archive.list() as SessionList;
    assert.deepEqual(labelsOf(initial), [
      ['__proto__', 'stored proto'], ['constructor', 'stored ctor'], ['normal', 'stored normal'],
    ]);
    assert.deepEqual(archive.rename('normal', 'changed normal'), { ok: true });
    const reread = await archive.list() as SessionList;
    assert.deepEqual(labelsOf(reread), [
      ['__proto__', 'stored proto'], ['constructor', 'stored ctor'], ['normal', 'changed normal'],
    ]);
    const stored = JSON.parse(readFileSync(join(root, 'sessions.meta.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(stored['rev'], 8);
    assert.equal(Object.getOwnPropertyDescriptor(stored, '__proto__')?.value, 'stored proto');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('real archive list and reorder persist an own __proto__ rank without disturbing the other ranks', async () => {
  const { archive, root } = archiveWith(['__proto__', 'constructor', 'toString', 'normal']);
  try {
    const orderFile = join(root, 'sessions.order.json');
    writeFileSync(orderFile, JSON.stringify({
      v: 2, rev: 4, at: at + 5000,
      rank: { ['__proto__']: 0, constructor: 1, toString: 2, normal: 3 },
    }), 'utf8');
    const listed = (await archive.list() as SessionList).sessions.map((s) => s.sessionId);
    assert.deepEqual(listed, ['__proto__', 'constructor', 'toString', 'normal'],
      'a persisted explicit __proto__ rank must be honored');
    assert.deepEqual(archive.reorder(['__proto__', 'normal', 'constructor', 'toString']), { ok: true });
    const raw = JSON.parse(readFileSync(orderFile, 'utf8')) as { rank: Record<string, unknown>; rev: number };
    assert.equal(Object.getPrototypeOf(raw.rank), Object.prototype);
    assert.deepEqual(Object.entries(raw.rank), [
      ['__proto__', 0], ['normal', 1], ['constructor', 2], ['toString', 3],
    ]);
    assert.equal(raw.rev, 5);
    assert.deepEqual((await archive.list() as SessionList).sessions.map((s) => s.sessionId),
      ['__proto__', 'normal', 'constructor', 'toString']);
    assert.deepEqual(archive.reorder(['normal', 'constructor']), { ok: true });
    const partial = JSON.parse(readFileSync(orderFile, 'utf8')) as { rank: Record<string, unknown> };
    assert.deepEqual(Object.entries(partial.rank), [
      ['normal', 0], ['constructor', 1], ['__proto__', 2], ['toString', 3],
    ], 'unsubmitted own __proto__ rank stays behind the new ordering like any other ID');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('ranking parse and densify keep prototype-named session IDs as own entries and reject inherited rank lookalikes', () => {
  const legacy = SessionRanking.parse(['toString', 7, '__proto__', 'normal']);
  assert.deepEqual(Object.entries(legacy.rank), [['toString', 0], ['__proto__', 2], ['normal', 3]]);
  assert.equal(Object.getPrototypeOf(legacy.rank), Object.prototype);
  const persisted = SessionRanking.parse(JSON.parse(
    '{"rank":{"constructor":1,"__proto__":0,"toString":2,"normal":3,"bad":"0","nan":1e309},"at":100}',
  ) as unknown);
  assert.deepEqual(Object.entries(persisted.rank), [
    ['constructor', 1], ['__proto__', 0], ['toString', 2], ['normal', 3],
  ]);
  const densified = SessionRanking.densify(['__proto__', 'normal'], persisted, 200);
  assert.deepEqual(Object.entries(densified.rank), [
    ['__proto__', 0], ['normal', 1], ['constructor', 2], ['toString', 3],
  ]);
  assert.deepEqual(SessionRanking.parse(densified), densified);
  assert.deepEqual(SessionRanking.sortKey(densified.rank['__proto__'], at, 200), [1, 0]);
  const protoLookalike = SessionRanking.parse({ rank: Object.create({ absent: 0 }), at: 50 });
  assert.deepEqual(Object.entries(protoLookalike.rank), []);
  const onlyInheritedDensified = SessionRanking.densify(['__proto__', 'toString'], protoLookalike, 60);
  assert.deepEqual(Object.entries(onlyInheritedDensified.rank), [['__proto__', 0], ['toString', 1]]);
  assert.equal(Object.getPrototypeOf(onlyInheritedDensified.rank), Object.prototype);
});

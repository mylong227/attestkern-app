import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { SessionModeStore } from '../src/apps/server/services/session/SessionModeStore.ts';
import { StorageRuntime } from '../src/apps/server/storage/StorageRuntime.ts';

const EMPTY = { goal: '', planMode: false, sketchMode: false };
const prototypeNames = ['__proto__', 'constructor', 'toString', 'hasOwnProperty'] as const;

test('legacy session modes isolate own entries for prototype-like IDs across set, read and clear', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-session-mode-prototype-'));
  try {
    const store = new SessionModeStore(() => root);
    const file = store.filePath();
    for (const id of prototypeNames) {
      assert.deepEqual(store.get(id), EMPTY, `inherited ${id} must not look like stored mode`);
      assert.deepEqual(store.clear(id), EMPTY);
      assert.equal(existsSync(file), false, `clearing absent ${id} must not create storage`);
    }
    assert.deepEqual(store.set('ordinary', { goal: 'keep sibling', planMode: true }), {
      goal: 'keep sibling', planMode: true, sketchMode: false,
    });
    const expected = new Map<string, { goal: string; planMode: boolean; sketchMode: boolean }>([
      ['ordinary', { goal: 'keep sibling', planMode: true, sketchMode: false }],
    ]);
    for (const [index, id] of prototypeNames.entries()) {
      const next = { goal: `mode ${id}`, planMode: index % 2 === 0, sketchMode: index % 2 === 1 };
      assert.deepEqual(store.set(id, next), next);
      expected.set(id, next);
      for (const [name, value] of expected) {
        assert.deepEqual(new SessionModeStore(() => root).get(name), value, `fresh read of ${name} after set ${id}`);
      }
      const stored = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      assert.deepEqual(Object.keys(stored), [...expected.keys()], `own JSON keys after set ${id}`);
    }
    const beforeClear = readFileSync(file, 'utf8');
    for (const id of prototypeNames) {
      assert.deepEqual(store.clear(id), EMPTY);
      expected.delete(id);
      assert.deepEqual(store.get(id), EMPTY, `cleared ${id} stays absent`);
      for (const [name, value] of expected) assert.deepEqual(store.get(name), value, `clear ${id} preserves ${name}`);
      const disk = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      assert.deepEqual(disk, Object.fromEntries(expected), `disk after clear ${id}`);
    }
    assert.notEqual(readFileSync(file, 'utf8'), beforeClear);
    const updated = { goal: 'updated', planMode: false, sketchMode: false };
    assert.deepEqual(store.set('ordinary', { goal: 'updated', planMode: false }), updated);
    expected.set('ordinary', updated);
    assert.deepEqual(new SessionModeStore(() => root).get('ordinary'), expected.get('ordinary'));
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('legacy mode reads reject inherited values and preserve existing own __proto__ entries while ignoring malformed entries', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-session-mode-legacy-'));
  try {
    mkdirSync(join(root, '.attestkern'));
    const store = new SessionModeStore(() => root);
    const legacyProto = { goal: 'legacy proto goal', planMode: true, sketchMode: false };
    const existingOwn: Record<string, unknown> = {
      ['ordinary']: { goal: 'ordinary goal', planMode: false, sketchMode: true },
      ['__proto__']: legacyProto,
      ['constructor']: null,
      ['toString']: 'not a mode object',
    };
    const raw = JSON.stringify(existingOwn) + '\n';
    writeFileSync(store.filePath(), raw, 'utf8');
    assert.deepEqual(store.get('__proto__'), legacyProto, 'own __proto__ data must be read as a stored mode');
    assert.deepEqual(store.get('hasOwnProperty'), EMPTY);
    assert.deepEqual(store.get('valueOf'), EMPTY);
    assert.deepEqual(store.get('constructor'), EMPTY, 'null/array/other malformed modes remain empty');
    const editedProto = { goal: 'edited proto goal', planMode: false, sketchMode: true };
    assert.deepEqual(store.set('__proto__', editedProto), editedProto);
    assert.deepEqual(new SessionModeStore(() => root).get('__proto__'), editedProto);
    assert.deepEqual(store.get('ordinary'), { goal: 'ordinary goal', planMode: false, sketchMode: true });
    assert.deepEqual(store.set('__proto__', { sketchMode: false }), {
      goal: 'edited proto goal', planMode: false, sketchMode: false,
    }, 'partial update merges only explicit fields');
    assert.deepEqual(store.set('__proto__', { goal: '' }), EMPTY, 'clearing the last mode drops only that key');
    const disk = JSON.parse(readFileSync(store.filePath(), 'utf8')) as Record<string, unknown>;
    assert.equal(Object.hasOwn(disk, '__proto__'), false);
    assert.equal(Object.getPrototypeOf(disk), Object.prototype);
    assert.deepEqual(disk['toString'], 'not a mode object', 'unmodified legacy side entries remain intact');
    assert.deepEqual(disk['ordinary'], { goal: 'ordinary goal', planMode: false, sketchMode: true });
    assert.equal(disk['constructor'], null);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('SQLite session mode metadata persists and clears prototype-like thread IDs through real storage', () => {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-session-mode-sqlite-'));
  const workspace = join(home, 'workspace');
  mkdirSync(workspace);
  const storage = StorageRuntime.open({ home });
  try {
    const modes = new SessionModeStore(() => workspace, storage.metadata);
    assert.deepEqual(modes.get('__proto__'), EMPTY);
    assert.deepEqual(modes.get('toString'), EMPTY);
    modes.set('neighbor', { goal: 'untouched', planMode: true });
    for (const [index, id] of prototypeNames.entries()) {
      const mode = { goal: `sqlite ${id}`, planMode: index % 2 === 0, sketchMode: index % 2 === 1 };
      assert.deepEqual(modes.set(id, mode), mode);
      assert.deepEqual(new SessionModeStore(() => workspace, storage.metadata).get(id), mode);
    }
    assert.deepEqual(modes.clear('__proto__'), EMPTY);
    assert.deepEqual(modes.get('__proto__'), EMPTY);
    assert.deepEqual(modes.get('neighbor'), { goal: 'untouched', planMode: true, sketchMode: false });
    assert.equal(existsSync(join(workspace, '.attestkern', 'session-modes.json')), false,
      'metadata path does not fall through to the legacy projection');
  } finally {
    storage.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

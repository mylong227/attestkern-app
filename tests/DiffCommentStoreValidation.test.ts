import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { DiffCommentStore, type DiffCommentRecord } from '../src/apps/server/services/DiffCommentStore.ts';
import { RepoPathGuard } from '../src/apps/server/services/RepoPathGuard.ts';
import { StorageRuntime } from '../src/apps/server/storage/StorageRuntime.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';

interface AddedComment {
  readonly ok: boolean;
  readonly comment?: DiffCommentRecord;
}

const valid = (): DiffCommentRecord => ({
  id: 'cmt_legacy_1', path: 'src/a.ts', side: 'new', line: 0,
  text: 'valid note', ts: '2026-01-01T00:00:00.000Z',
});

function fixture(): { home: string; workspace: string; file: string } {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-diff-comments-'));
  const workspace = join(home, 'workspace');
  mkdirSync(join(workspace, '.attestkern'), { recursive: true });
  return { home, workspace, file: join(workspace, '.attestkern', 'diff-comments.json') };
}

function listOf(store: DiffCommentStore): DiffCommentRecord[] {
  return (store.list() as { comments: DiffCommentRecord[] }).comments;
}

test('legacy diff-comment records reject malformed fields without losing valid neighbours or changing the file', () => {
  const { home, workspace, file } = fixture();
  try {
    const store = new DiffCommentStore({ workspaceRoot: () => workspace, guard: new RepoPathGuard(() => workspace) });
    const marker = 'bad-comment-neighbour-marker';
    const malformed: unknown[] = [null, [], marker, 7];
    const invalid: Record<string, unknown>[] = [
      { ...valid(), id: '   ' },
      { ...valid(), id: 'bad-negative', line: -1 },
      { ...valid(), id: 'bad-fractional', line: 1.5 },
      { ...valid(), id: 'bad-unsafe', line: Number.MAX_SAFE_INTEGER + 1 },
      { ...valid(), id: 'bad-text', text: ' \t\n ' },
      { ...valid(), id: 'bad-ts', ts: 'not-a-timestamp' },
      { ...valid(), id: 'bad-empty-ts', ts: '' },
      { ...valid(), id: 'bad-path', path: '../outside.txt' },
      { ...valid(), id: 'bad-absolute', path: '/etc/passwd' },
      { ...valid(), id: 'bad-control-path', path: 'src/a.ts\n+++ b/other' },
      { ...valid(), id: 'bad-side', side: 'both' },
    ];
    for (const row of [...malformed, ...invalid]) {
      const text = JSON.stringify([valid(), row]);
      writeFileSync(file, text);
      assert.deepEqual(listOf(store), [valid()], JSON.stringify(row).slice(0, 100));
      assert.equal(readFileSync(file, 'utf8'), text, 'probing malformed comments does not rewrite the legacy file');
    }
    // Legacy unknown fields are read as the known projection; valid zero-line and old/normal side work.
    const legacyOld = { ...valid(), id: 'old-comment', side: 'old', line: 12, text: ' kept spaces ', extra: marker };
    writeFileSync(file, JSON.stringify([legacyOld, valid()]));
    assert.deepEqual(listOf(store), [
      { id: 'old-comment', path: 'src/a.ts', side: 'old', line: 12, text: ' kept spaces ', ts: valid().ts },
      valid(),
    ]);
    // Non-array and undecodable files preserve the existing fail-open empty view.
    for (const text of ['{}', 'null', `{${marker}`]) {
      writeFileSync(file, text);
      assert.deepEqual(listOf(store), []);
      assert.equal(readFileSync(file, 'utf8'), text);
    }
    // A valid add keeps normal trim/id/timestamp behavior and round-trips through the JSON path.
    const added = store.add({ path: 'src/a.ts', text: ' next note ', line: 3, side: 'old' }) as AddedComment;
    assert.equal(added.ok, true);
    const saved = listOf(store);
    assert.equal(saved.length, 1);
    assert.equal(saved[0]!.text, 'next note');
    assert.equal(saved[0]!.line, 3);
    assert.equal(saved[0]!.side, 'old');
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('comment persistence rejects invalid and unsafe line bounds before modifying the JSON file', () => {
  const { home, workspace, file } = fixture();
  try {
    const store = new DiffCommentStore({ workspaceRoot: () => workspace, guard: new RepoPathGuard(() => workspace) });
    const initial = [valid()];
    writeFileSync(file, JSON.stringify(initial));
    const before = readFileSync(file, 'utf8');
    for (const line of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => store.add({ path: 'src/a.ts', text: 'note', line }), (error: unknown) =>
        error instanceof AppError && error.appCode === 'validation_failed' && error.effect === 'none');
      assert.equal(readFileSync(file, 'utf8'), before);
    }
    const loaded = listOf(store);
    assert.deepEqual(loaded, [valid()], 'failed adds do not rewrite canonical comment records');
    const added = store.add({ path: 'src/a.ts', text: 'at safe bound', line: Number.MAX_SAFE_INTEGER }) as AddedComment;
    assert.equal(added.ok, true);
    assert.equal(listOf(store).length, 2);
    assert.equal(listOf(store)[1]!.line, Number.MAX_SAFE_INTEGER);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('SQLite comments validate semantic fields, skip bad legacy entries, retain valid rows and reject unsafe lines', () => {
  const { home, workspace, file } = fixture();
  try {
    const before = [valid(), { ...valid(), id: 'bad-legacy', path: '../escape.txt' }, { ...valid(), id: 'bad-ts', ts: 'yesterday' }];
    const legacyBytes = JSON.stringify(before);
    writeFileSync(file, legacyBytes);
    const storage = StorageRuntime.open({ home });
    try {
      const store = new DiffCommentStore({ workspaceRoot: () => workspace, guard: new RepoPathGuard(() => workspace), metadata: storage.metadata });
      assert.deepEqual(listOf(store), [valid()], 'import skips invalid legacy records and keeps valid evidence');
      assert.equal(readFileSync(file, 'utf8'), legacyBytes, 'migrated legacy source stays read-only evidence');
      const workspaceId = storage.metadata.workspaceId(workspace);
      const badRows: readonly [string, string, string, number, string, string][] = [
        ['bad-path-row', '../outside.txt', 'new', 1, 'note', '2026-01-01T00:00:00.000Z'],
        ['bad-text-row', 'src/a.ts', 'new', 2, ' \t ', '2026-01-01T00:00:00.000Z'],
        ['bad-ts-row', 'src/a.ts', 'new', 3, 'note', 'yesterday'],
        ['bad-id-row', 'src/a.ts', 'new', 4, 'note', '2026-01-01T00:00:00.000Z'],
      ];
      for (const [id, path, side, line, text, ts] of badRows) {
        storage.database.run('INSERT INTO diff_comments(workspace_id,id,path,side,line,text,ts) VALUES(?,?,?,?,?,?,?)', workspaceId, id === 'bad-id-row' ? '  ' : id, path, side, line, text, ts);
      }
      const inserted = [valid(), { ...valid(), id: 'cmt_valid_2', side: 'old', line: 9, text: 'second valid', ts: '2026-02-01T00:00:00.000Z' }];
      storage.database.run('INSERT INTO diff_comments(workspace_id,id,path,side,line,text,ts) VALUES(?,?,?,?,?,?,?)', workspaceId, inserted[1]!.id, inserted[1]!.path, inserted[1]!.side, inserted[1]!.line, inserted[1]!.text, inserted[1]!.ts);
      assert.deepEqual(listOf(store).map((row) => row.id).sort(), ['cmt_legacy_1', 'cmt_valid_2']);
      for (const line of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        const countBefore = Number((storage.database.get<{ count: number }>('SELECT count(*) AS count FROM diff_comments WHERE workspace_id=?', workspaceId)!).count);
        assert.throws(() => store.add({ path: 'src/a.ts', text: 'bad line', line }), (error: unknown) =>
          error instanceof AppError && error.appCode === 'validation_failed');
        assert.equal(Number((storage.database.get<{ count: number }>('SELECT count(*) AS count FROM diff_comments WHERE workspace_id=?', workspaceId)!).count), countBefore);
      }
      const removed = store.remove({ id: 'cmt_legacy_1' }) as { readonly ok: boolean };
      assert.equal(removed.ok, true);
      assert.deepEqual(listOf(store).map((row) => row.id), ['cmt_valid_2']);
      // Normal add still commits and remains visible alongside the retained valid record.
      const added = store.add({ path: 'src/a.ts', text: ' sqlite note ', line: 0 }) as AddedComment;
      assert.equal(added.ok, true);
      assert.equal(listOf(store).length, 2);
    } finally {
      storage.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

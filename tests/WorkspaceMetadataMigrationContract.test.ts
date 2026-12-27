import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { QuotaStore } from '../src/apps/server/services/QuotaStore.ts';
import { SessionModeStore } from '../src/apps/server/services/session/SessionModeStore.ts';
import { DiffCommentStore } from '../src/apps/server/services/DiffCommentStore.ts';
import { StorageRuntime } from '../src/apps/server/storage/StorageRuntime.ts';
import { RepoPathGuard } from '../src/apps/server/services/RepoPathGuard.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

function root(): { home: string; workspace: string } {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-metadata-import-'));
  const workspace = join(home, 'workspace');
  mkdirSync(join(workspace, '.attestkern'), { recursive: true });
  return { home, workspace };
}

test('quota, session mode and comment files import once with evidence; legacy files are not rewritten', () => {
  const { home, workspace } = root();
  try {
    writeFileSync(join(workspace, '.attestkern', 'quota.json'), JSON.stringify({ dailyTokens: 12345 }));
    writeFileSync(join(workspace, '.attestkern', 'session-modes.json'), JSON.stringify({ s1: { goal: 'fix', planMode: true, sketchMode: false } }));
    writeFileSync(join(workspace, '.attestkern', 'diff-comments.json'), JSON.stringify([
      { id: 'c1', path: 'a.txt', side: 'new', line: 2, text: 'note', ts: '2026-01-01T00:00:00.000Z' },
    ]));
    const legacyBytes = readFileSync(join(workspace, '.attestkern', 'quota.json'));
    const storage = StorageRuntime.open({ home });
    try {
      const quota = new QuotaStore(() => workspace, storage.metadata);
      assert.equal(quota.read().dailyTokens, 12345);
      quota.write({ dailyTokens: 23456 });
      assert.equal(quota.read().dailyTokens, 23456);
      assert.deepEqual(readFileSync(join(workspace, '.attestkern', 'quota.json')), legacyBytes, 'legacy quota bytes remain unchanged evidence');
      const modes = new SessionModeStore(() => workspace, storage.metadata);
      assert.deepEqual(modes.get('s1'), { goal: 'fix', planMode: true, sketchMode: false });
      modes.set('s1', { planMode: false });
      assert.deepEqual(modes.get('s1'), { goal: 'fix', planMode: false, sketchMode: false });
      assert.deepEqual(modes.get('s1'), { goal: 'fix', planMode: false, sketchMode: false }, 'mode write is re-read from SQLite');
      const comments = new DiffCommentStore({ workspaceRoot: () => workspace, guard: new RepoPathGuard(() => workspace), metadata: storage.metadata });
      assert.equal((comments.list() as { comments: unknown[] }).comments.length, 1);
      const commentsBefore = storage.database.all('SELECT count(*) AS count FROM diff_comments WHERE workspace_id=?', storage.metadata.workspaceId(workspace));
      assert.equal(Number((commentsBefore[0] as { count: number }).count), 1);
      comments.remove({ id: 'c1' });
      assert.equal((comments.list() as { comments: unknown[] }).comments.length, 0);
      const second = StorageRuntime.open({ home, readOnly: true });
      try {
        assert.equal(new QuotaStore(() => workspace, second.metadata).read().dailyTokens, 23456);
        assert.equal(new SessionModeStore(() => workspace, second.metadata).get('s1').planMode, false);
        assert.equal((new DiffCommentStore({ workspaceRoot: () => workspace, guard: new RepoPathGuard(() => workspace), metadata: second.metadata }).list() as { comments: unknown[] }).comments.length, 0);
      } finally {
        second.close();
      }
    } finally {
      storage.close();
    }
  } finally {
    rmRfSync(home);
  }
});

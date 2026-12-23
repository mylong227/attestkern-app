import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { WorkspaceChanges } from '../src/apps/server/services/WorkspaceChanges.ts';

interface ChangeRow {
  readonly path: string;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
}

test('untracked new-file additions match real git numstat for empty, terminated, blank and unterminated text', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-untracked-lines-'));
  try {
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
    git('init', '-b', 'main');
    git('config', 'core.autocrlf', 'false');
    git('config', 'user.email', 'fixture@example.invalid');
    git('config', 'user.name', 'Fixture');
    writeFileSync(join(root, 'tracked.txt'), 'before\n', 'utf8');
    writeFileSync(join(root, 'keep-tracked.txt'), 'unchanged\n', 'utf8');
    git('add', '--', 'tracked.txt', 'keep-tracked.txt');
    git('commit', '-m', 'fixture');
    const untracked = [
      ['empty.txt', '', 0],
      ['newline-only.txt', '\n', 1],
      ['one-line-unterminated.txt', 'only', 1],
      ['one-line-terminated.txt', 'only\n', 1],
      ['one-line-crlf.txt', 'only\r\n', 1],
      ['two-lines-terminated.txt', 'one\ntwo\n', 2],
      ['trailing-blank.txt', 'one\n\n', 2],
      ['two-lines-unterminated.txt', 'one\ntwo', 2],
      ['crlf-two-lines.txt', 'one\r\ntwo\r\n', 2],
      ['crlf-three-lines.txt', 'one\r\ntwo\r\nthree\r\n', 3],
      ['mixed-endings.txt', 'one\r\ntwo\nthree\r\nfour', 4],
      ['interior-blank.txt', 'one\n\ntwo', 3],
      ['many-blank.txt', 'one\n\n\n\n', 4],
      ['spaces.txt', '   \n\t\n', 2],
    ] as const;
    for (const [name, content] of untracked) writeFileSync(join(root, name), content, 'utf8');
    writeFileSync(join(root, 'tracked.txt'), 'before\nafter\n', 'utf8');
    const service = new WorkspaceChanges({ workspaceRoot: () => root, threadIds: () => [], events: async () => [] });
    const listed = await service.list({}) as { source: string; files: readonly ChangeRow[] };
    assert.equal(listed.source, 'git');
    assert.equal(listed.files.filter((row) => row.status === 'M' || row.path === 'tracked.txt').some((row) => row.path === 'keep-tracked.txt'), false, 'unchanged tracked files stay out of the change list');
    for (const [path, source, expected] of untracked) {
      const delta = listed.files.find((row) => row.path === path);
      assert.deepEqual(delta, { path, status: '??', additions: expected, deletions: 0 }, path);
      assert.equal((await service.list({ path }) as { source: string; patch: string }).patch, `--- /dev/null\n+++ ${path}\n` + source.split('\n').map((line) => '+' + line).join('\n'), `${path} retains the untracked preview`);
    }
    git('add', '--', ...untracked.map(([name]) => name));
    const actual = git('diff', '--numstat', 'HEAD').trim().split('\n').map((line) => {
      const [additions, deletions, path] = line.split('\t');
      return { path, additions: Number(additions), deletions: Number(deletions) };
    });
    for (const [path, , expected] of untracked) {
      const delta = actual.find((row) => row.path === path);
      assert.deepEqual(delta, { path, additions: expected, deletions: 0 }, `git's delta from HEAD for ${path}`);
      assert.deepEqual(listed.files.find((row) => row.path === path), { path, status: '??', additions: delta?.additions, deletions: delta?.deletions }, `${path} preview matches git`);
    }
    const tracked = listed.files.find((row) => row.path === 'tracked.txt');
    assert.equal(tracked?.status, 'M');
    assert.equal(tracked?.additions, 1);
    assert.equal(tracked?.deletions, 0);
    assert.deepEqual(actual.find((row) => row.path === 'tracked.txt'), { path: 'tracked.txt', additions: tracked?.additions, deletions: tracked?.deletions });
    const after = await service.list({}) as { files: readonly ChangeRow[] };
    assert.equal(after.files.find((row) => row.path === 'tracked.txt')?.status, 'M', 'staging preserves tracked changes');
    for (const [path, , expected] of untracked) {
      assert.deepEqual(after.files.find((row) => row.path === path), { path, status: 'A', additions: expected, deletions: 0 }, `staged new file ${path}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

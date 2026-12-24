import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { DiffCommentStore } from '../src/apps/server/services/DiffCommentStore.ts';
import { DiffReview } from '../src/apps/server/services/DiffReview.ts';
import { RepoPathGuard } from '../src/apps/server/services/RepoPathGuard.ts';

function git(cwd: string, args: readonly string[]): string {
  const result = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=AttestKernel', '-c', 'user.email=attestkern@localhost', ...args], {
    cwd, encoding: 'utf8', timeout: 12000,
  });
  assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
  return result.stdout ?? '';
}

test('RepoPathGuard admits literal dot-leading filenames while rejecting real parent-directory segments', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-path-leading-dots-'));
  const sibling = join(root, 'repo-sibling');
  const workspace = join(root, 'repo');
  try {
    git(root, ['init', '-q', 'repo']);
    git(workspace, ['config', 'core.autocrlf', 'false']);
    mkdirSync(sibling, { recursive: true });
    const guard = new RepoPathGuard(() => workspace);
    for (const [raw, expected] of [
      ['..draft.txt', '..draft.txt'],
      ['...keep.txt', '...keep.txt'],
      ['.hidden', '.hidden'],
      ['..notes/inner.txt', join('..notes', 'inner.txt')],
      ['..notes\\inner.txt', join('..notes', 'inner.txt')],
      ['..draft/../escape', 'escape'],
      ['..notes/../..draft.txt', '..draft.txt'],
    ] as const) {
      assert.equal(guard.resolve(raw), expected, raw);
    }
    for (const raw of ['..', '..\\', '../', '..\\outside.txt', '../outside.txt', '..\\repo-sibling\\notes.txt', '..foo/../../outside']) {
      assert.throws(() => guard.resolve(raw), (error: unknown) => (
        error instanceof AppError && error.appCode === 'forbidden' && error.effect === 'none'
      ), raw);
    }
    for (const raw of ['/absolute/notes.txt', 'C:/absolute/notes.txt']) {
      assert.throws(() => guard.resolve(raw), (error: unknown) => (
        error instanceof AppError && error.appCode === 'validation_failed'
      ), raw);
    }

    const siblingPath = join(sibling, 'untouched.txt');
    const localPath = join(workspace, '..draft.txt');
    writeFileSync(siblingPath, 'outside\n', 'utf8');
    writeFileSync(localPath, 'before\n', 'utf8');
    writeFileSync(join(workspace, '...keep.txt'), 'keep\n', 'utf8');
    git(workspace, ['add', '--', '..draft.txt', '...keep.txt']);
    git(workspace, ['commit', '-qm', 'leading dots']);
    writeFileSync(localPath, 'after\n', 'utf8');
    const review = new DiffReview({ workspaceRoot: () => workspace, guard });
    assert.deepEqual(await review.stageFile({ path: '..draft.txt' }), { ok: true });
    assert.equal(git(workspace, ['show', ':..draft.txt']), 'after\n');
    assert.equal(readFileSync(siblingPath, 'utf8'), 'outside\n');

    const comments = new DiffCommentStore({ workspaceRoot: () => workspace, guard });
    const added = comments.add({ path: '..draft.txt', line: 1, side: 'new', text: '  keep the dot  ' }) as {
      ok: boolean; comment: { path: string };
    };
    assert.equal(added.ok, true);
    assert.equal(added.comment.path, '..draft.txt');
    const listed = comments.list() as { comments: Array<{ path: string; text: string }> };
    assert.deepEqual(listed.comments.map((row) => [row.path, row.text]), [['..draft.txt', 'keep the dot']]);
    assert.equal(readFileSync(siblingPath, 'utf8'), 'outside\n');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'vitest';
import { DiffReview } from '../src/apps/server/services/DiffReview.ts';
import { RepoPathGuard } from '../src/apps/server/services/RepoPathGuard.ts';

interface RepoResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function git(cwd: string, args: readonly string[], input?: string): RepoResult {
  const result = spawnSync('git', ['-c', 'core.autocrlf=false', ...args], {
    cwd,
    ...(input !== undefined ? { input } : {}),
    encoding: 'utf8',
    timeout: 12_000,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function gitOk(cwd: string, args: readonly string[], input?: string): string {
  const result = git(cwd, args, input);
  assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

function repo(): { readonly root: string; readonly review: DiffReview } {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-diff-review-hunks-'));
  gitOk(root, ['init', '-q']);
  gitOk(root, ['config', 'user.name', 'Attest Test']);
  gitOk(root, ['config', 'user.email', 'attest@example.invalid']);
  // Keep production DiffReview's real Git calls and this test's checks on the same byte mode,
  // regardless of the developer's global line-ending configuration.
  gitOk(root, ['config', 'core.autocrlf', 'false']);
  gitOk(root, ['config', 'core.eol', 'lf']);
  const review = new DiffReview({ workspaceRoot: () => root, guard: new RepoPathGuard(() => root) });
  return { root, review };
}

test('real Git repository stages one modified hunk and reverts another with valid non-mutating whitespace mode', async () => {
  const { root, review } = repo();
  try {
    const original = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa', 'lambda', 'mu'].join('\n') + '\n';
    const path = 'notes.txt';
    writeFileSync(join(root, path), original, 'utf8');
    writeFileSync(join(root, 'other.txt'), 'untouched\n', 'utf8');
    gitOk(root, ['add', '--', path, 'other.txt']);
    gitOk(root, ['commit', '-qm', 'base']);
    writeFileSync(join(root, path), original.replace('beta', 'BETA   ').replace('kappa', 'KAPPA'), 'utf8');
    const patch = gitOk(root, ['diff', '--', path]);
    const hunks = patch.split(/^@@/mu).slice(1).map((body) => '@@' + body.trimEnd());
    assert.equal(hunks.length, 2);
    const [first, second] = hunks as [string, string];
    assert.ok(first.includes('+BETA   '));
    assert.ok(first.includes('@@ -1,5 +1,5 @@'));
    assert.ok(second.includes('+KAPPA'));

    assert.deepEqual(await review.stageHunk({ path, hunk: first }), { ok: true });
    const indexAfterStage = gitOk(root, ['show', `:${path}`]);
    assert.equal(indexAfterStage, original.replace('beta', 'BETA   '));
    const cached = gitOk(root, ['diff', '--cached', '--', path]);
    assert.ok(cached.includes('+BETA   \n'), 'trailing spaces in newly staged content are not rewritten');
    assert.equal(cached.includes('KAPPA'), false, 'other hunk remains unstaged');
    assert.ok(gitOk(root, ['diff', '--', path]).includes('+KAPPA'), 'other hunk stays in working tree changes');
    assert.equal(gitOk(root, ['diff', '--cached', '--', 'other.txt']), '');

    assert.deepEqual(await review.revertHunk({ path, hunk: second }), { ok: true });
    assert.equal(readFileSync(join(root, path), 'utf8'), original.replace('beta', 'BETA   '));
    assert.equal(gitOk(root, ['diff', '--', path]), '', 'reverted hunk leaves the working tree matching the staged hunk');
    assert.ok(readFileSync(join(root, path), 'utf8').includes('\nkappa\n'), 'reverted line returns to working tree');
    assert.equal(gitOk(root, ['show', `:${path}`]), original.replace('beta', 'BETA   '), 'revert hunk does not disturb staged hunk');
    assert.equal(gitOk(root, ['diff', '--', 'other.txt']), '');
    assert.equal(gitOk(root, ['status', '--porcelain']).trim(), `M  ${path}`);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('stageHunk intent-to-add for a new file stages valid hunk content verbatim and preserves worktree bytes', async () => {
  const { root, review } = repo();
  try {
    writeFileSync(join(root, 'seed.txt'), 'seed\n', 'utf8');
    gitOk(root, ['add', '--', 'seed.txt']);
    gitOk(root, ['commit', '-qm', 'base']);
    const fresh = 'first   \nsecond\n';
    writeFileSync(join(root, 'fresh.txt'), fresh, 'utf8');
    assert.deepEqual(
      await review.stageHunk({ path: 'fresh.txt', hunk: '@@ -0,0 +1,2 @@\n+first   \n+second', isNew: true }),
      { ok: true },
    );
    const status = gitOk(root, ['status', '--porcelain']).trim();
    assert.match(status, /^A\s+fresh\.txt$/mu);
    assert.equal(gitOk(root, ['show', ':fresh.txt']), fresh, 'new file is fully staged with whitespace preserved');
    assert.equal(readFileSync(join(root, 'fresh.txt'), 'utf8'), fresh);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('invalid or inapplicable new-file hunk leaves index and worktree untouched, including existing staged edits', async () => {
  const { root, review } = repo();
  try {
    writeFileSync(join(root, 'base.txt'), 'base\n', 'utf8');
    gitOk(root, ['add', '--', 'base.txt']);
    gitOk(root, ['commit', '-qm', 'base']);
    writeFileSync(join(root, 'base.txt'), 'existing staged line\n', 'utf8');
    gitOk(root, ['add', '--', 'base.txt']);
    const stagedBefore = gitOk(root, ['diff', '--cached', '--', 'base.txt']);
    const fresh = 'kept worktree bytes   \n';
    writeFileSync(join(root, 'bad-new.txt'), fresh, 'utf8');
    const beforeStatus = gitOk(root, ['status', '--porcelain']);
    await assert.rejects(() => review.stageHunk({ path: 'bad-new.txt', hunk: 'no header', isNew: true }), /缺少 @@/u);
    assert.equal(gitOk(root, ['status', '--porcelain']), beforeStatus, 'preflight rejection does not add an index intent');
    await assert.rejects(
      () => review.stageHunk({ path: 'bad-new.txt', hunk: '@@ -1,1 +1,1 @@\n-absent\n+not matching', isNew: true }),
      (error: unknown) => error instanceof Error &&
        error.message.includes('git apply --cached 失败') &&
        !error.message.includes('清理新文件意向失败'),
    );
    assert.equal(gitOk(root, ['status', '--porcelain']), beforeStatus, 'failed apply rolls back only this new intent entry');
    assert.equal(gitOk(root, ['ls-files', '--stage', '--', 'bad-new.txt']), '');
    assert.equal(gitOk(root, ['diff', '--cached', '--', 'base.txt']), stagedBefore, 'unrelated staged edit stays intact');
    assert.equal(readFileSync(join(root, 'bad-new.txt'), 'utf8'), fresh);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

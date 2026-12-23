import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { WorkspaceChanges } from '../src/apps/server/services/WorkspaceChanges.ts';
import { requireEnv } from './helpers/RequireEnv.ts';

interface RepoFixture {
  readonly root: string;
  readonly repo: string;
  readonly outside: string;
}

function fixtureOrSkip(skip: () => void): RepoFixture | undefined {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-changes-junction-'));
  const repo = join(root, 'repo');
  const outside = join(root, 'outside');
  try {
    mkdirSync(join(repo, 'inner'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' });
    writeFileSync(join(repo, 'normal.txt'), 'normal untracked needle', 'utf8');
    writeFileSync(join(repo, 'inner', 'inside.txt'), 'inside untracked needle', 'utf8');
    writeFileSync(join(outside, 'private.txt'), 'OUTSIDE_SECRET_CONTENT_76a7\nOUTSIDE_SECRET_CONTENT_f2b9\n', 'utf8');
    symlinkSync(join(outside, 'private.txt'), join(repo, 'link.txt'), 'file');
    symlinkSync(outside, join(repo, 'linkdir'), 'junction');
  } catch (error) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EACCES') {
      if (requireEnv('ATTESTKERN_REQUIRE_SYMLINKS')) throw error;
      skip();
      return undefined;
    }
    throw error;
  }
  return { root, repo, outside };
}

function changesOf(fixture: RepoFixture): WorkspaceChanges {
  return new WorkspaceChanges({
    workspaceRoot: () => fixture.repo,
    threadIds: () => [],
    events: async () => [],
  });
}

test('git changes list omits escaping file targets while keeping ordinary untracked workspace files', async (context) => {
  const fixture = fixtureOrSkip(() => {
    if (requireEnv('ATTESTKERN_REQUIRE_SYMLINKS')) assert.fail('symlinks are required by ATTESTKERN_REQUIRE_SYMLINKS=1');
    context.skip();
  });
  if (fixture === undefined) return;
  try {
    const result = await changesOf(fixture).list({}) as {
      source: string; branch: string; files: Array<Record<string, unknown>>;
    };
    assert.equal(result.source, 'git');
    assert.equal(result.branch, 'HEAD');
    const byPath = new Map(result.files.map((file) => [String(file['path']), file]));
    for (const path of ['link.txt', 'linkdir/private.txt']) {
      assert.equal(byPath.get(path)?.['status'], '??');
      assert.equal(byPath.get(path)?.['additions'], 0, `${path} must not count external lines`);
    }
    assert.deepEqual(byPath.get('normal.txt'), {
      path: 'normal.txt', status: '??', additions: 1, deletions: 0,
    });
    assert.deepEqual(byPath.get('inner/inside.txt'), {
      path: 'inner/inside.txt', status: '??', additions: 1, deletions: 0,
    });
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes(fixture.outside.replaceAll('\\', '\\\\')), false, 'no absolute external path');
    assert.equal(serialized.includes('OUTSIDE_SECRET_CONTENT'), false, 'no external file contents');
    assert.equal(serialized.includes(fixture.outside.replaceAll('\\', '/')), false, 'no forward-slash external path');
  } finally {
    rmSync(fixture.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('git changes patch returns no untracked contents through external symlink or junction', async (context) => {
  const fixture = fixtureOrSkip(() => {
    if (requireEnv('ATTESTKERN_REQUIRE_SYMLINKS')) assert.fail('symlinks are required by ATTESTKERN_REQUIRE_SYMLINKS=1');
    context.skip();
  });
  if (fixture === undefined) return;
  try {
    for (const path of ['link.txt', 'linkdir/private.txt']) {
      const patch = await changesOf(fixture).list({ path }) as { source: string; patch: string };
      assert.equal(patch.source, 'git');
      assert.equal(patch.patch, '', `${path} must not be previewed`);
    }
    const normal = await changesOf(fixture).list({ path: 'inner/inside.txt' }) as { source: string; patch: string };
    assert.equal(normal.source, 'git');
    assert.equal(normal.patch, '--- /dev/null\n+++ inner\\inside.txt\n+inside untracked needle');
    const prefixed = await changesOf(fixture).list({ path: 'inner\\inside.txt' }) as { source: string; patch: string };
    assert.match(prefixed.patch, /inside untracked needle/u, 'existing workspace-relative patch lookups stay available');
    const normalized = await changesOf(fixture).list({ path: 'inner/../normal.txt' }) as { source: string; patch: string };
    assert.equal(normalized.source, 'git');
    assert.match(normalized.patch, /normal untracked needle/u, 'existing normalization within workspace remains');
    for (const path of ['../outside/private.txt', `${fixture.outside}/private.txt`, 'inner/file\nbad.txt']) {
      const rejected = await changesOf(fixture).list({ path }) as { source: string; patch: string };
      assert.equal(rejected.patch, '', path);
      assert.equal(rejected.source, 'git');
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('an escaping link inside a tracked file fails closed without reading its target', async (context) => {
  const fixture = fixtureOrSkip(() => {
    if (requireEnv('ATTESTKERN_REQUIRE_SYMLINKS')) assert.fail('symlinks are required by ATTESTKERN_REQUIRE_SYMLINKS=1');
    context.skip();
  });
  if (fixture === undefined) return;
  try {
    execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: fixture.repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: fixture.repo, stdio: 'ignore' });
    writeFileSync(join(fixture.repo, 'normal.txt'), 'tracked initial\n', 'utf8');
    execFileSync('git', ['add', '--', 'normal.txt'], { cwd: fixture.repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-q', '-m', 'fixture'], { cwd: fixture.repo, stdio: 'ignore' });
    writeFileSync(join(fixture.repo, 'normal.txt'), 'tracked changed\n', 'utf8');
    const patch = await changesOf(fixture).list({ path: 'linkdir/private.txt' }) as { patch: string };
    assert.equal(patch.patch, '');
    const changed = await changesOf(fixture).list({ path: 'normal.txt' }) as { source: string; patch: string };
    assert.equal(changed.source, 'git');
    assert.match(changed.patch, /\+tracked changed/u);
    assert.equal(changed.patch.includes('OUTSIDE_SECRET_CONTENT'), false);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { WorkspaceChanges } from '../src/apps/server/services/WorkspaceChanges.ts';

function repository(): { readonly root: string; readonly git: (...args: string[]) => string } {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-changes-names-'));
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  git('init', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  git('config', 'core.quotePath', 'true');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');
  return { root, git };
}

function serviceFor(root: string): WorkspaceChanges {
  return new WorkspaceChanges({ workspaceRoot: () => root, threadIds: () => [], events: async () => [] });
}

test('real Git modified, deleted and nested untracked files retain their original Unicode paths and statistics', async () => {
  const { root, git } = repository();
  const modified = '说明 文档.md';
  const removed = '待删除 草稿.txt';
  const added = '说明 目录/新文件 名.txt';
  try {
    writeFileSync(join(root, modified), '旧第一行\n旧第二行\n', 'utf8');
    writeFileSync(join(root, removed), '已删除一\n已删除二\n', 'utf8');
    git('add', '--', modified, removed);
    git('commit', '-m', 'fixture');
    writeFileSync(join(root, modified), '新第一行\n旧第二行\n新第三行\n新第四行\n', 'utf8');
    rmSync(join(root, removed));
    mkdirSync(join(root, '说明 目录'));
    writeFileSync(join(root, added), '第一行\n第二行\n第三行\n', 'utf8');
    // The human-oriented format used before this repair emitted C-quoted octal
    // paths here. Verify that the real Git fixture exercises such names.
    const quotedStatus = git('status', '--porcelain', '-uall');
    assert.match(quotedStatus, /\\[0-7]{3}/u);
    assert.match(git('diff', '--numstat', 'HEAD'), /\\[0-7]{3}/u);

    const listed = await serviceFor(root).list({}) as {
      source: string; files: Array<{ path: string; status: string; additions: number; deletions: number }>;
    };
    assert.equal(listed.source, 'git');
    assert.deepEqual(listed.files.map((row) => row.path).sort(), [added, removed, modified].sort());
    const byPath = new Map(listed.files.map((row) => [row.path, row]));
    assert.deepEqual(byPath.get(modified), { path: modified, status: 'M', additions: 3, deletions: 1 });
    assert.deepEqual(byPath.get(removed), { path: removed, status: 'D', additions: 0, deletions: 2 });
    assert.deepEqual(byPath.get(added), { path: added, status: '??', additions: 3, deletions: 0 });
    for (const row of listed.files) {
      assert.equal(/\\[0-7]{3}/u.test(row.path), false, 'listing exposes decoded names, not quoted octal escapes');
      assert.equal(row.path.startsWith('"'), false);
    }
    const patch = await serviceFor(root).list({ path: modified }) as { source: string; patch: string };
    assert.equal(patch.source, 'git');
    assert.equal(patch.patch, git('diff', 'HEAD', '--', modified));
    assert.match(patch.patch, /\+新第一行/u);
    assert.match(patch.patch, /\+新第四行/u);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('real Git staged renames with and without content edits keep the destination path and matching numstat record', async () => {
  const { root, git } = repository();
  const oldUnicode = '原稿 文件.txt';
  const newUnicode = '定稿 文件.txt';
  try {
    const baseline = Array.from({ length: 12 }, (_, index) => `baseline line ${String(index)}`);
    writeFileSync(join(root, oldUnicode), `${baseline.join('\n')}\n`, 'utf8');
    writeFileSync(join(root, 'plain-old.txt'), 'move me\n'.repeat(8), 'utf8');
    git('add', '--', oldUnicode, 'plain-old.txt');
    git('commit', '-m', 'fixture');
    git('mv', oldUnicode, newUnicode);
    git('mv', 'plain-old.txt', 'plain-new.txt');
    writeFileSync(join(root, newUnicode), [`changed ${baseline[0]}`, ...baseline.slice(1), 'added last', ''].join('\n'), 'utf8');
    const raw = git('status', '--porcelain', '-uall');
    assert.match(raw, /^R {2}plain-old\.txt -> plain-new\.txt$/mu);
    assert.match(raw, /\\[0-7]{3}/u);

    const listed = await serviceFor(root).list({}) as {
      source: string; files: Array<{ path: string; status: string; additions: number; deletions: number }>;
    };
    assert.equal(listed.source, 'git');
    assert.deepEqual(listed.files, [
      { path: 'plain-new.txt', status: 'R', additions: 0, deletions: 0 },
      { path: newUnicode, status: 'RM', additions: 2, deletions: 1 },
    ]);
    const patch = await serviceFor(root).list({ path: newUnicode }) as { source: string; patch: string };
    assert.equal(patch.source, 'git');
    assert.equal(patch.patch, git('diff', 'HEAD', '--', newUnicode));
    assert.ok(patch.patch.includes('+added last\n'));
    assert.equal(listed.files.some((row) => row.path === oldUnicode || row.path === 'plain-old.txt'), false);
    const indexBefore = git('diff', '--cached', '--', newUnicode);
    await serviceFor(root).list({ path: newUnicode });
    assert.equal(git('diff', '--cached', '--', newUnicode), indexBefore, 'listing and preview are read-only');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

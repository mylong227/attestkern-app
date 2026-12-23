import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { NativeResearchFs } from '../src/apps/server/services/NativeResearchFs.ts';
import { SafeFs } from '../src/apps/server/services/SafeFs.ts';
import { WorkspaceTree } from '../src/apps/server/services/WorkspaceTree.ts';
import { requireEnv, skipUnlessRequired } from './helpers/RequireEnv.ts';

interface LinkFixture {
  readonly root: string;
  readonly workspace: string;
  readonly outside: string;
}

function fixtureOrSkip(skip: () => void): LinkFixture {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-tree-junction-boundary-'));
  const workspace = join(root, 'workspace');
  const outside = join(root, 'outside');
  try {
    mkdirSync(join(workspace, 'src', 'deep'), { recursive: true });
    mkdirSync(join(workspace, 'inside-target'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(workspace, 'README.md'), 'workspace root file', 'utf8');
    writeFileSync(join(workspace, 'src', 'main.ts'), 'inside main', 'utf8');
    writeFileSync(join(workspace, 'src', 'deep', 'leaf.ts'), 'inside leaf', 'utf8');
    writeFileSync(join(workspace, 'inside-target', 'child.txt'), 'inside child', 'utf8');
    writeFileSync(join(outside, 'secret.txt'), 'outside secret', 'utf8');
    mkdirSync(join(outside, 'nested'), { recursive: true });
    writeFileSync(join(outside, 'nested', 'hidden.txt'), 'outside nested secret', 'utf8');
    try {
      // Junctions need no elevation on Windows; POSIX accepts directory symlinks here too.
      symlinkSync(outside, join(workspace, 'escape-outside'), 'junction');
      symlinkSync(outside, join(workspace, 'src', 'nested-escape'), 'junction');
      symlinkSync(join(workspace, 'src', 'deep'), join(workspace, 'inside-alias'), 'junction');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EACCES') {
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        if (requireEnv('ATTESTKERN_REQUIRE_SYMLINKS')) throw error;
        skip();
        return { root, workspace, outside };
      }
      throw error;
    }
  } catch (error) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    throw error;
  }
  return { root, workspace, outside };
}

test('workspace tree listing prunes junction escapes while retaining in-workspace files and links', async (context) => {
  const fixture = fixtureOrSkip(() => {
    if (requireEnv('ATTESTKERN_REQUIRE_SYMLINKS')) assert.fail('symlinks are required by ATTESTKERN_REQUIRE_SYMLINKS=1');
    context.skip();
  });
  if (fixture.root === '') return;
  try {
    const tree = new WorkspaceTree({ workspaceRoot: () => fixture.workspace });
    const listed = await tree.list({ depth: 4 }) as { root: string; tree: Array<Record<string, unknown>> };
    const json = JSON.stringify(listed);
    assert.equal(json.includes('escape-outside'), false, 'outside junction directory is omitted');
    assert.equal(json.includes('nested-escape'), false, 'nested outside junction directory is omitted');
    assert.equal(json.includes('secret.txt'), false, 'outside child names must not leak');
    assert.equal(json.includes('hidden.txt'), false, 'nested outside names must not leak');
    const names = listed.tree.map((entry) => entry['name']);
    assert.deepEqual(names, ['README.md', 'inside-alias', 'inside-target', 'src']);
    const src = listed.tree.find((entry) => entry['name'] === 'src') as {
      children: Array<{ name: string; children?: unknown[] }>;
    };
    assert.deepEqual(src.children.map((entry) => entry.name), ['deep', 'main.ts']);
    assert.deepEqual(
      (listed.tree[1]?.['children'] as Array<{ name: string }>).map((entry) => entry.name),
      ['leaf.ts'],
      'a junction whose real target remains inside is still listed',
    );
    const sub = await tree.list({ path: 'src', depth: 4 }) as { root: string; tree: unknown[] };
    assert.equal(JSON.stringify(sub).includes('nested-escape'), false, 'a nested start prunes the same escape');
    assert.equal(JSON.stringify(sub).includes('secret.txt'), false);
    assert.ok(JSON.stringify(sub).includes('leaf.ts'), 'ordinary nested files remain visible');
    await assert.rejects(() => tree.list({ path: 'escape-outside', depth: 1 }), /路径越界工作区/u);
    assert.deepEqual(tree.exists({ path: 'escape-outside/secret.txt' }), { exists: false });
    assert.equal(SafeFs.safeReadFile(fixture.workspace, 'escape-outside/secret.txt', 1000).ok, false);
    assert.equal(SafeFs.safeReadFile(fixture.workspace, 'inside-alias/leaf.ts', 1000).ok, true);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

const nativeAvailable = NativeResearchFs.tryCreate() !== undefined;
test.skipIf(skipUnlessRequired(nativeAvailable, 'ATTESTKERN_REQUIRE_NATIVE'))(
  'native workspace tree listing uses the same junction containment as the JS fallback',
  async (context) => {
    const fixture = fixtureOrSkip(() => {
      if (requireEnv('ATTESTKERN_REQUIRE_SYMLINKS')) assert.fail('symlinks are required by ATTESTKERN_REQUIRE_SYMLINKS=1');
      context.skip();
    });
    if (fixture.root === '') return;
    try {
      const native = NativeResearchFs.tryCreate();
      assert.ok(native);
      const jsOnly = new WorkspaceTree({ workspaceRoot: () => fixture.workspace });
      const withNative = new WorkspaceTree({ workspaceRoot: () => fixture.workspace, native });
      for (const params of [{ depth: 3 }, { path: 'src', depth: 3 }]) {
        const js = await jsOnly.list(params) as { root: string; tree: unknown[] };
        const fast = await withNative.list(params) as { root: string; tree: unknown[] };
        assert.deepEqual(fast, js, JSON.stringify(params));
        const serialized = JSON.stringify(fast);
        assert.equal(serialized.includes('secret.txt'), false);
        assert.equal(serialized.includes('nested-escape'), false);
      }
    } finally {
      rmSync(fixture.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);

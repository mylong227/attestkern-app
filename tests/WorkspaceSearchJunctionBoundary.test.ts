import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { NativeResearchFs } from '../src/apps/server/services/NativeResearchFs.ts';
import { WorkspaceSearchService } from '../src/apps/server/services/WorkspaceSearchService.ts';
import type { SearchHit } from '../src/apps/server/services/WorkspaceSearchService.ts';
import { requireEnv, skipUnlessRequired } from './helpers/RequireEnv.ts';

interface SearchFixture {
  readonly root: string;
  readonly workspace: string;
  readonly expected: string[];
}

const emptySources = {
  chats: async () => [],
  content: async () => ({ hits: [], truncated: false }),
};

function fixtureOrSkip(skip: () => void): SearchFixture | undefined {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-search-junction-'));
  const workspace = join(root, 'workspace');
  const outside = join(root, 'outside');
  try {
    mkdirSync(join(workspace, 'src', 'deep'), { recursive: true });
    mkdirSync(join(workspace, 'inside-target'), { recursive: true });
    mkdirSync(join(outside, 'nested'), { recursive: true });
    for (const [path, text] of [
      ['inside-needle.txt', 'office needle'],
      ['src/inside-entry-needle.ts', 'inside entry needle'],
      ['src/deep/inside-leaf-needle.ts', 'inside leaf needle'],
      ['inside-target/inside-child-needle.md', 'inside child needle'],
      ['outside-only-needle.txt', 'outside secret needle'],
      ['nested/outside-hidden-needle.md', 'outside hidden needle'],
    ] as const) {
      writeFileSync(join(path.startsWith('outside') || path.startsWith('nested') ? outside : workspace, path), text, 'utf8');
    }
    symlinkSync(outside, join(workspace, 'escape-outside'), 'junction');
    symlinkSync(outside, join(workspace, 'src', 'nested-escape'), 'junction');
    symlinkSync(join(workspace, 'src', 'deep'), join(workspace, 'inside-alias'), 'junction');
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
  return {
    root, workspace,
    expected: [
      'inside-needle.txt', 'src/inside-entry-needle.ts', 'src/deep/inside-leaf-needle.ts',
      'inside-target/inside-child-needle.md', 'inside-alias/inside-leaf-needle.ts',
    ],
  };
}

function serviceOf(
  fixture: SearchFixture,
  native?: NativeResearchFs,
): WorkspaceSearchService {
  return new WorkspaceSearchService({
    workspaceRoot: () => fixture.workspace,
    ...emptySources,
    ...(native === undefined ? {} : { native }),
  });
}

function assertContained(result: { files: SearchHit[] }, expectedCount: number): void {
  assert.equal(result.files.length, expectedCount);
  const json = JSON.stringify(result);
  for (const forbidden of ['escape-outside', 'nested-escape', 'outside-only-needle', 'outside-hidden-needle']) {
    assert.equal(json.includes(forbidden), false, `${forbidden} must not reach search results`);
  }
  for (const hit of result.files) {
    assert.equal(hit.kind, 'file');
    assert.equal(hit.id.includes('..'), false);
  }
}

test('workspace path search prunes junction escapes before traversal and keeps internal aliases', async (context) => {
  const fixture = fixtureOrSkip(() => {
    if (requireEnv('ATTESTKERN_REQUIRE_SYMLINKS')) assert.fail('symlinks are required by ATTESTKERN_REQUIRE_SYMLINKS=1');
    context.skip();
  });
  if (fixture === undefined) return;
  try {
    const service = serviceOf(fixture);
    const all = await service.search('needle', 20) as { files: SearchHit[] };
    assertContained(all, fixture.expected.length);
    assert.deepEqual(new Set(all.files.map((hit) => hit.id)), new Set(fixture.expected));
    for (const limit of [1, 2, fixture.expected.length]) {
      const limited = await service.search('needle', limit) as { files: SearchHit[] };
      assertContained(limited, Math.min(limit, fixture.expected.length));
      assert.equal(limited.files.every((hit) => fixture.expected.includes(hit.id)), true, `limit=${limit}`);
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('native workspace search returns no junction escapes even when its capped list contains them', async (context) => {
  const native = NativeResearchFs.tryCreate();
  if (skipUnlessRequired(native !== undefined, 'ATTESTKERN_REQUIRE_NATIVE')) {
    context.skip();
    return;
  }
  assert.ok(native);
  const fixture = fixtureOrSkip(() => {
    if (requireEnv('ATTESTKERN_REQUIRE_SYMLINKS')) assert.fail('symlinks are required by ATTESTKERN_REQUIRE_SYMLINKS=1');
    context.skip();
  });
  if (fixture === undefined) return;
  try {
    const raw = native.searchPaths(fixture.workspace, 'needle', { limit: 30, maxDepth: 8, maxVisited: 6000 });
    assert.ok(raw !== undefined);
    assert.equal(raw.some((hit) => hit.id.startsWith('escape-outside/') || hit.id.startsWith('src/nested-escape/')), true,
      'fixture must exercise real native hits that leave the workspace');
    const js = await serviceOf(fixture).search('needle', 20) as { files: SearchHit[] };
    const fast = await serviceOf(fixture, native).search('needle', 20) as { files: SearchHit[] };
    assertContained(js, fixture.expected.length);
    assertContained(fast, fixture.expected.length);
    assert.deepEqual(fast, js);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('a native result exhausted by escaping hits falls back to guarded traversal instead of returning empty', async (context) => {
  const fixture = fixtureOrSkip(() => {
    if (requireEnv('ATTESTKERN_REQUIRE_SYMLINKS')) assert.fail('symlinks are required by ATTESTKERN_REQUIRE_SYMLINKS=1');
    context.skip();
  });
  if (fixture === undefined) return;
  try {
    let calls = 0;
    const native = {
      searchPaths: () => {
        calls += 1;
        return [{ id: 'escape-outside/outside-only-needle.txt', label: 'outside-only-needle.txt', hint: 'escape-outside' }];
      },
    } as unknown as NativeResearchFs;
    const result = await serviceOf(fixture, native).search('needle', 1) as { files: SearchHit[] };
    assert.equal(calls, 1);
    assertContained(result, 1);
    assert.equal(fixture.expected.includes(result.files[0]!.id), true);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

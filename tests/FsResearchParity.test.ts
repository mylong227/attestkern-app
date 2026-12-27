/**
 * 文件调研底座差分等价（R36）：app JS 实现与 Rust 内核（attestkern_napi call ABI）在确定性
 * fixture 树上逐字节一致——
 *  - `WorkspaceTree`（JS scan） vs `fs.scan_tree`：经服务公开 API 双路径对比（含深度与越界语义）；
 *  - `WorkspaceSearchService.searchFiles`（JS BFS） vs `fs.search_paths`：含命中排序与上限；
 *  - `WorkspaceFileLister`（JS 遍历回退） vs `fs.walk_files`：含截断子集。
 * 原生件不可用时 SKIP（fail-soft，与内核 mergeParity / workspaceWalkerParity 同口径）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'vitest';
import { skipUnlessRequired } from './helpers/RequireEnv.ts';

import { NativeKernel } from '../src/host/kernel/platform.ts';
import { NativeResearchFs, WorkspaceFileLister } from '../src/apps/server/services/NativeResearchFs.ts';
import { WorkspaceTree } from '../src/apps/server/services/WorkspaceTree.ts';
import { WorkspaceSearchService } from '../src/apps/server/services/WorkspaceSearchService.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

/** 物化确定性 fixture 树（混合大小写/数字/CJK 名覆盖 UTF-16 排序口径 + 忽略目录 + 隐藏项）。 */
const materialize = (root: string): void => {
  // 混合大小写与数字：NTFS readdir 为大小写不敏感序，UTF-16 排序大写在前——排序口径的回归锚。
  writeFileSync(join(root, 'README.txt'), 'upper\n', 'utf8');
  writeFileSync(join(root, 'readme.txt'), 'a\n', 'utf8');
  writeFileSync(join(root, '01-first.txt'), 'num\n', 'utf8');
  writeFileSync(join(root, '中文文件.txt'), '中文\n', 'utf8');
  mkdirSync(join(root, 'Docs'), { recursive: true });
  writeFileSync(join(root, 'Docs', 'Guide.md'), 'g\n', 'utf8');
  mkdirSync(join(root, 'src', 'deep', 'deeper'), { recursive: true });
  writeFileSync(join(root, 'src', 'main.ts'), 'c\n', 'utf8');
  writeFileSync(join(root, 'src', 'deep', 'leaf.ts'), 'd\n', 'utf8');
  writeFileSync(join(root, 'src', 'deep', 'deeper', 'bottom.ts'), 'e\n', 'utf8');
  for (const ignored of ['node_modules', 'dist']) {
    mkdirSync(join(root, ignored, 'pkg'), { recursive: true });
    writeFileSync(join(root, ignored, 'pkg', 'noise.txt'), 'noise\n', 'utf8');
  }
  mkdirSync(join(root, '.hidden'), { recursive: true });
  writeFileSync(join(root, '.hidden', 'secret.txt'), 'h\n', 'utf8');
};

/** 空会话取数器（只测文件侧）。 */
const emptyDeps = {
  chats: async () => [] as never[],
  content: async () => ({ hits: [] as never[], truncated: false }),
};

describe('文件调研底座差分等价（R36）', () => {
  const kernel = new NativeKernel();
  const nativeOk = kernel.available();
  const workspace = mkdtempSync(join(tmpdir(), 'fs-research-parity-'));
  afterAll(() => {
    try {
      rmRfSync(workspace);
    } catch {
      // 句柄占用时忽略（Windows）。
    }
  });
  materialize(workspace);

  test.skipIf(skipUnlessRequired(nativeOk, 'ATTESTKERN_REQUIRE_NATIVE'))('文件树：JS scan 与 fs.scan_tree 双路径一致（深度 2/3）', async () => {
    const native = NativeResearchFs.tryCreate();
    const jsOnly = new WorkspaceTree({ workspaceRoot: () => workspace });
    const withNative = new WorkspaceTree({
      workspaceRoot: () => workspace,
      ...(native !== undefined ? { native } : {}),
    });
    for (const depth of [2, 3]) {
      const js = await jsOnly.list({ path: '.', depth }) as { root: string; tree: unknown[] };
      const native = await withNative.list({ path: '.', depth }) as { root: string; tree: unknown[] };
      assert.deepEqual(native.tree, js.tree);
      assert.equal(native.root, js.root);
    }
  });

  test.skipIf(skipUnlessRequired(nativeOk, 'ATTESTKERN_REQUIRE_NATIVE'))('文件树：真实仓树（app 仓 depth=8）双路径一致', async () => {
    // 真实仓树（数千文件、混合大小写）上的排序与并行拼装正确性（NTFS readdir 为
    // 大小写不敏感序，UTF-16 排序大写在前——排序口径在此必然暴露分歧）。
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    const native = NativeResearchFs.tryCreate();
    const jsOnly = new WorkspaceTree({ workspaceRoot: () => repoRoot });
    const withNative = new WorkspaceTree({
      workspaceRoot: () => repoRoot,
      ...(native !== undefined ? { native } : {}),
    });
    const js = await jsOnly.list({ path: '.', depth: 8 }) as { tree: unknown[] };
    const nativeTree = await withNative.list({ path: '.', depth: 8 }) as { tree: unknown[] };
    assert.deepEqual(nativeTree.tree, js.tree);
  });

  test.skipIf(skipUnlessRequired(nativeOk, 'ATTESTKERN_REQUIRE_NATIVE'))('文件树越界：JS 抛错，原生注入路径经回退抛同语义错误', async () => {
    const native = NativeResearchFs.tryCreate();
    const withNative = new WorkspaceTree({
      workspaceRoot: () => workspace,
      ...(native !== undefined ? { native } : {}),
    });
    await assert.rejects(() => withNative.list({ path: '..' }), /路径越界工作区/u);
  });

  test.skipIf(skipUnlessRequired(nativeOk, 'ATTESTKERN_REQUIRE_NATIVE'))('路径搜索：JS BFS 与 fs.search_paths 一致（含排序与上限）', async () => {
    const native = NativeResearchFs.tryCreate();
    const jsOnly = new WorkspaceSearchService({ workspaceRoot: () => workspace, ...emptyDeps });
    const withNative = new WorkspaceSearchService({
      workspaceRoot: () => workspace,
      ...emptyDeps,
      ...(native !== undefined ? { native } : {}),
    });
    for (const needle of ['deep', 'txt', '中文', '不存在的词']) {
      const js = await jsOnly.search(needle, 5);
      const native = await withNative.search(needle, 5);
      assert.deepEqual(native.files, js.files, `needle=${needle}`);
    }
  });

  test.skipIf(skipUnlessRequired(nativeOk, 'ATTESTKERN_REQUIRE_NATIVE'))('文件遍历：WorkspaceFileLister 与 fs.walk_files 一致（含截断子集）', async () => {
    const nativeFs = NativeResearchFs.tryCreate();
    for (const maxFiles of [20000, 3]) {
      const js = await new WorkspaceFileLister(workspace, { maxFiles }).list();
      const native = nativeFs?.walkFiles(workspace, { maxFiles });
      assert.ok(native !== undefined);
      assert.deepEqual([...js.files], native.files);
      assert.equal(js.truncated, native.truncated);
    }
  });
});

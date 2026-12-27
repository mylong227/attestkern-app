/**
 * 工作区内容搜索判据（R36 文件调研底座）：有界全文子串检索——命中形状、
 * 单文件命中聚合、二进制/超大文件跳过、截断显式回报、空查询短路。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, test } from 'vitest';

import { WorkspaceContentSearch } from '../src/apps/server/services/WorkspaceContentSearch.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

/** 内容命中触达的单文件命中上限（与 appLimits 出厂值一致）。 */
const MAX_MATCHES_PER_FILE = 5;

describe('工作区内容搜索（R36）', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'content-search-'));
  afterAll(() => {
    try {
      rmRfSync(workspace);
    } catch {
      // 句柄占用时忽略（Windows）。
    }
  });
  mkdirSync(join(workspace, 'src'), { recursive: true });
  writeFileSync(join(workspace, 'src', 'main.ts'), 'const needle = 1;\nconst other = 2;\n', 'utf8');
  writeFileSync(
    join(workspace, 'src', 'many.ts'),
    Array.from({ length: 8 }, (_, i) => `needle 行 ${String(i)}`).join('\n') + '\n',
    'utf8',
  );
  writeFileSync(join(workspace, 'binary.dat'), Buffer.from([0x4f, 0x4d, 0x00, 0x4e]), null);
  const service = new WorkspaceContentSearch({ workspaceRoot: () => workspace });

  test('命中形状与单文件聚合（matchCount + 首处片段）', async () => {
    const { hits, truncated } = await service.search('needle');
    assert.equal(truncated, false);
    const byId = new Map(hits.map((hit) => [hit.id, hit]));
    assert.equal(byId.get('src/main.ts')?.matchCount, 1);
    assert.equal(byId.get('src/many.ts')?.matchCount, MAX_MATCHES_PER_FILE);
    assert.match(byId.get('src/many.ts')?.hint ?? '', /^1: /u);
    // 二进制文件不产出命中。
    assert.equal(byId.get('binary.dat'), undefined);
    assert.equal(hits.every((hit) => hit.kind === 'content'), true);
  });

  test('命中上限触达时显式回报截断', async () => {
    const { hits, truncated } = await service.search('needle', 1);
    assert.equal(hits.length, 1);
    assert.equal(truncated, true);
  });

  test('空查询短路返回空', async () => {
    const { hits, truncated } = await service.search('   ');
    assert.deepEqual(hits, []);
    assert.equal(truncated, false);
  });

  test('无命中查询返回空且不误报截断', async () => {
    const { hits, truncated } = await service.search('不存在的内容');
    assert.deepEqual(hits, []);
    assert.equal(truncated, false);
  });
});

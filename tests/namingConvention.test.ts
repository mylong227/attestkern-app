/**
 * 命名门禁（P3-11，2026-12-14）：
 * 1. **导出 class 的源文件**文件名必须与类名一致（PascalCase）；
 * 2. contracts 下的多导出契约/生成文件统一 PascalCase（与文件内主要导出类型同名风格一致），
 *    不再允许 `rpc-params.ts` 这类 kebab-case 命名与 `RpcMethod`/`client.ts` 混排。
 *
 * 范围：`src/apps/**`、`src/host/**`、`web/src/**`、`packages/contracts/src/**` 的 .ts 生产代码。
 * 例外：纯函数/常量/类型转发文件（无 `export class`）不约束；index.ts 桶出口、`.d.ts` 跳过。
 * `.tsx` 组件文件按 React 习惯豁免（函数组件 + Hooks 不在本门禁约束内）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** 递归收集 .ts（跳过 node_modules/dist）。 */
function collect(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (name === 'node_modules' || name === 'dist') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) collect(full, out);
    else if (/\.ts$/u.test(name)) out.push(full);
  }
  return out;
}

const ROOTS = [join('src', 'apps'), join('src', 'host'), join('web', 'src'), join('packages', 'contracts', 'src')];

/** 豁免清单：多导出 DTO/契约文件（文件名承载「域」而不是单个类名；改名会破坏既有 import 路径）。 */
const EXEMPT = new Set(['task.ts']);

test('导出 class 的文件名与类名一致（一个源文件一个顶层类，文件名匹配类型名）', () => {
  const offenders: string[] = [];
  for (const root of ROOTS) {
    for (const file of collect(root)) {
      const base = file.split(/[\\/]/u).pop()!;
      if (base === 'index.ts' || base.endsWith('.d.ts') || EXEMPT.has(base)) continue;
      const text = readFileSync(file, 'utf8');
      // 只约束「导出 class」的文件（多 class 导出按第一个判断——同文件多顶层导出类本身就该拆）
      const exported = [...text.matchAll(/export (?:abstract )?class ([A-Za-z0-9_]+)/gu)].map((m) => m[1]!);
      if (exported.length === 0) continue;
      const expected = exported[0]! + '.ts';
      if (base !== expected) offenders.push(`${file}（导出 ${exported[0]!}，文件名 ${base}）`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    '导出 class 的文件必须改名与类名一致（git mv + 同步 import），或把非主类挪出该文件',
  );
});

test('contracts 包源码文件名统一 PascalCase 或小写单词（禁止 kebab-case 多段命名）', () => {
  const offenders: string[] = [];
  for (const file of collect(join('packages', 'contracts', 'src'))) {
    const base = file.split(/[\\/]/u).pop()!;
    if (base === 'index.ts' || base.endsWith('.d.ts')) continue;
    const stem = base.replace(/\.ts$/u, '');
    // 允许：PascalCase（RpcParams.ts / TaskContractError 风格）、全小写单词（client.ts / task.ts / config/ 子目录）、JSON 生成物
    const isPascalCase = /^[A-Z][A-Za-z0-9]*$/u.test(stem);
    const isLowerWord = /^[a-z][a-z0-9]*$/u.test(stem);
    if (!isPascalCase && !isLowerWord) offenders.push(file);
  }
  assert.deepEqual(
    offenders,
    [],
    'contracts 文件命名禁止 kebab-case 多段（rpc-params.ts 这类）；PascalCase 用主导出类型名，其余用小写单词',
  );
});

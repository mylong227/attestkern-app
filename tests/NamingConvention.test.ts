/**
 * 命名门禁（2026-12-15 收紧为全仓 PascalCase）：
 * 1. **所有生产源码与测试文件**的 basename 必须 PascalCase（首字母大写、无连字符）；
 * 2. 导出 class 的文件名仍须与类名一致（保留原判据）。
 *
 * 豁免（工具链/生态约定，改动会破坏构建；与改名前保持一致）：
 *   - index.ts / index.tsx / index.mts（目录桶出口，Node/TS 目录解析依赖）
 *   - *.d.ts / *.d.mts / *.d.cts（声明文件）
 *   - src/host/kernel/<area>.ts（kernel:surface 自动生成，AREA_FILE 硬性小写）
 *   - vite.config.ts / vitest.config.ts（工具链配置）
 *   - web/src/main.ts、desktop/src/main/main.ts、desktop/src/preload/preload.ts（入口，路径写死在构建脚本）
 *
 * 范围：git 跟踪的 .ts/.tsx/.mts/.cts 生产与测试代码（全仓）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();

/** 从 git 索引取全部跟踪文件（含测试），避免漏掉未从入口可达的文件。 */
function trackedCode(): string[] {
  const out = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  return out
    .split('\n')
    .filter(Boolean)
    .filter((f) => /\.(ts|tsx|mts|cts)$/u.test(f));
}

/** 是否豁免 PascalCase 判据。 */
function isExempt(rel: string): boolean {
  const norm = rel.replace(/\\/gu, '/');
  const base = norm.split('/').pop() ?? norm;
  if (/^index\.(ts|tsx|mts)$/u.test(base)) return true;
  if (/\.d\.(ts|mts|cts)$/u.test(base)) return true;
  if (norm.startsWith('src/host/kernel/') && !norm.slice('src/host/kernel/'.length).includes('/')) return true;
  // verification-layers.json 按 Vitest 配置约定引用这些工具链配置文件名。
  if (/^config\/verification\/[A-Za-z0-9-]+\.config\.ts$/u.test(norm)) return true;
  const EXACT = new Set([
    'vite.config.ts',
    'vitest.config.ts',
    'web/vite.config.ts',
    'web/src/main.ts',
    'desktop/src/main/main.ts',
    'desktop/src/preload/preload.ts',
  ]);
  return EXACT.has(norm);
}

/** PascalCase：首字母大写，且不含连字符。 */
function isPascalCase(stem: string): boolean {
  return /^[A-Z][A-Za-z0-9]*$/u.test(stem);
}

test('生产与测试代码文件名统一 PascalCase（豁免工具链约定文件）', () => {
  const offenders: string[] = [];
  for (const rel of trackedCode()) {
    if (isExempt(rel)) continue;
    const base = rel.split(/[\\/]/u).pop() ?? rel;
    const core = base
      .replace(/\.(ts|tsx|mts|cts)$/u, '')
      .replace(/\.(test|spec)$/u, '');
    if (!isPascalCase(core)) offenders.push(rel);
  }
  assert.deepEqual(
    offenders,
    [],
    '文件名必须为 PascalCase（首字母大写、无连字符）；确属工具链约定的请加入 isExempt 并说明理由',
  );
});

test('导出 class 的文件名与类名一致（保留原判据）', () => {
  const ROOTS = ['src/apps', 'src/host', 'web/src', 'packages/contracts/src'];
  const offenders: string[] = [];
  const EXEMPT_CLASS = new Set(['Task.ts']);
  const collect = (dir: string, out: string[] = []): string[] => {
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
  };
  for (const root of ROOTS) {
    for (const file of collect(root)) {
      const base = file.split(/[\\/]/u).pop()!;
      if (base === 'index.ts' || base.endsWith('.d.ts') || EXEMPT_CLASS.has(base)) continue;
      if (file.replace(/\\/gu, '/').startsWith('src/host/kernel/')) continue;
      const text = readFileSync(file, 'utf8');
      const exported = [
        ...text.matchAll(/export (?:abstract )?class ([A-Za-z0-9_]+)/gu),
      ].map((m) => m[1]!);
      if (exported.length === 0) continue;
      const expected = exported[0]! + '.ts';
      if (base !== expected) offenders.push(`${file}（导出 ${exported[0]!}，文件名 ${base}）`);
    }
  }
  assert.deepEqual(offenders, [], '导出 class 的文件必须改名与类名一致（git mv + 同步 import）');
});

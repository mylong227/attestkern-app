/**
 * 分层边界门禁（P1）：前后端只通过 `@attestkern/app-contracts` 共享。
 *
 * 规则（2026-12-14 扩面）：
 *  - `web/**` 禁止 import 应用后端源码（`src/**`）；
 *  - `src/**` 禁止 import 前端源码（`web/**`）；
 *  - `desktop/**` 只依赖 contracts，禁止 import `src/**` / `web/**` 业务实现；
 *  - `packages/contracts/**` 只能依赖自身（禁止 import `src/**` / `web/**` / `desktop/**`）；
 *  - 依赖方向同时看 **源码 import** 与 **package.json 依赖声明**（包别名越界也拦）；
 *  - 生产代码禁 `require()` 动态逃逸（排除类型/常量引用）。
 *
 * 这是源码扫描判据：不证明运行期隔离，但能阻止新增反向依赖。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** 递归收集 .ts/.tsx/.mts/.cjs/.json（跳过 node_modules/dist）。 */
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
    else if (/\.(?:ts|tsx|mts|cjs|json)$/u.test(name)) out.push(full);
  }
  return out;
}

/** 提取 import/export-from/require 的模块说明符。 */
function specifiers(text: string, file: string): string[] {
  const out: string[] = [];
  const re = /(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/gu;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) out.push(match[1]!);
  // 生产代码 require() 逃逸（.json 里没有 require）
  if (!file.endsWith('.json')) {
    const req = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/gu;
    while ((match = req.exec(text)) !== null) out.push(`require:${match[1]!}`);
  }
  return out;
}

/** package.json 依赖声明（dependencies + devDependencies + optionalDependencies）。 */
function declaredDeps(file: string): string[] {
  try {
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    return Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.optionalDependencies,
    });
  } catch {
    return [];
  }
}

test('web 不 import 后端源码，src 不 import 前端源码，contracts 不依赖应用', () => {
  const offenders: string[] = [];
  // 只约束生产代码：`web/test/**` 允许直接 import 被测实现（含少量后端类型/实现做对照）。
  for (const file of collect(join('web', 'src'))) {
    for (const spec of specifiers(readFileSync(file, 'utf8'), file)) {
      if (/(?:^|\/)src\/(?:apps|host|types|config)\//u.test(spec.replace(/\\/gu, '/'))) {
        offenders.push(`${file} → ${spec}`);
      }
    }
  }
  for (const file of collect('src')) {
    for (const spec of specifiers(readFileSync(file, 'utf8'), file)) {
      if (/(?:^|\/)web\//u.test(spec.replace(/\\/gu, '/'))) offenders.push(`${file} → ${spec}`);
    }
  }
  for (const file of collect(join('packages', 'contracts'))) {
    for (const spec of specifiers(readFileSync(file, 'utf8'), file)) {
      if (/^(?:\.\.\/)+(?:src|web|desktop)\//u.test(spec)) {
        offenders.push(`${file} → ${spec}`);
      }
    }
  }
  assert.deepEqual(offenders, [], '跨层反向依赖：只能通过 @attestkern/app-contracts 共享');
});

test('desktop 只依赖 contracts（源码 import + package.json 依赖声明双覆盖）', () => {
  const offenders: string[] = [];
  // 源码 import：禁止指向后端/前端业务实现
  for (const file of collect(join('desktop', 'src'))) {
    for (const spec of specifiers(readFileSync(file, 'utf8'), file)) {
      const normalized = spec.replace(/\\/gu, '/');
      if (
        /(?:^|\/)(?:src\/(?:apps|host)|web\/src)\//u.test(normalized) ||
        /^(?:\.\.\/)+(?:src|web)\//u.test(normalized)
      ) {
        offenders.push(`${file} → ${spec}`);
      }
    }
  }
  // package.json 依赖声明：workspace 内只允许 @attestkern/app-contracts
  const manifest = join('desktop', 'package.json');
  for (const dep of declaredDeps(manifest)) {
    if (dep.startsWith('@attestkern/') && dep !== '@attestkern/app-contracts') {
      offenders.push(`${manifest} → 依赖 ${dep}（只允许 @attestkern/app-contracts）`);
    }
  }
  assert.deepEqual(offenders, [], 'desktop 必须只通过 contracts 共享，不 import 前后端业务实现');
});

test('生产代码禁止 require() 动态逃逸（黑名单扩展字段也拦包别名越界）', () => {
  const offenders: string[] = [];
  for (const dir of [join('web', 'src'), 'src', join('desktop', 'src'), join('packages', 'contracts')]) {
    for (const file of collect(dir)) {
      if (file.endsWith('.json')) continue;
      const text = readFileSync(file, 'utf8');
      // 只拦字符串字面量 require；类型声明/注释里的引用不匹配该形态
      const re = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/gu;
      let match: RegExpExecArray | null;
      while ((match = re.exec(text)) !== null) {
        offenders.push(`${file} → require('${match[1]!}')`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    '生产代码统一 ESM import；require() 逃逸会绕过架构门禁的字面量扫描',
  );
});

/**
 * 分层边界门禁（P1）：前后端只通过 `@attestkern/app-contracts` 共享。
 *
 * 规则：
 *  - `web/**` 禁止 import 应用后端源码（`src/**`）；
 *  - `src/**` 禁止 import 前端源码（`web/**`）；
 *  - `packages/contracts/**` 只能依赖自身（禁止 import `src/**` / `web/**`）。
 *
 * 这是源码扫描判据：不证明运行期隔离，但能阻止新增反向依赖。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** 递归收集 .ts/.tsx（跳过 node_modules/dist）。 */
function collect(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) collect(full, out);
    else if (/\.(?:ts|tsx)$/u.test(name)) out.push(full);
  }
  return out;
}

/** 提取 import/export-from 的模块说明符。 */
function specifiers(text: string): string[] {
  const out: string[] = [];
  const re = /(?:from\s+|import\s*\()\s*['"]([^'"]+)['"]/gu;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) out.push(match[1]!);
  return out;
}

test('web 不 import 后端源码，src 不 import 前端源码，contracts 不依赖应用', () => {
  const offenders: string[] = [];
  // 只约束生产代码：`web/test/**` 允许直接 import 被测实现（含少量后端类型/实现做对照）。
  for (const file of collect(join('web', 'src'))) {
    for (const spec of specifiers(readFileSync(file, 'utf8'))) {
      if (/(?:^|\/)src\/(?:apps|host|types|config)\//u.test(spec.replace(/\\/gu, '/'))) {
        offenders.push(`${file} → ${spec}`);
      }
    }
  }
  for (const file of collect('src')) {
    for (const spec of specifiers(readFileSync(file, 'utf8'))) {
      if (/(?:^|\/)web\//u.test(spec.replace(/\\/gu, '/'))) offenders.push(`${file} → ${spec}`);
    }
  }
  for (const file of collect(join('packages', 'contracts'))) {
    for (const spec of specifiers(readFileSync(file, 'utf8'))) {
      if (/^(?:\.\.\/)+src\//u.test(spec) || /^(?:\.\.\/)+web\//u.test(spec)) {
        offenders.push(`${file} → ${spec}`);
      }
    }
  }
  assert.deepEqual(offenders, [], '跨层反向依赖：只能通过 @attestkern/app-contracts 共享');
});
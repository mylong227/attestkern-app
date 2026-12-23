/**
 * 跳过点必须有强制开关（P2-30 恢复的真源判据）。
 *
 * 规则：`tests/**` 与 `web/test/**` 里每一处 `skipIf(...)` / `.skip(...)` / `{ skip: ... }`，
 * 其邻近代码（同一行前后 12 行）必须出现 `ATTESTKERN_REQUIRE_*` 或 `requireBrowser()/
 * requireEnv()/skipUnlessRequired()` —— 否则能力缺失时该判据可以静默跳过，CI 仍是绿的。
 * 平台型 skip（`process.platform !== 'win32'`）必须把条件写在 skip 站点同处，显式暴露。
 *
 * 这是**源码扫描**判据：它不证明运行期一定跑了，但能阻止「新增无开关的 skip」。
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';

const ROOTS = ['tests', join('web', 'test')];
/** skip 关键词（含 vitest 的 skipIf / 对象 skip / 运行时 t.skip）。 */
const SKIP_PATTERN = /\.skipIf\s*\(|\.skip\s*\(|\{\s*skip\s*:/u;
/**
 * 允许的开关引用（任一出现即视为已接强制开关）。
 * `requireEnv(...)` requires a literal capability name so an arbitrary helper call cannot satisfy the gate.
 */
const GUARD_PATTERN =
  /ATTESTKERN_REQUIRE_[A-Z_]+|requireBrowser\s*\(|requireEnv\s*\(\s*['"]ATTESTKERN_REQUIRE_[A-Z_]+['"]\s*\)|skipUnlessRequired\s*\(/u;
/** 平台型 skip 的显式条件：必须与 skip 同一行，避免远处无关的平台判断误放行。 */
const PLATFORM_SKIP_PATTERN = /process\.platform\s*!==\s*['"]win32['"]/u;
/** 邻近窗口（行）。 */
const WINDOW = 12;

/** 递归收集 .ts/.tsx。 */
function collect(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) collect(full, out);
    else if (/\.(?:ts|tsx)$/u.test(name)) out.push(full);
  }
  return out;
}

test('每个 skip 站点都接 ATTESTKERN_REQUIRE_* / require* 开关', () => {
  const offenders: string[] = [];
  for (const root of ROOTS) {
    for (const file of collect(root)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, index) => {
        if (!SKIP_PATTERN.test(line)) return;
        const from = Math.max(0, index - WINDOW);
        const to = Math.min(lines.length, index + WINDOW + 1);
        const nearby = lines.slice(from, to).join('\n');
        const explicitPlatformSkip = PLATFORM_SKIP_PATTERN.test(line);
        if (!GUARD_PATTERN.test(nearby) && !explicitPlatformSkip) {
          offenders.push(`${file}:${String(index + 1)} ${line.trim()}`);
        }
      });
    }
  }
  assert.deepEqual(offenders, [], '以上 skip 未接强制开关（能力缺失时会静默假绿）');
});

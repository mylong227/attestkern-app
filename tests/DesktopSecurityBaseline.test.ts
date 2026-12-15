/**
 * 桌面安全基线判据（CR-2026-12-13 P3-16 收口）：
 * `BrowserWindow` 的 `webPreferences` 必须保持安全默认值。这些键一旦被改松
 * （nodeIntegration:true / contextIsolation:false / sandbox:false / webSecurity:false），
 * preload 的隔离契约即告失效，渲染进程可直取 Node——属高危静默回归，故用静态判据钉死。
 *
 * 纯静态读取，不启动 Electron：解析 Window.ts 的 webPreferences 字面量块，
 * 逐键断言安全值；任何缺失或反值都判失败。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';

const ROOT = process.cwd();
const WINDOW_SOURCE = readFileSync(join(ROOT, 'desktop', 'src', 'main', 'Window.ts'), 'utf8');

/** 截取第一个 `webPreferences: { ... }` 块（到配对的 `},` 前的首个 `  },` 行）。 */
function webPreferencesBlock(source: string): string {
  const start = source.indexOf('webPreferences: {');
  assert.notEqual(start, -1, 'Window.ts 未找到 webPreferences 块');
  const tail = source.slice(start);
  const end = tail.indexOf('\n    },');
  assert.notEqual(end, -1, 'webPreferences 块未正常闭合');
  return tail.slice(0, end);
}

const BLOCK = webPreferencesBlock(WINDOW_SOURCE);

/** 读取布尔键值：`key: true|false`。 */
function boolValue(key: string): boolean | undefined {
  const match = new RegExp(`\\b${key}:\\s*(true|false)\\b`, 'u').exec(BLOCK);
  return match === null ? undefined : match[1] === 'true';
}

test('webPreferences 安全键齐全且为安全值', () => {
  const required: ReadonlyArray<readonly [string, boolean]> = [
    ['sandbox', true],
    ['contextIsolation', true],
    ['nodeIntegration', false],
    ['nodeIntegrationInWorker', false],
    ['nodeIntegrationInSubFrames', false],
    ['webviewTag', false],
    ['webSecurity', true],
    ['allowRunningInsecureContent', false],
    ['experimentalFeatures', false],
  ];
  for (const [key, safe] of required) {
    assert.equal(
      boolValue(key),
      safe,
      `webPreferences.${key} 必须为 ${String(safe)}（当前缺失或被改松）`,
    );
  }
});

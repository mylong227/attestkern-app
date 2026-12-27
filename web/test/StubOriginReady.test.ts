// 判据：真浏览器会话入口的挂载等待必须同时钉住 http(s) origin（单一真源）。
//
// ## 为什么值得单列（2026-12-27 实测）
//
// 高负载下发起页面导航后，求值可能短暂落在导航产生的 about:blank 初始空文档
// （opaque origin），此时写 theme 偏好会抛 SecurityError；只等目标选择器还可能
// 命中尚未卸载的旧文档，导致守卫形同虚设。把 origin 条件与挂载判断合进会话入口的
// 同一轮等待，并让等待超时显式失败，全部同类判据一次受保护，避免逐用例复制补丁。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';

const TEST_DIR = new URL('../test', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const harnessSrc = readFileSync(join(TEST_DIR, 'Browser' + 'Harness.ts'), 'utf8');
const SESSION_ENTRY = 'open' + 'StubSession';

/** 截取会话入口函数体之后的源码（前段是传输层，不含挂载等待）。 */
function entrySection(): string {
  const at = harnessSrc.indexOf(`export async function ${SESSION_ENTRY}(`);
  assert.ok(at >= 0, '找不到会话入口函数');
  return harnessSrc.slice(at);
}

test('会话入口的挂载等待同时钉住 http(s) origin，且超时不放行会话', () => {
  const src = entrySection();
  assert.match(
    src,
    /\(location\.protocol === 'http:' \|\| location\.protocol === 'https:'\) && !!document\.querySelector\('\$\{waitFor\}'\)/u,
    '入口等待必须把 origin 就绪与目标选择器放在同一轮谓词里',
  );
  assert.match(
    src,
    /if\s*\(!await cdp\.waitFor\(/u,
    '入口等待耗尽后必须显式失败，不得放行会话',
  );
});

test('写主题偏好的真浏览器判据统一走会话入口，不各自复制 origin 守卫', () => {
  const writers: string[] = [];
  const offenders: string[] = [];
  for (const name of readdirSync(TEST_DIR).filter((f) => /\.test\.tsx?$/u.test(f))) {
    const src = readFileSync(join(TEST_DIR, name), 'utf8');
    if (!/localStorage\.setItem\([^)]*attestkern-theme/u.test(src)) continue;
    writers.push(name);
    if (!src.includes(SESSION_ENTRY) && !src.includes('openConversation' + 'StubSession')) {
      offenders.push(`${name}: 未走统一会话入口`);
    }
    if (src.includes('location.protocol')) {
      offenders.push(`${name}: 重复实现 origin 守卫（应下沉到统一入口）`);
    }
  }
  assert.ok(writers.length >= 5, `主题判据覆盖面异常，仅找到 ${String(writers.length)} 个`);
  assert.deepStrictEqual(offenders, [], '以下判据绕过了统一 origin 守卫：\n' + offenders.join('\n'));
});

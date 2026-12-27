// 阅读层状态生命周期（2026-12-27 CR）：「证据」阅读层下显式新建任务并首次发送后，
// 中栏必须回到「对话」。`StreamView.view` 是跨会话存活的组件 state，而 `currentView`
// 只在 `!status.showTabs` 时临时回落成 `'chat'`——一旦 tab 重新出现，旧 `'trace'` 就会
// 立即生效，用户刚发出第一条消息就被甩进证据视图。
//
// 为什么是「接线」判据而不是真渲染：jsdom 无布局（clientHeight / offsetHeight 恒 0），
// 全量 StreamView 挂载会撞虚拟化测量循环，与 `StreamThreadSwitch.test.ts` 同口径，
// 这里钉住源码里的复位接线；行为面由真浏览器判据覆盖。

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = readFileSync(
  fileURLToPath(new URL('../src/ui/components/StreamView.tsx', import.meta.url)),
  'utf8',
);

test('无 tab 状态（新任务 / 提交失败）必须把阅读层复位到对话', () => {
  const effect = /React\.useEffect\(\(\) => \{[\s\S]{0,200}?\}, \[status\.showTabs\]\);/u.exec(src);
  assert.ok(effect !== null, '必须存在依赖 [status.showTabs] 的阅读层复位 effect');
  assert.match(effect[0], /setView\('chat'\)/u, 'showTabs 关闭时把 view 复位到 chat');
  assert.match(effect[0], /!status\.showTabs/u, '只在 tab 不可见时复位，不覆盖用户主动切到证据的动作');
});

test('新任务页打开的项目选择器在离开新任务态时必须复位', () => {
  const reset = /React\.useEffect\(\(\) => \{[\s\S]{0,160}?\}, \[isNewTask\]\);/u.exec(src);
  assert.ok(reset !== null, '必须存在依赖 [isNewTask] 的选择器复位 effect');
  assert.match(reset[0], /!isNewTask/u);
  assert.match(reset[0], /setPickingProject\(false\)/u, '离开新任务态关闭目录选择器');
  assert.match(src, /\{isNewTask && pickingProject && props\.onPickProject !== undefined \? \(/u, '首帧也不得渲染残留选择器');
});

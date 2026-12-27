// 显式新建任务的焦点口径（设计 §4.1 / A1）：仅「新建任务」入口把焦点送进输入框；
// 路由恢复 / 项目切换 / 删除当前会话等被动新任务态不抢焦点（避免移动端弹键盘）。
// @vitest-environment jsdom

import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';
import type { AppHost } from '../src/ui/controllers/AppController.ts';

const { AppController } = await import('../src/ui/controllers/AppController.ts');

/** 最小状态宿主：newSession / focusComposer 只用到 patch 与 getState。 */
function makeHost() {
  const state = {
    currentThreadId: 'sess_1' as string | null,
    events: [{ id: 'u1', type: 'user', timestamp: 1, payload: { content: '旧任务' } }] as unknown[],
    paletteOpen: true,
    settingsOpen: true,
    panelModalOpen: true,
    toastState: { seq: 0, message: '', kind: 'info', visible: false },
  };
  const host = {
    patch(action: Partial<typeof state> | ((prev: typeof state) => Partial<typeof state>)) {
      Object.assign(state, typeof action === 'function' ? action(state) : action);
    },
    getState: () => state,
  };
  return { host: host as unknown as AppHost, state };
}

const created: Array<InstanceType<typeof AppController>> = [];
afterEach(() => {
  for (const ctrl of created) ctrl.unmount();
  created.length = 0;
  document.body.innerHTML = '';
});

/** 两帧 rAF 的等待（与 focusComposer 同口径）。 */
function nextFrames(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

test('显式新建：清空视图、关浮层并把焦点送进输入框', async () => {
  document.body.innerHTML = '<div class="composer"><textarea class="composer-input"></textarea></div>';
  const ta = document.querySelector<HTMLTextAreaElement>('.composer textarea')!;
  ta.scrollIntoView = () => {}; // jsdom 无 scrollIntoView
  const { host, state } = makeHost();
  const ctrl = new AppController(host);
  created.push(ctrl);

  ctrl.explicitNewSession();
  await nextFrames();

  assert.strictEqual(state.currentThreadId, null, '清空当前会话');
  assert.deepStrictEqual(state.events, [], '清空旧事件');
  assert.strictEqual(state.paletteOpen, false, '关闭命令面板');
  assert.strictEqual(state.settingsOpen, false, '关闭设置');
  assert.strictEqual(state.panelModalOpen, false, '关闭控制台抽屉');
  assert.strictEqual(document.activeElement, ta, '焦点进入输入框（§4.1 A1）');
});

test('被动新建（项目切换 / 路由恢复通道）不抢焦点', async () => {
  document.body.innerHTML = '<div class="composer"><textarea class="composer-input"></textarea></div>';
  const { host, state } = makeHost();
  const ctrl = new AppController(host);
  created.push(ctrl);

  ctrl.sessions.newSession();
  await nextFrames();

  assert.strictEqual(state.currentThreadId, null, '同样清空视图');
  assert.notStrictEqual(document.activeElement, document.querySelector('.composer textarea'), '不抢焦点');
});

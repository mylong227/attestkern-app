// toast 定时器判据（2026-10-28 前端审计低危）。
//
// ## 缺陷形态
//
// 旧实现用**文案相等**判断「这条定时器该不该隐藏当前 toast」：
// 2.2s 内两次弹出同一句话时，第一条的定时器会把第二条提前熄灭（用户少看一半时间，且第二句
// 可能带着不同的 kind）。
//
// ## 判据
//
// 同一文案在 t=0 与 t=1000ms 各弹一次：A 的定时器到点（t≈2200）后 B 必须仍在；B 自己的定时器
// 到点（t≈3200）才隐藏。
//
// 直跑（web 测试统一入口）：npm run web:test
// @vitest-environment jsdom

import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import type { AppHost } from '../src/ui/controllers/AppController.ts';

const { AppController } = await import('../src/ui/controllers/AppController.ts');

/** 最小状态宿主：AppController 的构造与 showToast 只用到 patch / getState。 */
function makeHost() {
  const state = {
    toastState: { seq: 0, message: '', kind: 'info', visible: false },
  };
  const host = {
    patch(action: Partial<typeof state> | ((prev: typeof state) => Partial<typeof state>)) {
      Object.assign(state, typeof action === 'function' ? action(state) : action);
    },
    getState: () => state,
  };
  return { host: host as unknown as AppHost, state } as {
    host: AppHost;
    state: typeof state;
  };
}

test('toast：相同文案连弹两次，第一条的定时器不得提前熄灭第二条', () => {
  vi.useFakeTimers();
  try {
    const { host, state } = makeHost();
    const ctrl = new AppController(host);
    ctrl.showToast('同一句');
    vi.advanceTimersByTime(1000);
    ctrl.showToast('同一句');
    assert.strictEqual(state.toastState.seq, 2, '每次弹出都必须有自己的序号');
    assert.strictEqual(state.toastState.visible, true);
    // 第一条的 2.2s 定时器到点：它只负责自己那一条（seq=1），不得熄灭当前的 seq=2。
    vi.advanceTimersByTime(1300);
    assert.strictEqual(state.toastState.visible, true, '第二条必须仍在显示（旧实现会在这里被提前熄灭）');
    // 第二条自己的定时器到点才隐藏。
    vi.advanceTimersByTime(1000);
    assert.strictEqual(state.toastState.visible, false, '第二条到点后必须隐藏');
    ctrl.unmount();
  } finally {
    vi.useRealTimers();
  }
});

/** 模拟 React 状态尚未提交：patch 先记录，microtask 后才写回 getState 可见状态。 */
function makeDeferredHost() {
  const state = {
    toastState: { seq: 0, message: '', kind: 'info', visible: false },
  };
  const patches: Array<{ seq: number; message: string }> = [];
  const host = {
    patch(action: Partial<typeof state> | ((prev: typeof state) => Partial<typeof state>)) {
      const next = typeof action === 'function' ? action(state) : action;
      if (next.toastState) patches.push({ seq: next.toastState.seq, message: next.toastState.message });
      queueMicrotask(() => Object.assign(state, next));
    },
    getState: () => state,
  };
  return { host: host as unknown as AppHost, patches } as {
    host: AppHost;
    patches: Array<{ seq: number; message: string }>;
  };
}

test('toast：同一 tick 连发两条不撞号（不得读未提交的 React 状态）', async () => {
  const { host, patches } = makeDeferredHost();
  const ctrl = new AppController(host);
  try {
    ctrl.showToast('第一条');
    ctrl.showToast('第二条');
    // 旧实现两条都读 seq=0 ⇒ 都写 seq=1；控制器内自增必须是 1 / 2。
    assert.deepEqual(
      patches.map((item) => item.seq),
      [1, 2],
    );
    assert.deepEqual(
      patches.map((item) => item.message),
      ['第一条', '第二条'],
    );
  } finally {
    ctrl.unmount();
  }
  await Promise.resolve();
});

test('toast：unmount 清理待触发的自动隐藏定时器', () => {
  vi.useFakeTimers();
  try {
    const { host, state } = makeHost();
    const ctrl = new AppController(host);
    ctrl.showToast('卸载前');
    assert.strictEqual(state.toastState.visible, true);
    ctrl.unmount();
    // 定时器若未被清理，这里会把 visible 改成 false（即使没有组件还在消费它）。
    vi.advanceTimersByTime(3000);
    assert.strictEqual(state.toastState.visible, true, '卸载后不得再 patch toast 状态');
  } finally {
    vi.useRealTimers();
  }
});

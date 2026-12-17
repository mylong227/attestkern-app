// 导出宿主接线判据：AppController 注入给 SessionExportController 的四个状态字段必须是实时 getter。
// 旧实现用对象字面量普通 getter（this 指向注入对象）并在构造期快照 sessions/currentThreadId，
// 结果是 exportSession 必抛错、copySessionLink 恒提示「还没有可分享的会话」。
// @vitest-environment jsdom

import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import type { AppHost } from '../src/ui/controllers/AppController.ts';

const { AppController } = await import('../src/ui/controllers/AppController.ts');

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

afterEach(() => {
  vi.restoreAllMocks();
  if (originalCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', originalCreateObjectURL);
  else Reflect.deleteProperty(URL, 'createObjectURL');
  if (originalRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectURL);
  else Reflect.deleteProperty(URL, 'revokeObjectURL');
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

/**
 * 构造最小 AppHost：只覆盖导出接线与 toast 需要的字段。
 * @returns 宿主桩与可外部改写的状态对象
 */
function makeHost() {
  const state = {
    toastState: { seq: 0, message: '', kind: 'info', visible: false },
    events: [] as unknown[],
    sessions: [] as Array<{ id: string; label: string }>,
    currentThreadId: null as string | null,
    historyHasMore: false,
    connected: false,
    streamState: 'closed',
  };
  const host = {
    patch(action: Partial<typeof state> | ((prev: typeof state) => Partial<typeof state>)) {
      Object.assign(state, typeof action === 'function' ? action(state) : action);
    },
    getState: () => state,
  };
  return { host: host as unknown as AppHost, state };
}

test('export host：导出与复制链接都读取构造后的当前会话', async () => {
  const createObjectURL = vi.fn(() => 'blob:stub');
  const revokeObjectURL = vi.fn(() => undefined);
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

  const { host, state } = makeHost();
  const ctrl = new AppController(host);
  try {
    // 构造后再填当前会话：构造期快照实现会在这里永久错位。
    state.currentThreadId = 'thread-1';
    state.sessions = [{ id: 'thread-1', label: '会话一' }];
    state.events = [
      { id: 'e1', type: 'assistant', timestamp: 1, payload: { content: '你好' } },
    ];
    state.historyHasMore = false;

    ctrl.exportSession();
    assert.equal(state.toastState.message, '已导出会话 Markdown');
    assert.equal(createObjectURL.mock.calls.length, 1, '应真的生成一次下载 Blob URL');

    ctrl.copySessionLink();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(state.toastState.message, '已复制会话链接');
    assert.equal(writeText.mock.calls.length, 1);
    assert.match(String(writeText.mock.calls[0]?.[0]), /#thread=thread-1$/u);
  } finally {
    ctrl.unmount();
  }
});

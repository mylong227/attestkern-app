// 容量 hook 的配额刷新边界。
//
// 配额来自当前工作区预算与生效模型档位，不是会话数据：
//   · 同一工作区切会话只换上下文数据，不重复拉取配额；
//   · workspaceEpoch / configEpoch 变化必须重取配额；
//   · 回合推进与手动刷新仍更新配额，失败重试受节流约束；
//   · 在飞配额请求不会被「跳过节流的切会话」取消或留下悬挂 loading。
//
// @vitest-environment jsdom
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import * as React from 'react';
import { AppContext } from '../src/ui/Context.ts';
import type { AppContextValue } from '../src/ui/Context.ts';
import { useCapacityReport } from '../src/ui/components/UseCapacityReport.ts';
import { act, fireEvent, flatApiStub, render } from './RtlHarness.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

/** 直接暴露 hook 的取数结果、loading/error 与手动刷新入口。 */
function CapacityProbe(): React.ReactElement {
  const state = useCapacityReport(false);
  return React.createElement(
    'div',
    null,
    React.createElement('span', { 'data-testid': 'usage-thread' }, state.usage?.threadId ?? 'none'),
    React.createElement('span', { 'data-testid': 'quota' }, state.quota?.dayKey ?? 'none'),
    React.createElement('span', { 'data-testid': 'loading' }, state.loading ? 'yes' : 'no'),
    React.createElement('span', { 'data-testid': 'error' }, state.error ?? ''),
    React.createElement(
      'button',
      { 'data-testid': 'reload', type: 'button', onClick: state.reload },
      'reload',
    ),
  );
}

interface ContextOptions {
  readonly sessionId: string | null;
  readonly sessionTick: number;
  readonly workspaceEpoch?: number;
  readonly configEpoch?: number;
}

function contextValue(api: unknown, options: ContextOptions): AppContextValue {
  return {
    api: api as AppContextValue['api'],
    toast: () => undefined,
    dialog: { confirm: async () => true, prompt: async () => null } as unknown as AppContextValue['dialog'],
    sessionId: options.sessionId,
    sessionTick: options.sessionTick,
    workspaceEpoch: options.workspaceEpoch ?? 0,
    configEpoch: options.configEpoch ?? 0,
  };
}

function treeFor(api: unknown, options: ContextOptions): React.ReactElement {
  return React.createElement(
    AppContext.Provider,
    { value: contextValue(api, options) },
    React.createElement(CapacityProbe),
  );
}

/** 让挂载/更新产生的即时 Promise 链与 React 状态提交全部落地。 */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** 冻结 Date.now，精确控制容量节流窗口而不真实等待。 */
function freezeClock(start: number = 1_000_000): { advance: (ms: number) => void } {
  const clock = { now: start };
  vi.spyOn(Date, 'now').mockImplementation(() => clock.now);
  return {
    advance: (ms: number): void => {
      clock.now += ms;
    },
  };
}

function textOf(ui: ReturnType<typeof render>, testId: string): string {
  return ui.container.querySelector(`[data-testid="${testId}"]`)?.textContent ?? '';
}

test('同一工作区切会话只重取 context.usage；回合推进与手动刷新仍更新配额', async () => {
  const clock = freezeClock();
  const counters = {
    usage: 0,
    quota: 0,
    threads: [] as Array<string | undefined>,
  };
  const api = flatApiStub({
    contextUsage: (threadId?: string) => {
      counters.usage += 1;
      counters.threads.push(threadId);
      return Promise.resolve({ threadId: threadId ?? 'none' });
    },
    quotaGet: () => {
      counters.quota += 1;
      return Promise.resolve({ dayKey: `q${counters.quota}` });
    },
  });

  const ui = render(treeFor(api, { sessionId: 'thread-a', sessionTick: 0 }));
  await settle();
  assert.equal(counters.usage, 1);
  assert.equal(counters.quota, 1);
  assert.equal(counters.threads[0], 'thread-a');
  assert.equal(textOf(ui, 'quota'), 'q1');

  // 切会话：sessionId 与 sessionTick 同批变化，只应产生新的 context.usage 请求。
  ui.rerender(treeFor(api, { sessionId: 'thread-b', sessionTick: 1 }));
  await settle();
  assert.equal(counters.usage, 2);
  assert.equal(counters.threads[1], 'thread-b');
  assert.equal(counters.quota, 1, '同一工作区切会话不得重复请求 quota.get');

  // 同一会话内回合推进（sessionTick 变化）：超过节流窗口后配额仍应刷新。
  clock.advance(1600);
  ui.rerender(treeFor(api, { sessionId: 'thread-b', sessionTick: 2 }));
  await settle();
  assert.equal(counters.usage, 3);
  assert.equal(counters.quota, 2);
  assert.equal(textOf(ui, 'quota'), 'q2');

  // 手动刷新必须立即重取两者，不受节流窗口限制。
  fireEvent.click(ui.container.querySelector('[data-testid="reload"]') as Element);
  await settle();
  assert.equal(counters.usage, 4);
  assert.equal(counters.quota, 3);
  assert.equal(counters.threads[3], 'thread-b');
  assert.equal(textOf(ui, 'quota'), 'q3');
});

test('workspaceEpoch / configEpoch 变化必须重取配额（即使与切会话同批发生）', async () => {
  freezeClock();
  let quotaCalls = 0;
  let usageCalls = 0;
  const api = flatApiStub({
    contextUsage: (threadId?: string) => {
      usageCalls += 1;
      return Promise.resolve({ threadId: threadId ?? 'none' });
    },
    quotaGet: () => {
      quotaCalls += 1;
      return Promise.resolve({ dayKey: `q${quotaCalls}` });
    },
  });

  const ui = render(
    treeFor(api, { sessionId: 'thread-a', sessionTick: 0, workspaceEpoch: 0, configEpoch: 0 }),
  );
  await settle();
  assert.deepEqual({ usageCalls, quotaCalls }, { usageCalls: 1, quotaCalls: 1 });

  // 跨项目打开会话：workspaceEpoch 先变化，即使会话与节流时间不变也必须重取配额。
  ui.rerender(
    treeFor(api, { sessionId: 'thread-a', sessionTick: 0, workspaceEpoch: 1, configEpoch: 0 }),
  );
  await settle();
  assert.deepEqual({ usageCalls, quotaCalls }, { usageCalls: 1, quotaCalls: 2 });
  assert.equal(textOf(ui, 'quota'), 'q2');

  // workspaceEpoch 与会话同批变化：既取新会话 usage，也取新工作区配额。
  ui.rerender(
    treeFor(api, { sessionId: 'thread-b', sessionTick: 1, workspaceEpoch: 2, configEpoch: 0 }),
  );
  await settle();
  assert.deepEqual({ usageCalls, quotaCalls }, { usageCalls: 2, quotaCalls: 3 });
  assert.equal(textOf(ui, 'usage-thread'), 'thread-b');
  assert.equal(textOf(ui, 'quota'), 'q3');

  // 同一工作区内保存配置/切换模型：configEpoch 变化也必须重取配额。
  ui.rerender(
    treeFor(api, { sessionId: 'thread-b', sessionTick: 1, workspaceEpoch: 2, configEpoch: 1 }),
  );
  await settle();
  assert.deepEqual({ usageCalls, quotaCalls }, { usageCalls: 2, quotaCalls: 4 });
  assert.equal(textOf(ui, 'quota'), 'q4');
});

test('配额失败后受节流约束：回合 tick 与切会话不持续重试，窗口到期才重试', async () => {
  const clock = freezeClock();
  let quotaCalls = 0;
  let failing = true;
  const api = flatApiStub({
    contextUsage: (threadId?: string) => Promise.resolve({ threadId: threadId ?? 'none' }),
    quotaGet: () => {
      quotaCalls += 1;
      return failing
        ? Promise.reject(new Error('quota down'))
        : Promise.resolve({ dayKey: 'q-retry' });
    },
  });

  const ui = render(treeFor(api, { sessionId: 'thread-a', sessionTick: 0 }));
  await settle();
  assert.equal(quotaCalls, 1);
  assert.match(textOf(ui, 'error'), /quota down/);

  // 失败后同一节流窗口内的高频回合 tick 不得绕过节流。
  clock.advance(100);
  ui.rerender(treeFor(api, { sessionId: 'thread-a', sessionTick: 1 }));
  await settle();
  assert.equal(quotaCalls, 1, '节流窗口内回合 tick 不得重试 quota');

  // 配额尚未成功也不能把每次切会话变成重试入口。
  ui.rerender(treeFor(api, { sessionId: 'thread-b', sessionTick: 2 }));
  await settle();
  assert.equal(quotaCalls, 1, '配额失败后切会话仍须遵守节流');

  // 窗口到期后的回合推进才允许再试，成功后清错误并刷新数据。
  failing = false;
  clock.advance(1600);
  ui.rerender(treeFor(api, { sessionId: 'thread-b', sessionTick: 3 }));
  await settle();
  assert.equal(quotaCalls, 2);
  assert.equal(textOf(ui, 'error'), '');
  assert.equal(textOf(ui, 'quota'), 'q-retry');
  assert.equal(textOf(ui, 'loading'), 'no');
});

test('进行中的配额刷新在切会话后继续生效，不丢结果也不悬挂 loading', async () => {
  let quotaCalls = 0;
  let resolvePending: ((value: unknown) => void) | undefined;
  const api = flatApiStub({
    contextUsage: (threadId?: string) => Promise.resolve({ threadId: threadId ?? 'none' }),
    quotaGet: () => {
      quotaCalls += 1;
      if (quotaCalls === 1) return Promise.resolve({ dayKey: 'q1' });
      return new Promise((resolve) => {
        resolvePending = resolve;
      });
    },
  });

  const ui = render(treeFor(api, { sessionId: 'thread-a', sessionTick: 0 }));
  await settle();
  assert.equal(quotaCalls, 1);
  assert.equal(textOf(ui, 'quota'), 'q1');
  assert.equal(textOf(ui, 'loading'), 'no');

  // 手动刷新发起第二次配额请求并保持挂起。
  fireEvent.click(ui.container.querySelector('[data-testid="reload"]') as Element);
  await settle();
  assert.equal(quotaCalls, 2);
  assert.equal(textOf(ui, 'loading'), 'yes');

  // 请求进行中切会话：这是同一工作区/模型配置下的全局配额，不得取消该请求或另发请求。
  ui.rerender(treeFor(api, { sessionId: 'thread-b', sessionTick: 1 }));
  await settle();
  assert.equal(quotaCalls, 2);
  assert.equal(textOf(ui, 'loading'), 'yes');

  // 第二次请求完成：新数据生效，loading 正常归位。
  resolvePending?.({ dayKey: 'q2' });
  await settle();
  assert.equal(textOf(ui, 'quota'), 'q2');
  assert.equal(textOf(ui, 'loading'), 'no');
  assert.equal(textOf(ui, 'usage-thread'), 'thread-b');
});

test('StrictMode 双跑 effect 仍能落地首屏容量数据，不因跳过节流丢弃首个请求', async () => {
  let usageCalls = 0;
  let quotaCalls = 0;
  const api = flatApiStub({
    contextUsage: (threadId?: string) => {
      usageCalls += 1;
      return Promise.resolve({ threadId: threadId ?? 'none' });
    },
    quotaGet: () => {
      quotaCalls += 1;
      return Promise.resolve({ dayKey: 'q1' });
    },
  });

  const ui = render(
    React.createElement(
      React.StrictMode,
      null,
      treeFor(api, { sessionId: 'thread-a', sessionTick: 0 }),
    ),
  );
  await settle();
  assert.equal(usageCalls, 1);
  assert.equal(quotaCalls, 1);
  assert.equal(textOf(ui, 'usage-thread'), 'thread-a');
  assert.equal(textOf(ui, 'quota'), 'q1');
  assert.equal(textOf(ui, 'loading'), 'no');
});

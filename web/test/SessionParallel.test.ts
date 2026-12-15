// 并行会话判据（2026-11-29）：另一个会话在跑时，新开会话**立即开跑**而不是排队。
//
// 背景（用户截图）：服务端 `activeTurns` 本来就是按会话记账的（`turns.run` 的单飞锁只锁同一
// threadId），侧栏也有「运行中」与「N 个会话在跑」；卡住的是输入区——它把「任意会话在跑」
// 当成「当前会话忙」，于是新会话的消息只能进队列。
//
// 这一层是本次改动的"政策点"：
//   · 别的会话在跑 ⇒ 当前视图发送立即开跑（并行），不排队、不插话；
//   · 同一会话在跑 ⇒ 仍旧按聊天模式分流（排队 / 插话），不得并出第二个回合；
//   · 两个回合重叠时保持当前视图逐字输出，增量按 sessionId 归属过滤；
//   · 后台会话收尾不得清掉当前视图的忙碌态；停止只停当前视图那一个。
//
// 直跑 `npx vitest run --project fast web/test/sessionParallel.test.ts`。
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import type { AppHost, AppServices } from '../src/ui/controllers/AppController.ts';
import type { SessionController } from '../src/ui/controllers/SessionController.ts';
import type { TurnRunResult } from '../src/types/Models.ts';

const { ComposerController } = await import('../src/ui/controllers/ComposerController.ts');

/** 可控延迟（模拟在飞回合）。 */
function deferred<T = unknown>() {
  let resolve!: (v: T | PromiseLike<T>) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 让出一轮宏任务（`send` 里是 `await runRound`）。 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** 构造宿主 + 控制器（视图代数用真实自增语义，收尾归属判定才有意义）。 */
function makeController() {
  const state: Record<string, unknown> = {
    events: [],
    currentThreadId: 't1',
    sessions: [],
    streamText: '',
    finalizedStreamText: '',
    busy: false,
    streamOwnedByView: false,
    activeTool: null,
    liveInputs: [],
    toolResults: {},
    composerSeed: null,
    chatMode: 'queue',
    queuedMessages: [],
    queuePaused: false,
  };
  const host = {
    patch(action: unknown) {
      const next =
        typeof action === 'function'
          ? (action as (prev: Record<string, unknown>) => Record<string, unknown>)(state)
          : (action as Record<string, unknown>);
      Object.assign(state, next);
    },
    getState: () => state,
  };
  const runCalls: Record<string, unknown>[] = [];
  const aborts: unknown[] = [];
  /** 每个 runTurn 调用对应一个可手动收尾的闸门（按调用顺序）。 */
  const gates: ReturnType<typeof deferred<TurnRunResult>>[] = [];
  const api = {
    threads: {
      runTurn(params: Record<string, unknown>) {
        runCalls.push(params);
        const gate = deferred<TurnRunResult>();
        gates.push(gate);
        return gate.promise;
      },
      abortTurn(id?: unknown) {
        aborts.push(id);
        return Promise.resolve({ ok: true });
      },
      interjectTurn: async () => ({ ok: true, action: 'steered' }),
      steerTurn: async () => ({ ok: true }),
    },
    config: { updateConfig: async () => ({ ok: true }) },
  };
  const services = {
    api,
    toast: () => {},
    reducers: { appendFinalText: (events: unknown) => events },
    stream: {},
    toastSvc: {},
    dialogSvc: {},
    navigate: () => {},
  };
  let epochCount = 0;
  /** 模拟「点新建」：视图摘除会让代数 +1（见 ViewAttachment.detach）。 */
  const detachView = (): void => {
    epochCount += 1;
  };
  const sessions = {
    async refreshSessions() {},
    clearRemoteBusy() {},
    hasRemoteBusy: () => false,
    streamPhase() {},
    viewAttachment: {
      attach: () => (epochCount += 1),
      epoch: () => epochCount,
      detached: false,
      detach: detachView,
    },
    modes: { flush: async () => {} },
  };
  const ctrl = new ComposerController(
    host as unknown as AppHost,
    services as unknown as AppServices,
    sessions as unknown as SessionController,
  );
  return { state, ctrl, runCalls, aborts, gates, detachView, api };
}

test('并行会话：切到另一个会话发送时立即开跑，不排队', async () => {
  const { state, ctrl, runCalls, gates } = makeController();
  const first = ctrl.send('任务一', [], []);
  await flush();
  assert.strictEqual(runCalls.length, 1);
  assert.strictEqual(state.busy, true);
  assert.strictEqual(state.streamOwnedByView, true, '只有本视图一个回合时增量可归属');

  // 用户切到另一个会话（loadThread 后的视图）：此时发送必须立刻开跑，而不是入队。
  state.currentThreadId = 't2';
  const second = ctrl.send('任务二', [], []);
  await flush();
  assert.strictEqual(runCalls.length, 2, '另一个会话在跑不应挡住新会话');
  assert.strictEqual(runCalls[1]?.['threadId'], 't2');
  assert.strictEqual((state.queuedMessages as unknown[]).length, 0, '并行不经过队列');
  assert.strictEqual(state.busy, true, '当前视图自己的回合在跑');

  // 两个回合重叠：增量无法归属（载荷不带 sessionId）⇒ 不逐字。
  assert.strictEqual(state.streamOwnedByView, true, '重叠期间仍接收本会话增量，按 sessionId 隔离');

  gates[0]!.resolve({ threadId: 't1' });
  gates[1]!.resolve({ threadId: 't2' });
  await first;
  await second;
});

test('并行会话：后台会话收尾不清掉当前视图的忙碌态，收尾后增量恢复归属', async () => {
  const { state, ctrl, gates } = makeController();
  const first = ctrl.send('任务一', [], []);
  await flush();
  state.currentThreadId = 't2';
  const second = ctrl.send('任务二', [], []);
  await flush();
  assert.strictEqual(state.busy, true);

  // t1（后台会话）先收尾：当前视图看的是 t2，忙碌态必须保持。
  gates[0]!.resolve({ threadId: 't1' });
  await first;
  await flush();
  assert.strictEqual(state.busy, true, '后台回合收尾不得把当前视图清成空闲');
  assert.strictEqual(state.streamOwnedByView, true, '只剩一个回合（且属于本视图）⇒ 恢复逐字');

  gates[1]!.resolve({ threadId: 't2' });
  await second;
  await flush();
  assert.strictEqual(state.busy, false, '本视图回合结束后才转空闲');
});

test('并行会话：停止只停当前视图那一个回合（不误停后台会话）', async () => {
  const { state, ctrl, aborts, gates } = makeController();
  const first = ctrl.send('任务一', [], []);
  await flush();
  state.currentThreadId = 't2';
  const second = ctrl.send('任务二', [], []);
  await flush();

  ctrl.stop();
  assert.deepStrictEqual(aborts, ['t2'], 'abortTurn 必须只带当前视图的会话 id');
  assert.strictEqual(state.busy, false, '停止后当前视图立即空闲（后台会话仍在跑）');

  gates[1]!.resolve({ threadId: 't2' });
  await second;
  // 后台会话（t1）不受影响：其 promise 仍待收尾，收尾后也不得改写视图。
  assert.strictEqual(state.busy, false);
  // 停止 t2 会写一条「已中止」系统提示（属当前视图）；t1 收尾不得再往视图里写任何东西。
  const before = (state.events as unknown[]).length;
  gates[0]!.resolve({ threadId: 't1' });
  await first;
  await flush();
  assert.strictEqual(state.busy, false, '后台会话收尾同样不得把视图点亮');
  assert.strictEqual(
    (state.events as unknown[]).length,
    before,
    '后台会话的收尾不写进当前视图（含正文/错误/中止提示）',
  );
});

test('并行会话：新会话回合在跑时点「新建」再发一条，必须新开跑（占位回合不属于新视图）', async () => {
  // 2026-11-29 用户实测：先开一个会话（新会话首条 ⇒ 回合登记在占位键上），再点「新建」开
  // 另一个会话发送 ⇒ 被加入队列。根因：占位键仍指向上一代的在跑回合，`runForView()` 把
  // 新视图误判成「本会话在跑」。占位回合只属于发起它的那一代视图（detach 推进代数）。
  const { state, ctrl, runCalls, gates, detachView } = makeController();
  state.currentThreadId = '';
  const first = ctrl.send('会话 A 的第一条', [], []);
  await flush();
  assert.strictEqual(runCalls.length, 1);
  assert.strictEqual(state.busy, true);

  // 用户点「新建」：视图摘除（代数 +1）、当前会话清空；会话 A 的回合仍在后台跑。
  detachView();
  state.currentThreadId = null;
  state.busy = false;

  const second = ctrl.send('会话 B 的第一条', [], []);
  await flush();
  assert.strictEqual(runCalls.length, 2, '新会话必须立即开跑，不得进队列');
  assert.strictEqual((state.queuedMessages as unknown[]).length, 0, '不得入队');
  assert.strictEqual(runCalls[1]?.['prompt'], '会话 B 的第一条');
  const a = String(runCalls[0]?.['threadId']);
  const b = String(runCalls[1]?.['threadId']);
  assert.ok(b.startsWith('sess_'), '新会话执行前必须确定 id');
  assert.notEqual(a, b, '不同任务必须使用不同 id');
  assert.strictEqual(state.busy, true, '新会话自己的回合在跑');
  assert.strictEqual(state.streamOwnedByView, true, '两个回合重叠时仍允许当前会话的已标注增量');

  gates[0]!.resolve({ threadId: a });
  gates[1]!.resolve({ threadId: b });
  await first;
  await second;
  await flush();
  assert.strictEqual(state.busy, false);
});

test('并行会话：未取得 id 的 A 有待发消息时，新建 B 仍立即执行自己的消息', async () => {
  const { state, ctrl, runCalls, gates, detachView } = makeController();
  state.currentThreadId = null;
  const first = ctrl.send('A 首条', [], []);
  await ctrl.send('A 续条', [], []);
  detachView();
  state.currentThreadId = null;
  const second = ctrl.send('B 首条', [], []);
  const a = String(runCalls[0]?.['threadId']);
  const b = String(runCalls[1]?.['threadId']);
  assert.strictEqual(runCalls.length, 2);
  assert.strictEqual(runCalls[1]?.['prompt'], 'B 首条', '不得取走 A 的排队消息');
  await ctrl.send('B 续条', [], []);
  assert.deepEqual(ctrl.chatQueue.messagesForThread(b).map((item) => item.prompt), ['B 续条']);
  gates[1]!.resolve({ threadId: b });
  await second;
  assert.strictEqual(runCalls[2]?.['prompt'], 'B 续条');
  assert.strictEqual(runCalls[2]?.['threadId'], b);
  gates[2]!.resolve({ threadId: b });
  await flush();
  gates[0]!.resolve({ threadId: a });
  await first;
  state.currentThreadId = a;
  ctrl.queueDrain();
  assert.strictEqual(runCalls[3]?.['prompt'], 'A 续条', '后台 A 的消息应保留并绑定到 A');
  assert.strictEqual(runCalls[3]?.['threadId'], a);
  gates[3]!.resolve({ threadId: a });
  await flush();
});

test('并行会话：同一会话在跑时发送仍旧排队（不得并出第二个回合）', async () => {
  const { state, ctrl, runCalls, gates } = makeController();
  const first = ctrl.send('任务一', [], []);
  await flush();
  await ctrl.send('任务一续', [], []);
  assert.strictEqual(runCalls.length, 1, '同一会话不得并行第二个回合');
  assert.strictEqual((state.queuedMessages as unknown[]).length, 1, '按聊天模式入队');
  gates[0]!.resolve({ threadId: 't1' });
  await first;
  await flush();
  assert.strictEqual(runCalls.length, 2, '收尾后续发队列（同一会话串行）');
  gates[1]!.resolve({ threadId: 't1' });
});

test('新会话首回合失败后，剩余待发消息继续归属于同一个任务', async () => {
  const { state, ctrl, runCalls, gates } = makeController();
  state.currentThreadId = null;
  const first = ctrl.send('首条', [], []);
  const id = String(runCalls[0]?.['threadId']);
  await ctrl.send('第二条', [], []);
  await ctrl.send('第三条', [], []);
  gates[0]!.reject(new Error('model unavailable'));
  await first;
  assert.strictEqual(runCalls[1]?.['prompt'], '第二条');
  gates[1]!.resolve({ threadId: id });
  await flush();
  assert.strictEqual(runCalls[2]?.['prompt'], '第三条', '代数更新后不得遗失剩余队列');
  assert.strictEqual(runCalls[2]?.['threadId'], id);
  gates[2]!.resolve({ threadId: id });
  await flush();
});

test('并行会话：新会话发送前确定 id，插话仍按「本会话在跑」分流', async () => {
  // 实机回归（2026-11-29 chatQueueE2e 插话模式）：新会话发出后、turns.run 回执到达前，
  // 服务端推来的 thread.event 带 sessionId ⇒ 前端提前认领 currentThreadId。
  // 若只按会话 id 查在跑回合，就会把「正在生成」误判成「空闲」：插话变成并出第二个回合。
  // 注意初始值是空串而不是 null——路由/首屏初始化会写 `''`，它不是会话 id。
  const { state, ctrl, runCalls, gates } = makeController();
  state.currentThreadId = '';
  const first = ctrl.send('新会话第一条', [], []);
  await flush();
  assert.strictEqual(runCalls.length, 1);
  const id = String(runCalls[0]?.['threadId']);
  assert.equal(state.currentThreadId, id, '无需等待事件即可确定目标会话');

  // 事件提前认领：视图有了会话 id，但 turns.run 还没回执（回合仍在占位键上）。
  state.chatMode = 'steer';
  await ctrl.send('补充一句', [], []);
  assert.strictEqual(runCalls.length, 1, '认领后不得并出第二个回合');
  gates[0]!.resolve({ threadId: id });
  await first;
  await flush();
  assert.strictEqual(state.busy, false);
});

test('新会话首个事件之前停止，只取消该任务，不发送全局停止参数', async () => {
  const { state, ctrl, runCalls, aborts, gates, detachView } = makeController();
  const first = ctrl.send('后台 A', [], []);
  detachView();
  state.currentThreadId = null;
  const second = ctrl.send('新任务 B', [], []);
  const b = String(runCalls[1]?.['threadId']);
  ctrl.stop();
  assert.deepEqual(aborts, [b]);
  assert.equal(ctrl.runningCount(), 1, '后台 A 必须仍然运行');
  gates[1]!.resolve({ threadId: b });
  gates[0]!.resolve({ threadId: 't1' });
  await Promise.all([first, second]);
});

test('没有 randomUUID 的远程 HTTP 环境仍可建立独立会话', async () => {
  const crypto = globalThis.crypto;
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
  try {
    const { state, ctrl, runCalls, gates } = makeController();
    state.currentThreadId = null;
    const pending = ctrl.send('remote task', [], []);
    const id = String(runCalls[0]?.['threadId']);
    assert.match(id, /^sess_[a-f0-9]{32}$/);
    gates[0]!.resolve({ threadId: id });
    await pending;
  } finally {
    vi.unstubAllGlobals();
  }
});

test('A 插话响应晚于切换 B 时，不得中断 B 或把消息送入 B 队列', async () => {
  const { state, ctrl, runCalls, gates, detachView, api } = makeController();
  const response = deferred<{ ok: boolean; action: string }>();
  api.threads.interjectTurn = () => response.promise;
  const first = ctrl.send('A', [], []);
  state.chatMode = 'steer';
  const interjection = ctrl.send('给 A 的追加指令', [], []);
  detachView();
  state.currentThreadId = 't2';
  const second = ctrl.send('B', [], []);
  response.resolve({ ok: true, action: 'interrupted' });
  await interjection;
  const queued = state.queuedMessages as { threadId: string; prompt: string }[];
  assert.deepEqual(queued.map((item) => item.threadId), ['t1']);
  assert.deepEqual(ctrl.chatQueue.messagesForThread('t2'), []);
  gates[1]!.resolve({ threadId: 't2' });
  await second;
  assert.equal((state.events as unknown[]).length, 0, 'B 不得被标记中断');
  assert.equal(runCalls.length, 2);
  gates[0]!.resolve({ threadId: 't1' });
  await first;
});

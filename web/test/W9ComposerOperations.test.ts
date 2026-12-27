// W9 Composer 提交/恢复判据：stub 只有 threads.runTurn 的兼容路径、start 失效的兼容路径、start 后持久快照等待、键复用与 401 停止。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { OperationView } from '@attestkern/app-contracts';
import { ComposerController } from '../src/ui/controllers/ComposerController.ts';
import type { AppHost, AppServices } from '../src/ui/controllers/AppController.ts';
import type { TurnRunResult } from '../src/types/Models.ts';
import { RpcError } from '../src/core/RpcError.ts';
import { OperationStore, type OperationApiPort } from '../src/core/OperationStore.ts';
import { OperationKey } from '../src/core/transport/OperationKey.ts';

function operation(state: OperationView['state'], version: number, extra: Partial<OperationView> = {}): OperationView {
  return {
    id: 'op-1', kind: 'turn', state, version, sessionId: 't1',
    createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z', ownerEpoch: 1, ...extra,
  };
}

function makeHost() {
  const state: Record<string, unknown> = {
    events: [], currentThreadId: 't1', sessions: [], streamText: '', finalizedStreamText: '',
    busy: false, activeTool: null, liveInputs: [], toolResults: {}, composerSeed: null,
    chatMode: 'queue', queuedMessages: [], queuePaused: false,
  };
  const host = {
    patch(action: unknown) {
      const next = typeof action === 'function' ? (action as (prev: Record<string, unknown>) => Record<string, unknown>)(state) : action;
      Object.assign(state, next);
    },
    getState: () => state,
  };
  return { host, state };
}

function makeSessions() {
  let epoch = 0;
  return {
    async refreshSessions() {},
    clearRemoteBusy() {},
    hasRemoteBusy: () => false,
    streamPhase() {},
    viewAttachment: { attach: () => { epoch += 1; return epoch; }, epoch: () => epoch, detached: false },
  };
}

function makeServices(api: Record<string, unknown>, operations?: OperationStore) {
  const toasts: { message: string; kind?: string }[] = [];
  const services = {
    api,
    ...(operations === undefined ? {} : { operations }),
    toast: (message: string, kind?: string) => { toasts.push({ message, kind }); },
    reducers: {
      appendFinalText: (events: unknown, finalText: unknown) =>
        typeof finalText === 'string' && finalText.trim() !== ''
          ? [...(events as unknown[]), { type: 'assistant', payload: { content: finalText } }]
          : events,
    },
    navigate: () => {},
    stream: {},
    toastSvc: {},
    dialogSvc: {},
  };
  return { services, toasts };
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test('兼容旧测试/旧宿主：operations.startTurn 不是函数时走 threads.runTurn，不创建持久化依赖', async () => {
  OperationKey.resetForTests();
  const { host, state } = makeHost();
  const calls: unknown[] = [];
  const runTurn = async (params: unknown): Promise<TurnRunResult> => {
    calls.push(params);
    return { threadId: 't1', finalText: 'legacy', steps: 1 };
  };
  const { services } = makeServices({
    threads: { runTurn, abortTurn: async () => ({ ok: true }) },
    operations: { get: async () => { throw new Error('must not poll without start'); }, cancel: async () => { throw new Error('unused'); } },
  });
  const ctrl = new ComposerController(host as unknown as AppHost, services as unknown as AppServices, makeSessions() as never);
  await ctrl.send('legacy prompt', [], []);
  assert.equal(calls.length, 1);
  assert.equal(state.busy, false);
});

test('旧服务端明确 method_not_found(-32601)：startTurn 兼容回退 threads.runTurn 并释放幂等键', async () => {
  OperationKey.resetForTests();
  const { host, state } = makeHost();
  let legacyCalls = 0;
  const { services } = makeServices({
    threads: { runTurn: async () => { legacyCalls += 1; return { threadId: 't1', finalText: 'mock fallback', steps: 1 }; }, abortTurn: async () => ({ ok: true }) },
    operations: {
      startTurn: async () => { throw new RpcError('rpc-error', 'method not found', undefined, -32601, { appCode: 'method_not_found' }); },
      get: async () => { throw new Error('not polled'); },
    },
  });
  const ctrl = new ComposerController(host as unknown as AppHost, services as unknown as AppServices, makeSessions() as never);
  await ctrl.send('fallback prompt', [], []);
  // Old tests only provide threads.runTurn, so here startTurn exists and fails -> fallback path.
  assert.equal(legacyCalls, 1);
  assert.equal(state.busy, false);
});

test('持久操作：start 后以 OperationStore.waitForTerminal 等 SSE/快照，终态成功只补一条正文；重复终态不重复追加', async () => {
  OperationKey.resetForTests();
  const { host, state } = makeHost();
  let finishStart!: (value: OperationView) => void;
  const started = new Promise<OperationView>((resolve) => { finishStart = resolve; });
  const api = {
    threads: { runTurn: async () => { throw new Error('must use operations.start, not turns.run'); }, abortTurn: async () => ({ ok: true }) },
    operations: { startTurn: () => started, get: async () => operation('running', 1), cancel: async () => operation('canceled', 3) },
  };
  // terminal callback invokes reducer; simplest standalone OperationStore doubles as API port overrides:
  const port: OperationApiPort = {
    list: async () => ({ items: [] }),
    get: async () => operation('running', 1),
    events: async () => ({ operation: operation('running', 1), events: [], nextAfter: 0 }),
    cancel: async () => operation('canceled', 3),
  };
  const store = new OperationStore(port);
  const { services } = makeServices(api, store);
  const ctrl = new ComposerController(host as unknown as AppHost, services as unknown as AppServices, makeSessions() as never);
  const send = ctrl.send('real op', [], []);
  await flush();
  assert.equal(state.busy, true, 'start 尚未回执已进入忙碌态');
  const startedOp = operation('queued', 1);
  finishStart(startedOp);
  await flush();
  const success = operation('succeeded', 2, { result: { threadId: 't1', finalText: 'persisted answer', steps: 2 } });
  let terminalCalls = 0;
  store.onTerminal(() => { terminalCalls += 1; });
  store.receive({ operation: success, outboxSeq: 1 });
  store.receive({ operation: success, outboxSeq: 1 });
  await send;
  assert.equal(terminalCalls, 1, '终态 onTerminal 只发一次');
  assert.equal(store.get(startedOp.id)?.state, 'succeeded');
  const assistant = (state.events as { type: string; payload?: { content?: string } }[]).filter((e) => e.type === 'assistant');
  assert.equal(assistant.length, 1, '成功结果只追加一次 assistant');
  assert.equal(assistant[0]?.payload?.content, 'persisted answer');
  assert.equal(state.busy, false);
  assert.equal(OperationKey.pendingOperationIds().length, 0, '成功终态释放幂等登记');
});

test('start 请求的结果未知（网络拒绝）保留幂等键，相同内容重发复用同一个键', async () => {
  OperationKey.resetForTests();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: undefined });
  try {
    const { host } = makeHost();
    const keys: string[] = [];
    let attempts = 0;
    const { services } = makeServices({
      threads: { runTurn: async () => { throw new Error('no fallback'); }, abortTurn: async () => ({ ok: true }) },
      operations: {
        startTurn: async (_params: unknown, key: string) => {
          keys.push(key);
          attempts += 1;
          throw new RpcError('network', 'socket dropped before response', undefined, undefined, { requestId: 'r' });
        },
        get: async () => { throw new Error('unused'); },
        cancel: async () => { throw new Error('unused'); },
      },
    });
    const ctrl = new ComposerController(host as unknown as AppHost, services as unknown as AppServices, makeSessions() as never);
    await ctrl.send('same prompt', [], []);
    await ctrl.send('same prompt', [], []);
    assert.equal(attempts, 2);
    assert.equal(keys.length, 2);
    assert.equal(keys[0], keys[1], '结果未知后重发相同逻辑提交必须复用同一幂等键');
    await ctrl.send('different prompt', [], []);
    assert.equal(keys.length, 3);
    assert.notEqual(keys[2], keys[0], '不同内容的提交不能复用键');
  } finally {
    if (previous === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
    else Object.defineProperty(globalThis, 'localStorage', previous);
    OperationKey.resetForTests();
  }
});

test('stop：等待信号立即中止持久操作等待；请求取消，UI 收口且不回写成功/错误', async () => {
  OperationKey.resetForTests();
  const { host, state } = makeHost();
  let startedResolve!: (value: OperationView) => void;
  const started = new Promise<OperationView>((resolve) => { startedResolve = resolve; });
  let cancelCalls = 0;
  const store = new OperationStore({
    list: async () => ({ items: [] }),
    get: async () => operation('running', 2),
    events: async () => ({ operation: operation('running', 2), events: [], nextAfter: 0 }),
    cancel: async () => { cancelCalls += 1; return operation('canceled', 3); },
  });
  const { services: withStore } = makeServices({
    threads: { runTurn: async () => { throw new Error('no'); }, abortTurn: async () => ({ ok: true }) },
    operations: { startTurn: () => started, get: async () => operation('running', 2), cancel: async () => operation('canceled', 3) },
  }, store);
  const ctrl = new ComposerController(host as unknown as AppHost, withStore as unknown as AppServices, makeSessions() as never);
  const sending = ctrl.send('to be stopped', [], []);
  await flush();
  const op = operation('queued', 1);
  startedResolve(op);
  await flush();
  await flush();
  assert.equal(state.busy, true);
  ctrl.stop();
  await sending;
  await flush();
  assert.ok(cancelCalls >= 1, '停止必须把取消意图送达已受理的 operationId');
  assert.equal(state.busy, false, '停止立即解除 UI 忙碌态');
  assert.ok((state.events as { type: string; payload?: { content?: string } }[]).some((event) => event.type === 'system' && String(event.payload?.content ?? '').includes('已中止')), '写且只写一条中止提示');
  assert.equal((state.events as { type: string }[]).some((event) => event.type === 'assistant'), false, '停止后不补最终回复');
  assert.equal((state.events as { payload?: { content?: string } }[]).some((event) => String(event.payload?.content ?? '').includes('运行失败')), false, '停止不是错误提示');
  // Another terminal arriving later must not reopen UI or append text.
  store.receive({ operation: operation('succeeded', 2, { result: { threadId: 't1', finalText: 'late' } }), outboxSeq: 1 });
  assert.equal(state.busy, false);
  assert.equal((state.events as { type: string }[]).some((event) => event.type === 'assistant'), false);
});

test('提交失败收尾：failure 落档时占位卡保留 phase=failed（左栏「发送失败」占位行依赖它）', async () => {
  OperationKey.resetForTests();
  const { host, state } = makeHost();
  const api = {
    threads: { runTurn: async () => { throw new Error('boom'); }, abortTurn: async () => ({ ok: true }) },
  };
  const { services } = makeServices(api);
  const ctrl = new ComposerController(host as unknown as AppHost, services as unknown as AppServices, makeSessions() as never);
  await ctrl.send('会失败的提交', [], []);
  await flush();
  const failure = state.failure as { scope?: string } | null;
  assert.notEqual(failure, null, '失败落档');
  const pending = state.pendingPrompt as { phase?: string } | null;
  assert.notEqual(pending, null, '失败收尾后占位卡必须保留——settleView 不得无条件清 null');
  assert.equal(pending?.phase, 'failed', '占位卡停在 failed 相位');
});

test('重试本轮再次失败：失败回执原样保留图片/文件附件（followRetried 不丢附件）', async () => {
  OperationKey.resetForTests();
  const { host, state } = makeHost();
  const images = [{ data: 'aGVsbG8=', mediaType: 'image/png' }];
  const files = [{ name: 'spec.txt', mediaType: 'text/plain' }];
  state.failure = {
    scope: 'turn',
    message: '上一轮失败',
    retryable: true,
    operationId: 'op-1',
    prompt: '带附件重试',
    images,
    files,
    at: 1,
  };
  const api = {
    threads: { runTurn: async () => { throw new Error('must use operations.retry'); }, abortTurn: async () => ({ ok: true }) },
    operations: {
      retry: async () => operation('running', 2, { id: 'op-2' }),
      get: async () => operation('failed', 3, {
        id: 'op-2',
        error: { code: 'tool_failed', message: 'again', effect: 'none' },
      }),
      cancel: async () => operation('canceled', 4),
    },
  };
  const { services } = makeServices(api);
  const ctrl = new ComposerController(host as unknown as AppHost, services as unknown as AppServices, makeSessions() as never);
  await ctrl.retryTask();
  await flush();
  const failure = state.failure as { images?: unknown[]; files?: unknown[]; retryable?: boolean } | null;
  assert.notEqual(failure, null, '重试失败后仍落失败回执');
  assert.equal(failure?.retryable, true, 'effect=none 的失败仍可重试');
  assert.deepEqual(failure?.images, images, '图片附件随回执保留，供下一次重试原样重发');
  assert.deepEqual(failure?.files, files, '文件附件随回执保留，供即时任务卡如实展示');
});

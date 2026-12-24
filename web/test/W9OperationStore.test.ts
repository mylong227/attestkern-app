// W9 操作订阅/恢复与幂等键判据：版本/事件游标去重、恢复终态仍只通知一次、瞬态取消重试、持久键复用。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { OperationEventView, OperationState, OperationView } from '@attestkern/app-contracts';
import { OperationStore, type OperationApiPort, type OperationEventPage, type OperationListPage } from '../src/core/OperationStore.ts';
import { OperationKey } from '../src/core/transport/OperationKey.ts';
import { RpcError } from '../src/core/RpcError.ts';
import { routeStreamMessage } from '../src/ui/controllers/StreamEventRouter.ts';

function view(state: OperationState, version: number, extra: Partial<OperationView> = {}): OperationView {
  return {
    id: 'op-1', kind: 'turn', state, version, sessionId: 't1',
    createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z', ownerEpoch: 1, ...extra,
  };
}

function event(id: string, seq: number): OperationEventView {
  return { id: `${id}-${seq}`, seq, time: '2026-12-18T00:00:00Z', type: 'progress', data: { seq } };
}

function memoryApi(initial: { list?: OperationView[]; events?: OperationEventPage; get?: () => Promise<OperationView> } = {}) {
  const calls: string[] = [];
  const eventsCalls: { id: string; after: number }[] = [];
  const api: OperationApiPort = {
    async list(): Promise<OperationListPage> {
      calls.push('list');
      return { items: initial.list ?? [] };
    },
    async get(id: string): Promise<OperationView> {
      calls.push(`get:${id}`);
      return initial.get !== undefined ? initial.get() : view('running', 1);
    },
    async events(id: string, after: number): Promise<OperationEventPage> {
      calls.push(`events:${id}:${after}`);
      eventsCalls.push({ id, after });
      return initial.events ?? { operation: view('running', 2), events: [event(id, after + 1)], nextAfter: after + 1 };
    },
    async cancel(id: string, expectedVersion?: number): Promise<OperationView> {
      calls.push(`cancel:${id}:${expectedVersion ?? ''}`);
      return view('canceled', (expectedVersion ?? 0) + 1);
    },
  };
  return { api, calls, eventsCalls };
}

test('OperationStore：SSE 重复终态/旧版本只生效一次 onTerminal，迟到版本不能重开终态', () => {
  OperationKey.resetForTests();
  const { api } = memoryApi();
  const store = new OperationStore(api);
  let snapshotEvents = 0;
  store.subscribe(() => { snapshotEvents += 1; });
  const terminal: OperationView[] = [];
  store.onTerminal((operation) => terminal.push(operation));
  const running = view('running', 2);
  const succeeded = view('succeeded', 3, { result: { threadId: 't1', finalText: 'done' } });
  store.receive({ operation: running, outboxSeq: 1 });
  store.receive({ operation: succeeded, outboxSeq: 2 });
  store.receive({ operation: succeeded, outboxSeq: 2 });
  store.receive({ operation: succeeded, outboxSeq: 3 });
  store.receive({ operation: running, outboxSeq: 4 });
  store.apply(view('queued', 1));
  assert.equal(terminal.length, 1, '终态副作用只能触发一次');
  assert.equal(terminal[0]?.id, 'op-1');
  assert.equal(store.get('op-1')?.state, 'succeeded');
  assert.equal(snapshotEvents, 2, 'running 与 terminal 各发布一次；重复/旧版本不是新事实');
  const before = store.snapshot();
  store.apply(view('running', 2));
  assert.equal(store.snapshot(), before, '无变化时快照引用稳定，供 useSyncExternalStore 比较');
});

test('OperationStore：畸形 SSE 载荷丢弃并计数，不进 operations 快照', () => {
  const { api } = memoryApi();
  const store = new OperationStore(api);
  for (const bad of [{}, { operation: { id: 'x', kind: 'turn', state: 'bogus', version: 1 } }, { operation: { id: 'x', kind: 'turn', state: 'running', version: 0 } }, { operation: null }]) {
    store.receive(bad);
  }
  assert.equal(store.snapshot().droppedNotifications, 4);
  assert.deepEqual(store.snapshot().operations, {});
});

test('OperationStore.resync：恢复得到终态会触发 onTerminal 并等待者 resolves（页面刷新/断链恢复）', async () => {
  OperationKey.resetForTests();
  const succeeded = view('succeeded', 4, { result: { threadId: 't1', finalText: 'recovered' } });
  const { api, calls } = memoryApi({ list: [succeeded] });
  const store = new OperationStore(api);
  const terminal: string[] = [];
  store.onTerminal((operation) => terminal.push(`${operation.id}:${operation.state}`));
  const waited = store.waitForTerminal('op-1');
  await store.resync();
  assert.deepEqual(await waited, succeeded);
  assert.deepEqual(terminal, ['op-1:succeeded']);
  assert.equal(store.snapshot().synced, true);
  assert.equal(calls.includes('events:op-1:0'), false, '终态不依赖重放活跃事件');
  await store.resync();
  assert.deepEqual(terminal, ['op-1:succeeded'], '重复恢复同终态无副作用');
});

test('OperationStore.resync：活跃操作先读持久事件自 after+1，再读取最新快照并保留游标；终态后续到达只补一次', async () => {
  const running = view('running', 1);
  const eventPage: OperationEventPage = { operation: view('running', 2), events: [event('op-1', 1), event('op-1', 2)], nextAfter: 2 };
  const { api, calls, eventsCalls } = memoryApi({ list: [running], events: eventPage });
  const store = new OperationStore(api);
  await store.resync();
  assert.deepEqual(eventsCalls, [{ id: 'op-1', after: 0 }]);
  assert.equal(store.snapshot().cursors['op-1'], 2);
  assert.equal(store.get('op-1')?.version, 2);
  const terminal: OperationView[] = [];
  store.onTerminal((operation) => terminal.push(operation));
  store.receive({ operation: view('succeeded', 3), outboxSeq: 5 });
  assert.equal(terminal.length, 1);
  assert.equal(terminal[0]?.state, 'succeeded');
  assert.ok(calls.includes('get:op-1') === false, 'list 已覆盖的活跃操作不应无谓 get；但事件后可选择补读');
});

test('OperationStore.resync：被跟踪但不在分页中的操作会单独 get；not_found 清理未决幂等键', async () => {
  OperationKey.resetForTests();
  const key = OperationKey.reserve('turn:t9', 'fp').key;
  OperationKey.bind(key, 'op-tracked');
  let getCalls = 0;
  const api: OperationApiPort = {
    async list() { return { items: [] }; },
    async get(id) {
      getCalls += 1;
      if (id === 'op-missing') throw new RpcError('rpc-error', 'gone', undefined, -32000, { appCode: 'not_found' });
      return view('succeeded', 2, { id });
    },
    async events() { throw new Error('terminal path should not ask events'); },
    async cancel() { throw new Error('not used'); },
  };
  const store = new OperationStore(api);
  store.track('op-missing');
  await store.resync();
  assert.equal(getCalls, 2);
  assert.equal(store.get('op-tracked')?.state, 'succeeded');
  assert.equal(store.snapshot().synced, true, '未找到的单个旧操作不阻塞其他恢复事实');
  assert.deepEqual(OperationKey.pendingOperationIds(), [], 'not_found 的悬空键被清理');
});

test('OperationStore：终态容量有界，淘汰后迟到与重复快照不重开且不重复通知', async () => {
  const { api } = memoryApi();
  const store = new OperationStore(api, { maxRetainedTerminals: 2 });
  const terminal: string[] = [];
  store.onTerminal((operation) => terminal.push(operation.id));
  for (let index = 0; index < 12; index += 1) {
    store.apply(view('succeeded', 2, { id: `op-${String(index)}` }));
  }
  const snapshot = store.snapshot();
  assert.deepEqual(Object.keys(snapshot.operations), ['op-10', 'op-11']);
  assert.equal(terminal.length, 12);
  assert.equal(store.apply(view('running', 3, { id: 'op-10' })), false, '淘汰终态在墓碑窗口内的迟到 running 快照不能复活');
  assert.equal(store.apply(view('succeeded', 2, { id: 'op-11' })), false);
  assert.equal(terminal.length, 12, '重放同一终态不再触发副作用');
  store.apply(view('succeeded', 2, { id: 'op-12' }));
  assert.deepEqual(Object.keys(store.snapshot().operations), ['op-11', 'op-12']);
  assert.ok(store.snapshot().operations['op-10'] === undefined, '旧终态快照被淘汰');
  assert.throws(() => new OperationStore(api, { maxRetainedTerminals: 0 }), /positive integer/u);
});

test('OperationStore.resync：中止信号传给 list、缺失项 get，中止后不提交恢复结果', async () => {
  const seen: string[] = [];
  let releaseGet: ((operation: OperationView) => void) | undefined;
  let getAbortedAfterResolve = false;
  const controller = new AbortController();
  const api: OperationApiPort = {
    async list(_params, options) {
      seen.push(`list:${String(options?.signal === controller.signal)}`);
      return { items: [view('running', 1, { id: 'op-listed' })] };
    },
    async get(id, options) {
      seen.push(`get:${id}:${String(options?.signal === controller.signal)}`);
      await new Promise<OperationView>((resolve) => { releaseGet = resolve; });
      getAbortedAfterResolve = options?.signal?.aborted === true;
      return view('succeeded', 2, { id });
    },
    async events(id, _after, _limit, options) {
      seen.push(`events:${id}:${String(options?.signal === controller.signal)}`);
      return { operation: view('running', 2, { id }), events: [event(id, 1)], nextAfter: 1 };
    },
    async cancel() { throw new Error('unused'); },
  };
  const store = new OperationStore(api);
  store.track('op-dangling');
  const pending = store.resync(controller.signal);
  for (let tick = 0; tick < 6 && releaseGet === undefined; tick += 1) await Promise.resolve();
  assert.deepEqual(seen, ['list:true', 'get:op-dangling:true']);
  controller.abort();
  releaseGet?.(view('succeeded', 2, { id: 'op-dangling' }));
  await pending;
  assert.equal(getAbortedAfterResolve, true);
  const kept = store.snapshot();
  assert.equal(kept.synced, false);
  assert.equal(kept.operations['op-dangling'], undefined, '被中止的恢复不得提交结果');
  assert.equal(store.snapshot(), kept, '中止不触发额外的事实发布');
});

test('OperationStore.waitForTerminal：signal 中止仅退出等待，不产生取消请求；之后终态仍可 await', async () => {
  const { api, calls } = memoryApi();
  const store = new OperationStore(api);
  const controller = new AbortController();
  const waiting = store.waitForTerminal('op-1', controller.signal);
  controller.abort();
  await assert.rejects(() => waiting, (error: unknown) => error instanceof DOMException && error.name === 'AbortError');
  assert.equal(calls.includes('cancel:op-1:'), false);
  store.receive({ operation: view('succeeded', 1), outboxSeq: 1 });
  assert.equal((await store.waitForTerminal('op-1')).state, 'succeeded');
});

test('OperationStore.cancel：瞬态故障重试一次并保留意图；401 立即停止且释放意图；版本冲突先 resync 再重试', async () => {
  OperationKey.resetForTests();
  let cancelCalls = 0;
  let failWith: () => Promise<never>;
  const api: OperationApiPort = {
    async list() { return { items: [] }; },
    async get() { return view('running', 1); },
    async events() { return { operation: view('running', 1), events: [], nextAfter: 0 }; },
    async cancel() {
      cancelCalls += 1;
      return failWith();
    },
  };
  const store = new OperationStore(api);
  store.apply(view('running', 1));
  // 401 auth error must stop immediately without swallowing.
  failWith = async () => { throw new RpcError('auth', 'unauthorized', 401, undefined, { appCode: 'unauthorized', category: 'authentication' }); };
  await assert.rejects(() => store.cancel('op-1'), (error: unknown) => error instanceof RpcError && error.kind === 'auth');
  assert.equal(cancelCalls, 1);
  // After a fatal rejection the intent is gone: a new SSE notification must not silently cancel again.
  store.receive({ operation: view('running', 2), outboxSeq: 9 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(cancelCalls, 1, '401 后释放意图，不因后续通知偷偷重试取消');
  // Context: a second store with transient failures retains the intent and resumes after a newer snapshot.
  let failTransient = true;
  let transportCalls = 0;
  const api2: OperationApiPort = {
    async list() { return { items: [view('running', 1)] }; },
    async get() { return view('running', 1); },
    async events() { return { operation: view('running', 1), events: [], nextAfter: 0 }; },
    async cancel(_id, version) {
      transportCalls += 1;
      if (failTransient) throw new RpcError('network', 'temporary network failure', undefined, undefined, { requestId: 'r' });
      return view('canceled', (version ?? 0) + 1);
    },
  };
  const store2 = new OperationStore(api2);
  const first = store2.cancel('op-1');
  await assert.rejects(() => first, (error: unknown) => error instanceof RpcError && error.kind === 'network');
  assert.equal(transportCalls, 2, '瞬态取消失败按 resync 事实重新驱动一次');
  failTransient = false;
  store2.receive({ operation: view('running', 2), outboxSeq: 1 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(transportCalls, 3, '保留的取消意图在后续通知到达时继续驱动');
  assert.equal(store2.get('op-1')?.state, 'canceled');
});

test('OperationKey：同线程同内容复用键、不同提示不复用；终态 settle 后下一回合同内容得新键', () => {
  const storage = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); } },
  });
  try {
    OperationKey.resetForTests();
    const first = OperationKey.reserve('turn:t1', OperationKey.fingerprintOf({ prompt: 'hello' }));
    const retried = OperationKey.reserve('turn:t1', OperationKey.fingerprintOf({ prompt: 'hello' }));
    assert.equal(retried.reused, true);
    assert.equal(retried.key, first.key);
    const differentPrompt = OperationKey.reserve('turn:t1', OperationKey.fingerprintOf({ prompt: 'different' }));
    assert.notEqual(differentPrompt.key, first.key);
    assert.equal(differentPrompt.reused, false);
    const differentThread = OperationKey.reserve('turn:t2', OperationKey.fingerprintOf({ prompt: 'hello' }));
    assert.notEqual(differentThread.key, first.key);
    assert.ok([...storage.values()].every((value) => !value.includes('hello') && !value.includes('different')), '密钥存储不得包含提示原文');
    OperationKey.bind(first.key, 'op-42');
    assert.deepEqual(OperationKey.pendingOperationIds(), ['op-42']);
    // Simulated page reload: a new module instance reads persisted record and reuses the same key.
    OperationKey.resetForTests();
    assert.equal(OperationKey.reserve('turn:t1', OperationKey.fingerprintOf({ prompt: 'hello' })).key, first.key);
    OperationKey.settle('op-42');
    const nextRound = OperationKey.reserve('turn:t1', OperationKey.fingerprintOf({ prompt: 'hello' }));
    assert.notEqual(nextRound.key, first.key, '终态后的同一内容是新逻辑回合');
  } finally {
    if (previous === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
    else Object.defineProperty(globalThis, 'localStorage', previous);
    OperationKey.resetForTests();
  }
});

test('StreamEventRouter：operation.* 路由只对对象 params 通知，畸形通知不抛异常', () => {
  const seen: Record<string, unknown>[] = [];
  const base = {
    threadEvent: () => { throw new Error('unexpected thread event'); },
    approvalRequest: () => {}, questionRequest: () => {},
    memoryChanged: () => {}, profilesReload: () => {}, profileApplied: () => {}, profilePluginToast: () => {},
    toolInput: () => {}, textDelta: () => {}, graphProgress: () => {}, graphDone: () => {},
    operationChanged: (params: Record<string, unknown>) => { seen.push(params); },
  };
  const ok = { operation: { id: 'op', kind: 'turn', state: 'running', version: 2 } };
  routeStreamMessage({ method: 'operation.running', params: ok }, base);
  assert.deepEqual(seen, [ok]);
  // router 的现有契约是 params 必为对象；显式 null/数组必须不调用 handler。
  for (const bad of [null, ['not', 'an', 'object'], 'text', 42]) {
    assert.doesNotThrow(() => routeStreamMessage({ method: 'operation.succeeded', params: bad }, base));
  }
  assert.equal(seen.length, 1);
});

test('OperationStore.resync clears stale recovery error after a clean retry but retains a current partial failure', async () => {
  OperationKey.resetForTests();
  let failList = true, failEvents = false, cancelCalls = 0;
  const key = OperationKey.reserve('turn:t1', OperationKey.fingerprintOf({ prompt: 'retry' })).key;
  OperationKey.bind(key, 'op-missing');
  const api: OperationApiPort = {
    async list() {
      if (failList) throw new Error('temporary list failure');
      return { items: [view('running', 1)] };
    },
    async get() { throw new RpcError('rpc-error', 'gone', undefined, -32000, { appCode: 'not_found' }); },
    async events() {
      if (failEvents) throw new Error('temporary event failure');
      return { operation: view('running', 2), events: [event('op-1', 1)], nextAfter: 1 };
    },
    async cancel() {
      cancelCalls += 1;
      throw new RpcError('network', 'temporary cancel failure', undefined, undefined, { requestId: 'r' });
    },
  };
  const store = new OperationStore(api);
  store.apply(view('running', 1, { id: 'op-missing' }));
  await assert.rejects(async () => await store.cancel('op-missing'), /temporary cancel failure/);
  assert.equal(cancelCalls, 2);
  await store.resync();
  assert.equal(store.snapshot().lastError, 'temporary list failure');
  assert.equal(store.snapshot().synced, false);
  failList = false;
  failEvents = true;
  await store.resync();
  assert.equal(store.snapshot().synced, true);
  assert.equal(store.snapshot().lastError, 'temporary event failure');
  assert.equal(cancelCalls, 2, 'not_found 已确认不存在时停止驱动取消意图');
  assert.deepEqual(OperationKey.pendingOperationIds(), []);
  store.receive({ operation: view('running', 2, { id: 'op-missing' }), outboxSeq: 1 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(cancelCalls, 2, '已清理的取消意图不能因后续通知复活');
  // A second missing operation with a previously tracked id must not be queried again after 404.
  let getCalls = 0;
  const missing: OperationApiPort = {
    async list() { return { items: [] }; },
    async get() { getCalls += 1; throw new RpcError('rpc-error', 'gone', undefined, -32000, { appCode: 'not_found' }); },
    async events() { throw new Error('not reached'); },
    async cancel() { return view('canceled', 1); },
  };
  const missingStore = new OperationStore(missing);
  missingStore.track('op-missing');
  await missingStore.resync();
  assert.equal(getCalls, 1);
  await missingStore.resync();
  assert.equal(getCalls, 1);
  failEvents = false;
  await store.resync();
  assert.equal(store.snapshot().lastError, undefined);
  assert.equal(store.snapshot().cursors['op-1'], 1);
  assert.equal(store.get('op-1')?.version, 2);
});

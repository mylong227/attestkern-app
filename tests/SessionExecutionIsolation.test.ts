import assert from 'node:assert/strict';
import { test } from 'vitest';
import { AgentRuntimeHost, type AgentRuntimeDeps } from '../src/apps/server/core/AgentRuntimeHost.ts';
import { AppServer } from '../src/apps/server/core/AppServer.ts';
import { LifecycleController } from '../src/apps/server/runtime/LifecycleController.ts';
import { ServerServices } from '../src/apps/server/core/ServerServices.ts';
import { TurnOrchestration } from '../src/apps/server/core/TurnOrchestration.ts';
import { SessionRewindService } from '../src/apps/server/services/session/SessionRewindService.ts';
import type { Agent } from '../src/host/kernel/core.ts';
import type { SessionEvent } from '../src/host/kernel/contracts.ts';
import { createAttestKernel } from '../src/apps/embed/CreateAttestKernel.ts';
import { resolve } from 'node:path';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function agentOf(id: string, reserved = false) {
  let live = true;
  const cancelled: string[] = [];
  const messages: string[] = [];
  const value = {
    runningSessionIds: () => live && !reserved ? [id] : [],
    reservedSessionIds: () => live && reserved ? [id] : [],
    cancelCurrentRun: (reason: string) => { cancelled.push(reason); live = false; },
    steering: { enqueue: (_id: string, message: { text: string }) => { messages.push(message.text); return true; } },
  };
  return { agent: value as unknown as Agent, cancelled, messages, finish: () => { live = false; } };
}

function servicesOf(runtime: AgentRuntimeHost): ServerServices {
  return Object.assign(Object.create(ServerServices.prototype), {
    runtime, activeTurns: new Set<string>(),
  }) as ServerServices;
}

test('退役实例超过四个时仍保留全部在跑任务，空闲后才清理', () => {
  const runtime = new AgentRuntimeHost({} as AgentRuntimeDeps);
  const agents = Array.from({ length: 6 }, (_, index) => agentOf('s' + index));
  for (const item of agents) {
    Reflect.set(runtime, 'agentCache', item.agent);
    runtime.invalidateAgent();
  }
  assert.equal(runtime.runningSessionIds().length, 6);
  agents[0]!.finish();
  assert.equal(runtime.runningSessionIds().length, 5);
  runtime.cancelAll('shutdown');
  assert.ok(agents.slice(1).every((item) => item.cancelled.includes('shutdown')));
});

test('fork 等入口预留或运行的会话同样参与运行态和互斥检查', () => {
  const runtime = new AgentRuntimeHost({} as AgentRuntimeDeps);
  Reflect.set(runtime, 'agentCache', agentOf('forked', true).agent);
  runtime.invalidateAgent();
  const services = servicesOf(runtime);
  assert.equal(services.isSessionRunning('forked'), true);
  assert.equal(services.tryAcquireSession('forked'), false);
});

test('切换配置后，补充指令交给真正持有旧会话的实例', async () => {
  const runtime = new AgentRuntimeHost({} as AgentRuntimeDeps);
  const old = agentOf('old');
  const current = agentOf('current');
  Reflect.set(runtime, 'agentCache', old.agent);
  runtime.invalidateAgent();
  Reflect.set(runtime, 'agentCache', current.agent);
  const outcome = await new TurnOrchestration(servicesOf(runtime)).steerTurn({ threadId: 'old', text: '追加要求' });
  assert.deepEqual(outcome, { ok: true, threadId: 'old', queued: true });
  assert.deepEqual(old.messages, ['追加要求']);
  assert.deepEqual(current.messages, []);
});

test('退出时取消所有实例并中止图任务，再执行插件收尾', async () => {
  const runtime = new AgentRuntimeHost({} as AgentRuntimeDeps);
  const old = agentOf('old');
  const current = agentOf('current');
  Reflect.set(runtime, 'agentCache', old.agent);
  runtime.invalidateAgent();
  Reflect.set(runtime, 'agentCache', current.agent);
  let graphsStopped = false;
  let pluginsClosed = false;
  let ownershipReleased = false;
  const lifecycle = new LifecycleController();
  lifecycle.markStarting();
  lifecycle.markReady();
  let storageClosed = false;
  const app = {
    lifecycle,
    runtimeLog: undefined,
    services: {
      runtime,
      activeTurns: new Set<string>(),
      closeOperations: async () => {},
      closeDeliveries: async () => {},
      closeImpact: async () => {},
      closeStorage: () => { assert.equal(runtime.runningSessionIds().length, 0); storageClosed = true; },
      closeSessionLeases: () => undefined,
      graphRuns: { abortMatching: (id: string) => { assert.equal(id, ''); graphsStopped = true; } },
      plugins: { shutdown: async () => {
        assert.equal(runtime.runningSessionIds().length, 0);
        pluginsClosed = true;
      } },
    },
    ownership: { release: () => { ownershipReleased = true; } },
    performShutdown: (AppServer.prototype as unknown as {
      performShutdown: (this: AppServer) => Promise<void>;
    }).performShutdown,
    waitForActiveTurns: (AppServer.prototype as unknown as {
      waitForActiveTurns: (this: AppServer, signal: AbortSignal) => Promise<void>;
    }).waitForActiveTurns,
  } as unknown as AppServer;
  await AppServer.prototype.shutdown.call(app);
  assert.deepEqual(old.cancelled, ['shutdown']);
  assert.deepEqual(current.cancelled, ['shutdown']);
  assert.equal(graphsStopped && pluginsClosed && ownershipReleased && storageClosed, true);
  assert.equal(app.lifecycle.current, 'stopped', JSON.stringify(
    (AppServer.prototype as unknown as { lastDrainReport(this: AppServer): unknown }).lastDrainReport.call(app),
  ));
  // Late plugins cannot re-open the shut-down host.
  lifecycle.finishStopped();
  assert.equal(lifecycle.current, 'stopped');
});

test('回退等待历史期间持有会话锁，成功和异常均释放', async () => {
  const runtime = new AgentRuntimeHost({} as AgentRuntimeDeps);
  const services = servicesOf(runtime);
  const history = deferred<readonly SessionEvent[]>();
  let saved = false;
  const rewind = new SessionRewindService({
    tryAcquire: (id) => services.tryAcquireSession(id),
    release: (id) => { services.activeTurns.delete(id); },
    events: () => history.promise,
    save: async () => { saved = true; },
  });
  const pending = rewind.rewind('s', 'keep');
  assert.equal(services.tryAcquireSession('s'), false, '等待期间不得启动新回合');
  history.resolve([{ id: 'keep' }, { id: 'drop' }] as SessionEvent[]);
  assert.deepEqual(await pending, { ok: true, kept: 1, dropped: 1 });
  assert.equal(saved, true);
  assert.equal(services.activeTurns.has('s'), false);
  const failing = new SessionRewindService({
    tryAcquire: (id) => services.tryAcquireSession(id),
    release: (id) => { services.activeTurns.delete(id); },
    events: async () => { throw new Error('read failed'); },
    save: async () => {},
  });
  await assert.rejects(failing.rewind('s', 'keep'), /read failed/);
  assert.equal(services.activeTurns.has('s'), false);
});

test('真实宿主接受客户端新 id 并续跑同一历史，旧创建入口仍创建新会话', async () => {
  const token = 'session-isolation-test-token';
  const harness = await createAttestKernel({
    workspace: resolve(import.meta.dirname, '..'),
    pluginsDir: resolve(import.meta.dirname, '../.test-empty-plugins'),
    transport: { http: { port: 0, token } },
  });
  const rpc = async (method: string, params: Record<string, unknown>) => {
    const response = await fetch(new URL('/rpc', harness.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const body = await response.json() as { error?: unknown; result: { threadId: string; items?: unknown[] } };
    assert.equal(body.error, undefined);
    return body.result;
  };
  try {
    const id = 'sess_client_identity_contract';
    assert.equal((await rpc('turns.run', { threadId: id, prompt: 'hello' })).threadId, id);
    const first = await rpc('threads.get', { threadId: id });
    assert.ok((first.items?.length ?? 0) > 0);
    assert.equal((await rpc('turns.run', { threadId: id, prompt: 'continue' })).threadId, id);
    const second = await rpc('threads.get', { threadId: id });
    assert.ok((second.items?.length ?? 0) > (first.items?.length ?? 0));
    assert.notEqual((await rpc('threads.create', { prompt: 'new task', threadId: id })).threadId, id);
  } finally {
    await harness.close();
  }
});

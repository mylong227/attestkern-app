import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { STATUS } from '@attestkern/app-contracts';
import { GraphRunRegistry } from '../src/apps/server/core/GraphRunRegistry.ts';
import { graphsModuleFor } from '../src/apps/server/modules/GraphsModule.ts';
import type { ServerModuleContext, RpcHandler } from '../src/apps/server/core/ServerModule.ts';
import { WorkflowRunner, type WorkflowDef } from '../src/host/kernel/autonomy.ts';
import type { GraphNodeUpdate } from '../src/apps/server/core/GraphRunRegistry.ts';
import { NOTIFY } from '@attestkern/app-contracts';

function definitionOf(ids: readonly string[]): WorkflowDef {
  return { name: 'prototype-step-fixture', steps: ids.map((id) => ({ id, prompt: `run ${id}` })) } as WorkflowDef;
}

test('graph run retains prototype-named steps as own pending node records', () => {
  const ids = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'normal'];
  const registry = new GraphRunRegistry();
  const handle = registry.begin(definitionOf(ids), 'definition-a', 'thread-a', 'run-prototype-nodes');
  assert.equal(handle.runId, 'run-prototype-nodes');
  assert.equal(Object.getPrototypeOf(handle.state.nodes), Object.prototype);
  assert.deepEqual(Object.keys(handle.state.nodes), ids);
  for (const id of ids) {
    assert.equal(Object.hasOwn(handle.state.nodes, id), true, id);
    const descriptor = Object.getOwnPropertyDescriptor(handle.state.nodes, id);
    assert.equal(descriptor?.enumerable, true, id);
    assert.equal(descriptor?.writable, true, id);
    assert.deepEqual(handle.state.nodes[id], { id, status: STATUS.pending }, id);
  }
  assert.deepEqual(handle.state.nodes['__proto__'], { id: '__proto__', status: STATUS.pending });
  const status = registry.describe(handle.runId);
  assert.deepEqual(status.nodes.map((node) => [node.id, node.status]), ids.map((id) => [id, STATUS.pending]));
  assert.equal(registry.get(handle.runId), handle.state);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'status'), false);
  const encoded = JSON.parse(JSON.stringify(status.nodes)) as { id: string; status: string }[];
  assert.equal(encoded.length, ids.length);
  assert.equal(encoded.some((node) => node.id === '__proto__' && node.status === STATUS.pending), true);
  registry.release(handle.runId);
  assert.equal(registry.abortMatching('thread-a'), 0, 'released cancel handle is no longer active');
  assert.equal(registry.describe(handle.runId).nodes.length, ids.length);
});

test('graph node updates change only registered own entries and tolerate inherited or unknown ids', () => {
  const ids = ['__proto__', 'constructor', 'toString', 'normal'];
  const registry = new GraphRunRegistry();
  const handle = registry.begin(definitionOf(ids), undefined, 'thread-a', 'run-prototype-updates');
  const before = structuredClone(handle.state.nodes);
  const missing: GraphNodeUpdate[] = [
    { id: 'prototype', status: STATUS.done, steps: 4, durationMs: 99 },
    { id: 'missing', status: STATUS.failed, error: 'not registered' },
  ];
  for (const update of missing) {
    registry.updateNode(handle.runId, update);
    registry.updateNode('missing-run', update);
  }
  assert.deepEqual(handle.state.nodes, before, 'unknown or inherited property names must not create node records');
  assert.equal(Object.hasOwn(handle.state.nodes, 'prototype'), false);
  assert.equal(Object.hasOwn(Object.prototype, 'steps'), false);
  assert.equal(registry.describe(handle.runId).nodes.length, ids.length);
  for (const [index, id] of ids.entries()) {
    const update = { id, status: index === ids.length - 1 ? STATUS.failed : STATUS.done, steps: index + 1, durationMs: 10 + index, ...(index === ids.length - 1 ? { error: 'step error' } : {}) } as GraphNodeUpdate;
    registry.updateNode(handle.runId, update);
    const own = registry.describe(handle.runId).nodes.find((node) => node.id === id);
    assert.equal(own?.status, update.status, id);
    assert.equal(own?.steps, index + 1, id);
    assert.equal(own?.durationMs, 10 + index, id);
    assert.equal(own?.error, update.error, id);
  }
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'steps'), false);
  registry.release(handle.runId);
});

test('live graph callbacks resolve registered own nodes and preserve cancellation and resume guards', async () => {
  const registry = new GraphRunRegistry();
  const notifications: { event: string; params: Record<string, unknown> }[] = [];
  const handlers = new Map<string, RpcHandler>();
  const definition = definitionOf(['__proto__', 'constructor', 'normal']);
  const module = graphsModuleFor({
    runtime: {
      graphStore: () => ({ get: () => definition } as never),
      graphPorts: () => Promise.resolve({} as never),
    },
    graphRuns: registry,
  });
  const registration: ServerModuleContext = {
    rpc: (method, handler) => { handlers.set(method, handler); },
    notify: (event, params) => { notifications.push({ event, params }); },
    messageOf: (error) => error instanceof Error ? error.message : String(error),
  };
  module.register(registration);
  assert.equal(handlers.size, 7, 'module registers its graph RPCs through the supported context');
  let resolveRun!: (result: { readonly ok: boolean; readonly blackboard: Readonly<Record<string, string>> }) => void;
  const pending = new Promise<{ readonly ok: boolean; readonly blackboard: Readonly<Record<string, string>> }>((resolve) => { resolveRun = resolve; });
  let progress: ((update: GraphNodeUpdate) => void) | undefined;
  const runSpy = vi.spyOn(WorkflowRunner.prototype, 'run').mockImplementation(function (this: WorkflowRunner) {
    const options = Reflect.get(this, 'options') as { readonly onNodeUpdate?: (update: GraphNodeUpdate) => void };
    progress = options.onNodeUpdate;
    return pending as never;
  });
  let released = false;
  const finish = (): void => { if (!released) { released = true; resolveRun({ ok: true, blackboard: { output: 'visible' } }); } };
  try {
    const handler = handlers.get('graph.run');
    assert.ok(handler !== undefined);
    const started = await handler({ def: definition }, {} as never) as { runId: string; nodeCount: number };
    assert.equal(started.nodeCount, 3);
    assert.ok(progress !== undefined, 'registered run callbacks must be wired to the workflow runner');
    const emit = progress!;
    emit({ id: 'prototype', status: STATUS.done, steps: 9, durationMs: 90 });
    emit({ id: 'toString', status: STATUS.done, steps: 8, durationMs: 80 });
    assert.deepEqual(registry.describe(started.runId).nodes, [
      { id: '__proto__', status: STATUS.pending },
      { id: 'constructor', status: STATUS.pending },
      { id: 'normal', status: STATUS.pending },
    ], 'progress ignores inherited names while retaining the actual plan');
    emit({ id: '__proto__', status: STATUS.done, steps: 2, durationMs: 12 });
    emit({ id: 'constructor', status: STATUS.failed, error: 'visible step error', steps: 1, durationMs: 5 });
    assert.deepEqual(registry.describe(started.runId).nodes, [
      { id: '__proto__', status: STATUS.done, steps: 2, durationMs: 12, error: undefined },
      { id: 'constructor', status: STATUS.failed, error: 'visible step error', steps: 1, durationMs: 5 },
      { id: 'normal', status: STATUS.pending },
    ]);
    assert.equal(Object.hasOwn(Object.prototype, 'steps'), false);
    assert.equal(notifications.some((item) => item.event === NOTIFY.graph.progress && item.params['runId'] === started.runId), true);
    finish();
    await vi.waitFor(() => {
      const status = registry.describe(started.runId);
      assert.equal(status.done, true);
      assert.equal(status.ok, true);
      assert.deepEqual(status.blackboard, { output: 'visible' });
    });
    assert.equal(notifications.some((item) => item.event === NOTIFY.graph.done && item.params['runId'] === started.runId), true);
  } finally {
    finish();
    runSpy.mockRestore();
    await pending.catch(() => undefined);
  }
  const aborted = registry.begin(definitionOf(['normal']), undefined, 'thread-a', 'run-live-abort');
  registry.updateNode(aborted.runId, { id: 'normal', status: STATUS.done, steps: 2 });
  assert.equal(registry.describe(aborted.runId).nodes[0]?.steps, 2);
  assert.equal(registry.abortMatching('thread-a'), 1);
  assert.equal(aborted.signal.aborted, true);
  registry.release(aborted.runId);
  const first = registry.begin(definitionOf(['__proto__']), undefined, undefined, 'run-live-resume');
  assert.throws(() => registry.begin(definitionOf(['__proto__']), undefined, undefined, first.runId), /该运行正在续跑中/u);
  registry.release(first.runId);
  const resumed = registry.begin(definitionOf(['__proto__']), undefined, undefined, first.runId);
  assert.equal(resumed.runId, first.runId);
  assert.deepEqual(registry.describe(resumed.runId).nodes, [{ id: '__proto__', status: STATUS.pending }]);
  registry.release(resumed.runId);
});

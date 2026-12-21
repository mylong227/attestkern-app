import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { MODULE_DEPENDENCIES, unresolvedModuleDependencies } from '../src/apps/server/core/ModuleDependencies.ts';
import { buildCoreModules } from '../src/apps/server/core/ComposeServer.ts';
import { ModuleViews } from '../src/apps/server/core/ModuleViews.ts';
import { defineModule, registerModules } from '../src/apps/server/core/ServerModule.ts';
import { threadsModuleFor } from '../src/apps/server/modules/ThreadsModule.ts';
import { configModuleFor } from '../src/apps/server/modules/ConfigModule.ts';
import { sessionsModuleFor } from '../src/apps/server/modules/SessionsModule.ts';
import { operationsModuleFor } from '../src/apps/server/modules/OperationsModule.ts';
import type { ThreadsModuleDependencies } from '../src/apps/server/core/ModuleDependencies.ts';
import type { AppServerOptions } from '../src/apps/server/core/AppServerState.ts';
import type { RegistrationOnlyModule, RpcHandler } from '../src/apps/server/core/ServerModule.ts';
import type { AppRequestContext } from '../src/apps/server/runtime/RequestContext.ts';
import type { ServerServices } from '../src/apps/server/core/ServerServices.ts';

const request = (_params: Record<string, unknown> = {}): AppRequestContext =>
  ({ requestId: 'req-w7', traceId: 'trace-w7' }) as unknown as AppRequestContext;

function handlerOf(module: RegistrationOnlyModule, method: string): RpcHandler {
  let found: RpcHandler | undefined;
  module.register({
    rpc: (name, handler) => { if (name === method) found = handler; },
    notify: () => undefined,
    messageOf: String,
  });
  assert.ok(found !== undefined, `missing ${method}`);
  return found;
}

function optionsWithTransport(): AppServerOptions {
  const transport = { send: () => undefined, onMessage: () => undefined };
  return { transport, config: {} } as unknown as AppServerOptions;
}

describe('W7 explicit module dependencies and composition boundaries', () => {
  it('threads module runs with a narrow dependency view, no ServerServices instance', async () => {
    const calls: string[] = [];
    const deps: ThreadsModuleDependencies = {
      turns: {
        createThread: async (params) => { calls.push(`create:${String(params['prompt'])}`); return { ok: 'created' }; },
        continueThread: async () => ({ ok: 'continued' }),
        forkThread: async () => ({ ok: 'forked' }),
        getThread: async () => ({ items: [] }),
        rewindThread: async () => ({ ok: true as const, kept: 0, dropped: 0 }),
        runTurn: async () => ({ ok: true }),
        steerTurn: async () => ({ ok: true }),
        interjectTurn: async () => ({ ok: true }),
        abortTurns: () => ({ ok: true }),
      },
      modes: {
        get: (id) => ({ goal: id, planMode: true, sketchMode: false }),
        set: (id, patch) => { calls.push(`mode:${id}:${String(patch.planMode)}`); return { goal: '', planMode: true, sketchMode: false }; },
      },
    };
    const module = threadsModuleFor(deps);
    assert.deepEqual(await handlerOf(module, 'threads.create')({ prompt: 'hello' }, request()), { ok: 'created' });
    assert.deepEqual(await handlerOf(module, 'turns.steer')({}, request()), { ok: true });
    await handlerOf(module, 'modes.set')({ threadId: 't1', planMode: true }, request());
    assert.deepEqual(calls, ['create:hello', 'mode:t1:true']);
  });

  it('config and sessions factories only resolve their explicit collaborators', async () => {
    const touched: string[] = [];
    const config = configModuleFor({
      configStore: {
        get: () => ({ ok: true }), update: async (params) => ({ updated: params }),
      },
      modelCatalog: { catalog: () => ({ active: null }), probe: async () => ({ probed: true }) },
      sessionArchive: { usage: async () => ({ total: 0 }) },
    });
    assert.deepEqual(await handlerOf(config, 'config.get')({}, request()), { ok: true });
    assert.deepEqual(await handlerOf(config, 'usage.stats')({}, request()), { total: 0 });

    const sessions = sessionsModuleFor({
      sessionArchive: {
        list: async () => ({ dir: '/sessions', sessions: [{ sessionId: 's1' }] }),
        rename: (id, title) => ({ ok: true, id, title }),
        delete: (id) => ({ ok: true, id }), fork: (id) => ({ ok: true, id }),
        setArchived: (id) => ({ ok: true, id }), setPinned: (id) => ({ ok: true, id }),
        reorder: (ids) => ({ ok: true, ids }),
      },
      runtimeState: {
        isSessionRunning: (id) => id === 's1',
        acquireSession: async (id) => { touched.push(`acquire:${id}`); return true; },
        guardSession: (id) => { touched.push(`guard:${id}`); },
        releaseSession: (id) => { touched.push(`release:${id}`); },
        assignSessionWorkspace: (id, ws) => ({ id, ws }),
      },
      requireDirectory: (raw) => { touched.push(`dir:${String(raw)}`); return '/workspace'; },
    });
    assert.deepEqual(await handlerOf(sessions, 'sessions.list')({}, request()), {
      dir: '/sessions', sessions: [{ sessionId: 's1', running: true }],
    });
    assert.deepEqual(await handlerOf(sessions, 'sessions.delete')({ sessionId: 's1' }, request()), {
      ok: true, id: 's1',
    });
    assert.deepEqual(touched, ['acquire:s1', 'guard:s1', 'release:s1']);
  });

  it('operations module receives the operation boundary only', async () => {
    const view = {
      id: 'op1', kind: 'turn', state: 'succeeded' as const, version: 1,
      createdAt: '2026-12-18T00:00:00.000Z', updatedAt: '2026-12-18T00:00:00.000Z', ownerEpoch: 0,
    };
    const operations = operationsModuleFor({
      operations: {
        start: async () => view, get: () => view,
        list: () => ({ items: [] }), cancel: () => view, retry: async () => view,
        events: () => ({ operation: view, events: [], nextAfter: 0 }),
      },
    });
    assert.deepEqual(await handlerOf(operations, 'operations.get')({ id: 'op1' }, request()), view);
  });

  it('registerModules context has no business services key and rejects duplicates', () => {
    const seen: string[] = [];
    const module = defineModule({
      name: 'embed.example',
      register(ctx) {
        seen.push(String(Object.keys(ctx).sort()));
        ctx.rpc('demo.echo', async () => ({ ok: true }));
      },
    });
    const { handlers, owners } = registerModules([module], optionsWithTransport());
    assert.deepEqual(seen, ['messageOf,notify,rpc']);
    assert.equal(owners.get('demo.echo'), 'embed.example');
    assert.ok(handlers.has('demo.echo'));
    assert.throws(() => registerModules([module, module], optionsWithTransport()), /重复注册/u);
  });

  it('dependency matrix keys match concrete module views; both compose paths expose 182 methods', () => {
    const proxy: unknown = new Proxy(function noop() {}, { get: () => proxy, apply: () => proxy });
    const services = new Proxy(function noop() {}, { get: () => proxy, apply: () => proxy });
    const views = new ModuleViews(services as unknown as ServerServices).values;
    assert.deepEqual(Object.keys(MODULE_DEPENDENCIES).sort(), Object.keys(views).sort());
    for (const [name, descriptor] of Object.entries(MODULE_DEPENDENCIES)) {
      assert.equal(descriptor.module, name);
      const actual = Object.keys(views[name as keyof typeof views]).sort();
      assert.deepEqual([...descriptor.capabilities].sort(), actual, `${name} descriptor drift`);
    }
    const core = buildCoreModules({
      automations: unresolvedModuleDependencies<'automations'>(),
      checkpoints: unresolvedModuleDependencies<'checkpoints'>(),
      config: unresolvedModuleDependencies<'config'>(),
      contextStudio: unresolvedModuleDependencies<'contextStudio'>(),
      decision: unresolvedModuleDependencies<'decision'>(),
      collaboration: unresolvedModuleDependencies<'collaboration'>(),
      delivery: unresolvedModuleDependencies<'delivery'>(),
      fleet: unresolvedModuleDependencies<'fleet'>(),
      governance: unresolvedModuleDependencies<'governance'>(),
      graphs: unresolvedModuleDependencies<'graphs'>(),
      impact: unresolvedModuleDependencies<'impact'>(),
      introspect: unresolvedModuleDependencies<'introspect'>(),
      memory: unresolvedModuleDependencies<'memory'>(),
      observability: unresolvedModuleDependencies<'observability'>(),
      operations: unresolvedModuleDependencies<'operations'>(),
      plugins: unresolvedModuleDependencies<'plugins'>(),
      proof: unresolvedModuleDependencies<'proof'>(),
      review: unresolvedModuleDependencies<'review'>(),
      sessions: unresolvedModuleDependencies<'sessions'>(),
      skills: unresolvedModuleDependencies<'skills'>(),
      surface: unresolvedModuleDependencies<'surface'>(),
      threads: unresolvedModuleDependencies<'threads'>(),
      uplink: unresolvedModuleDependencies<'uplink'>(),
      vault: unresolvedModuleDependencies<'vault'>(),
      workspace: unresolvedModuleDependencies<'workspace'>(),
    });
    assert.equal(core.length, 25);
    const registered = registerModules(core, optionsWithTransport());
    assert.equal(registered.handlers.size, 182);
  });

  it('module source has no ServerServices or ctx.services reach-through', () => {
    const dir = join(process.cwd(), 'src/apps/server/modules');
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.ts'))) {
      const source = readFileSync(join(dir, name), 'utf8');
      assert.equal(/\bctx\.services\b/u.test(source), false, `${name}: ctx.services`);
      assert.equal(/from ['"][^'"]*ServerServices\.ts['"]/u.test(source), false, `${name}: ServerServices import`);
    }
  });
});

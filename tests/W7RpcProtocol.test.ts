import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { COLLAB_RPC, ENV, ProtocolValidator, protocolDocument, RPC_METHODS } from '@attestkern/app-contracts';
import { RpcProtocolGuard } from '../src/apps/server/core/RpcProtocolGuard.ts';
import { RpcDispatcher, type RpcDispatcherDependencies } from '../src/apps/server/core/RpcDispatcher.ts';
import { RequestContext } from '../src/apps/server/runtime/RequestContext.ts';
import { registerModules, type RpcHandler, type ServerModule, type ServerModuleContext } from '../src/apps/server/core/ServerModule.ts';
import { coreModules } from '../src/apps/server/modules/index.ts';
import type { AppServerOptions } from '../src/apps/server/core/AppServerState.ts';
import type { RpcMessage, RpcRequest } from '../src/host/kernel/runtime.ts';
import { jsonRpc } from '../src/host/kernel/runtime.ts';
import { log } from '../src/host/kernel/util.ts';

const environment = (extra: Record<string, string> = {}) =>
  ({ NODE_ENV: 'production', ...extra }) as Readonly<Record<string, string>>;

function operation(): Record<string, unknown> {
  return {
    id: 'op1', kind: 'turn', state: 'succeeded', version: 1, result: { ok: true },
    createdAt: '2026-12-18T00:00:00.000Z', updatedAt: '2026-12-18T00:00:01.000Z', ownerEpoch: 0,
  };
}

function dispatcher(handler: RpcHandler, guard?: RpcProtocolGuard): {
  out: RpcMessage[]; handle: (method?: string) => Promise<void>;
} {
  const out: RpcMessage[] = [];
  const ownership = { role: 'owner' as const, assertHeld: () => undefined };
  const deps: RpcDispatcherDependencies = {
    handlers: new Map([['operations.get', handler]]),
    notifier: { send: (message) => out.push(message) },
    ownership, lifecycle: { assertAccepting: () => undefined }, pluginHandlerOf: () => undefined,
    ...(guard === undefined ? {} : { protocol: guard }),
  };
  const dispatch = new RpcDispatcher(deps);
  return {
    out,
    handle: async (method = 'operations.get') => dispatch.handle(
      { jsonrpc: '2.0', id: 7, method, params: { id: 'op1' } } as RpcRequest,
      RequestContext.create({ requestId: 'req-w7' }),
    ),
  };
}

describe('W7 protocol boundary hooks', () => {
  it('strict result validation is active in test mode and with explicit opt-in only', async () => {
    const guard = new RpcProtocolGuard(environment({ NODE_ENV: 'test' }));
    const rejected = dispatcher(async () => ({ ...operation(), leakedSecret: 'must-not-leak' }), guard);
    const originalWarn = log.warn;
    log.warn = () => undefined;
    try {
    await rejected.handle();
    assert.equal(rejected.out.length, 1);
    const error = (rejected.out[0] as { error: { code: number; message: string } }).error;
    assert.equal(error.code, -32000, 'AppError.internal maps to JSON-RPC server error code');
    assert.equal((rejected.out[0] as { error: { data: { appError: { code: string } } } }).error.data.appError.code, 'internal');
    assert.equal(error.message.includes('must-not-leak'), false);
    assert.equal(JSON.stringify(rejected.out[0]).includes('leakedSecret'), false);

    const optedIn = new RpcProtocolGuard(environment({ [ENV.protocolValidate]: '1' }));
    const valid = dispatcher(async () => operation(), optedIn);
    await valid.handle();
    assert.deepEqual((valid.out[0] as { result: unknown }).result, operation());
    const invalid = dispatcher(async () => ({ id: 'op1' }), optedIn);
    await invalid.handle();
    assert.ok('error' in invalid.out[0]!);

    const disabled = new RpcProtocolGuard(environment());
    const loose = dispatcher(async () => ({ ...operation(), extra: true }), disabled);
    await loose.handle();
    assert.deepEqual((loose.out[0] as { result: unknown }).result, { ...operation(), extra: true });
    } finally {
      log.warn = originalWarn;
    }
  });

  it('non-strict/unknown contracts are accepted without throwing on legacy extras', async () => {
    const guard = new RpcProtocolGuard(environment({ NODE_ENV: 'test' }));
    const result = { legacyField: 'kept-by-loose-contract', extra: true };
    const handler: RpcHandler = async () => result;
    const out: RpcMessage[] = [];
    const dispatch = new RpcDispatcher({
      handlers: new Map([['config.get', handler], ['custom.future', handler]]),
      notifier: { send: (message) => out.push(message) },
      ownership: { role: 'owner', assertHeld: () => undefined },
      lifecycle: { assertAccepting: () => undefined }, pluginHandlerOf: () => undefined, protocol: guard,
    });
    await dispatch.handle({ jsonrpc: '2.0', id: 1, method: 'config.get', params: {} });
    assert.deepEqual((out[0] as { result: unknown }).result, result);
    await dispatch.handle({ jsonrpc: '2.0', id: 2, method: 'custom.future', params: {} } as RpcRequest);
    assert.deepEqual((out[1] as { result: unknown }).result, result);
  });

  it('notification validation uses same gate, ignores unknown notify, and filters invalid known notify', () => {
    const testGuard = new RpcProtocolGuard(environment({ NODE_ENV: 'test' }));
    const factoryGuard = new RpcProtocolGuard(environment());
    const valid = { operationId: 'op1', version: 1, operation: { id: 'op1', state: 'running' } };
    assert.equal(testGuard.notification('operation.running', valid), true);
    assert.equal(testGuard.notification('operation.running', { operationId: 'op1' }), false);
    assert.equal(testGuard.notification('custom.unknown', { anything: true }), true);
    assert.equal(factoryGuard.notification('operation.running', { operationId: 'op1' }), true);

    const sent: RpcMessage[] = [];
    const transport = { send: (message: RpcMessage) => sent.push(message), onMessage: () => undefined };
    const module: ServerModule = {
      name: 'w7.notes',
      register(ctx) {
        ctx.notify('operation.running', { operationId: 'op1' });
        ctx.notify('operation.running', valid);
        ctx.notify('w7.unknown', { any: true });
      },
    };
    const options = { transport, config: {} } as unknown as AppServerOptions;
    const originalWarn = log.warn;
    log.warn = () => undefined;
    try {
      registerModules([module], options, { notificationAllowed: (method, params) => testGuard.notification(method, params) });
    } finally {
      log.warn = originalWarn;
    }
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[0], jsonRpc.notify('operation.running', valid));
    assert.deepEqual(sent[1], jsonRpc.notify('w7.unknown', { any: true }));
  });

  it('the contract executes operation result validation with its strict schema', () => {
    const doc = protocolDocument();
    assert.equal(doc.methods['operations.get']?.strict, true);
    assert.deepEqual(ProtocolValidator.validate(doc.methods['operations.get']!.result, operation()), []);
  });

  it('the removed collaboration aggregate is method_not_found beside real scoped collaboration routes', async () => {
    const handlers = new Map<string, RpcHandler>();
    for (const module of coreModules()) {
      const ctx = {
        rpc: (method: string, handler: RpcHandler) => handlers.set(method, handler),
        notify: () => undefined, services: { options: { registry: {} } }, messageOf: String,
      } as unknown as ServerModuleContext;
      module.register(ctx);
    }
    assert.equal(handlers.has('delivery.collaboration'), false);
    assert.equal(handlers.has(COLLAB_RPC.snapshot), true);
    assert.equal(RPC_METHODS.includes('delivery.collaboration' as never), false);
    const out: RpcMessage[] = [];
    const dispatch = new RpcDispatcher({
      handlers,
      notifier: { send: (message) => out.push(message) },
      ownership: { role: 'owner', assertHeld: () => undefined },
      lifecycle: { assertAccepting: () => undefined }, pluginHandlerOf: () => undefined,
    } as RpcDispatcherDependencies);
    const originalWarn = log.warn;
    log.warn = () => undefined;
    try {
      await dispatch.handle({ jsonrpc: '2.0', id: 1, method: 'delivery.collaboration', params: { op: 'snapshot' } } as unknown as RpcRequest);
    } finally {
      log.warn = originalWarn;
    }
    assert.equal(out.length, 1);
    const error = (out[0] as { error?: { message?: string; data?: { appError?: { code?: string } } } }).error;
    assert.ok(error);
    assert.equal(error.data?.appError?.code, 'method_not_found');
    assert.match(error.message ?? '', /方法不存在/u);
  });
});

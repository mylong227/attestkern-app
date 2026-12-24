import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { CollaborationInput } from '../src/apps/server/services/collaboration/CollaborationInput.ts';
import { CollaborationService } from '../src/apps/server/services/collaboration/CollaborationService.ts';
import { CollaborationStore } from '../src/apps/server/services/collaboration/CollaborationStore.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { CollaborationCommandValidationError } from '../packages/contracts/src/collaboration/CollaborationCommandValidationError.ts';
import { CollaborationCommandValidator } from '../packages/contracts/src/collaboration/CollaborationCommandValidator.ts';
import { CollaborationRpcMethods } from '../packages/contracts/src/collaboration/CollaborationRpcMethods.ts';

const owner = 'local-owner';
const prototypeNames = ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'];

function expectUnknownMethod(failure: () => unknown, label: string): void {
  assert.throws(failure, (error: unknown) => {
    const raw = error as { name?: unknown; path?: unknown; issue?: unknown; message?: unknown; code?: unknown };
    assert.ok(error instanceof Object, label);
    assert.equal(raw.name, 'CollaborationCommandValidationError', label);
    assert.equal(raw.path, 'method', label);
    assert.equal(raw.issue, 'unknown collaboration method', label);
    assert.equal(raw.message, 'Invalid collaboration command at method: unknown collaboration method', label);
    assert.equal(raw.code, undefined, label);
    return true;
  }, label);
}

test('scoped validation treats prototype-named methods as unknown and never leaks request values', () => {
  const removed = CollaborationCommandValidator as unknown as Record<string, unknown>;
  assert.equal(Object.hasOwn(removed, 'legacy'), false, 'the aggregate validator entry point is removed');
  assert.equal(Object.hasOwn(CollaborationInput, 'command'), false, 'aggregate input parsing is removed');
  for (const method of prototypeNames) {
    expectUnknownMethod(() => CollaborationCommandValidator.scoped(method, { marker: 'private-payload' }), method);
    assert.throws(() => CollaborationInput.scoped(method, JSON.parse(`{"marker":"private-payload","method":"${method}"}`) as Record<string, unknown>), (error: unknown) => {
      assert.ok(error instanceof AppError, method);
      assert.equal(error.appCode, 'validation_failed', method);
      assert.equal(error.effect, 'none', method);
      assert.equal(error.retryable, false, method);
      assert.equal(error.message, 'Invalid collaboration command at method: unknown collaboration method', method);
      assert.equal(JSON.stringify(error).includes('private-payload'), false, method);
      return true;
    }, method);
    assert.equal(CollaborationInput.record(JSON.parse('{"__proto__":{"polluted":true}}') as unknown)['__proto__'] instanceof Object, true);
  }
  assert.throws(() => CollaborationCommandValidator.scoped(7 as unknown as string, {}), CollaborationCommandValidationError);
  assert.throws(() => CollaborationCommandValidator.scoped(null as unknown as string, {}), CollaborationCommandValidationError);
  assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
  assert.equal(Object.hasOwn(JSON.parse('{"__proto__":{"polluted":true}}') as object, '__proto__'), true);
  assert.equal(Object.hasOwn(Object.prototype, 'toString'), true, 'inherited built-ins stay untouched');
  assert.equal(Object.hasOwn(Object.prototype, 'constructor'), true);
});

test('scoped commands keep normalized envelopes, published field metadata and closed validation', () => {
  const create = {
    version: 1, requestId: 'request', goal: 'goal', acceptance: ['pass'], budgetMicros: 10,
    tasks: [{ id: 't', repositoryId: 'repo', title: 'Title', prompt: 'do', acceptance: ['pass'], dependencies: [] }],
  };
  const normalized = CollaborationCommandValidator.scoped('collaboration.order.create', create);
  assert.equal(normalized.op, 'delivery.create', 'semantic code is internal only');
  assert.equal(Object.hasOwn(CollaborationInput.scoped('collaboration.order.create', create), 'op'), true);
  assert.deepEqual(CollaborationInput.scoped('collaboration.order.start', { id: 'order', orderVersion: 1 }), { id: 'order', orderVersion: 1, op: 'delivery.start' });
  assert.deepEqual(CollaborationInput.scoped('collaboration.order.accept', { id: 'order', snapshot: 'state' }), { id: 'order', snapshot: 'state', op: 'delivery.accept' });
  assert.deepEqual(CollaborationCommandValidator.fieldsOf('collaboration.snapshot').map((field) => field.name), ['repo']);
  assert.deepEqual(CollaborationCommandValidator.fieldsOf('collaboration.order.start').map((field) => field.name), ['id', 'orderVersion', 'repo']);
  assert.deepEqual(CollaborationCommandValidator.fieldsOf('collaboration.order.accept').filter((field) => field.required).map((field) => field.name), ['id', 'snapshot']);
  assert.deepEqual(CollaborationCommandValidator.fieldsOf('collaboration.order.archive').filter((field) => field.required).map((field) => field.name), ['id']);
  for (const name of prototypeNames) {
    assert.deepEqual(CollaborationCommandValidator.fieldsOf(name), []);
    assert.equal(CollaborationRpcMethods.find(name), undefined);
  }
  for (const value of [undefined, null, 0, {}, []]) {
    assert.deepEqual(CollaborationCommandValidator.fieldsOf(value as unknown as string), []);
    assert.throws(() => CollaborationCommandValidator.scoped(value as unknown as string, { id: 'order', orderVersion: 1 }), (error: unknown) => {
      return error instanceof CollaborationCommandValidationError && error.path === 'method' && error.issue === 'unknown collaboration method';
    });
  }
  assert.throws(() => CollaborationCommandValidator.scoped('collaboration.order.start', {}), /Invalid collaboration command/);
  assert.throws(() => CollaborationCommandValidator.scoped('collaboration.order.start', { id: 'o', orderVersion: 1, op: 'delivery.start' }), /not allowed on a scoped/);
  assert.throws(() => CollaborationCommandValidator.scoped('collaboration.order.start', JSON.parse('{"id":"o","orderVersion":1,"__proto__":{"polluted":true}}') as Record<string, unknown>), /unknown field/);
  assert.throws(() => CollaborationInput.scoped('collaboration.order.create', { ...create, unknown: true }), /unknown field/);
  assert.throws(() => CollaborationInput.scoped('collaboration.order.create', { ...create, tasks: [] }), /1-5 tasks/);
  assert.throws(() => CollaborationInput.scoped('collaboration.order.create', { ...create, budgetMicros: 1.5 }), /safe integer/);
  assert.throws(() => CollaborationInput.scoped('collaboration.order.create', { ...create, op: 'delivery.create' }), /not allowed on a scoped/);
  assert.throws(() => CollaborationInput.scoped('collaboration.order.plan', { ...create, id: 'order', orderVersion: 1, tasks: [] }), /unknown field at version|at version: unknown field/);
});

test('real scoped dispatch rejects prototype-named methods and fields with typed errors and no state changes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-collaboration-command-keys-'));
  const store = new CollaborationStore(join(root, 'state.sqlite'));
  const service = new CollaborationService(join(root, 'project'), join(root, 'data'), store, () => ({
    model: { name: 'controlled', generate: async () => ({ text: '{}' }) },
    execute: async () => ({ sessionId: 'unused', steps: 0, events: [] }),
  }) as never, async () => { throw new Error('project startup should not run'); });
  try {
    const before = JSON.stringify(store.read());
    const removed = CollaborationService.prototype as unknown as Record<string, unknown>;
    assert.equal(Object.hasOwn(removed, 'dispatch'), false, 'the aggregate service entry point is removed');
    for (const method of prototypeNames) {
      await assert.rejects(service.dispatchScoped(owner, method, { id: 'order', orderVersion: 1 }), (error: unknown) => {
        assert.ok(error instanceof AppError, method);
        assert.equal(error.appCode, 'validation_failed', method);
        assert.equal(error.effect, 'none', method);
        assert.equal(error.retryable, false, method);
        assert.equal(error.message, 'Invalid collaboration command at method: unknown collaboration method', method);
        return true;
      });
      await assert.rejects(service.dispatchScoped(owner, 'collaboration.order.start', { op: method }), (error: unknown) => {
        return error instanceof AppError && error.appCode === 'validation_failed'
          && error.message === 'Invalid collaboration command at op: not allowed on a scoped collaboration method';
      });
      for (const raw of [Object.fromEntries([[method, 'private-dispatch']]), JSON.parse(`{"${method}":"private-dispatch"}`) as Record<string, unknown>]) {
        await assert.rejects(service.dispatchScoped(owner, 'collaboration.snapshot', raw), (error: unknown) => {
          assert.ok(error instanceof AppError, method);
          assert.equal(error.appCode, 'validation_failed', method);
          assert.equal(error.effect, 'none', method);
          assert.equal(error.message.includes('private-dispatch'), false, method);
          return true;
        });
      }
      assert.equal(JSON.stringify(store.read()), before, `${method} must not change the collaboration store`);
    }
    const reply = await service.dispatchScoped(owner, 'collaboration.snapshot', {});
    assert.equal(reply.snapshot.data.version, 2);
    assert.equal(reply.snapshot.data.schema, 3);
    assert.deepEqual(reply.snapshot.data.orders, []);
    assert.equal(JSON.stringify(store.read()), before, 'valid snapshot does not mutate the store');
    assert.equal(Object.hasOwn(Object.prototype, 'steps'), false);
  } finally {
    await service.close().catch(() => undefined);
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

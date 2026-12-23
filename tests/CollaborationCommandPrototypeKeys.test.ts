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

function expectValidationFailure(failure: () => unknown, label: string): void {
  assert.throws(failure, (error: unknown) => {
    const raw = error as { name?: unknown; path?: unknown; issue?: unknown; message?: unknown; code?: unknown };
    assert.ok(error instanceof Object, label);
    assert.equal(raw.name, 'CollaborationCommandValidationError', label);
    assert.equal(raw.path, 'op', label);
    assert.equal(raw.issue, 'unknown collaboration operation', label);
    assert.equal(raw.message, 'Invalid collaboration command at op: unknown collaboration operation', label);
    assert.equal(raw.code, undefined, label);
    return true;
  }, label);
}

test('legacy command validation treats prototype-named operation strings as unknown operations without leaking values', () => {
  for (const op of prototypeNames) {
    expectValidationFailure(() => CollaborationCommandValidator.legacy({ op }), op);
    assert.throws(() => CollaborationInput.command({ op }), (error: unknown) => {
      assert.ok(error instanceof AppError, op);
      assert.equal(error.appCode, 'validation_failed', op);
      assert.equal(error.message, 'Invalid collaboration command at op: unknown collaboration operation', op);
      return true;
    }, op);
    assert.throws(() => CollaborationInput.command(JSON.parse(`{"op":"${op}","marker":"private-payload"}`) as Record<string, unknown>), (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.appCode, 'validation_failed');
      assert.equal(error.effect, 'none');
      assert.equal(error.retryable, false);
      assert.equal(error.message, 'Invalid collaboration command at op: unknown collaboration operation');
      assert.equal(JSON.stringify(error).includes('private-payload'), false);
      return true;
    }, op);
  }
  assert.throws(() => CollaborationCommandValidator.legacy({ op: 7 as unknown as string }), CollaborationCommandValidationError);
  assert.throws(() => CollaborationCommandValidator.legacy({ op: null as unknown as string }), CollaborationCommandValidationError);
  assert.equal(CollaborationInput.record(JSON.parse('{"__proto__":{"polluted":true}}') as unknown)['__proto__'] instanceof Object, true);
  assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
  assert.equal(Object.hasOwn(JSON.parse('{"__proto__":{"polluted":true}}') as object, '__proto__'), true);
  assert.equal(Object.hasOwn(Object.prototype, 'toString'), true, 'inherited built-ins stay untouched');
  assert.equal(Object.hasOwn(Object.prototype, 'constructor'), true);
});

test('valid legacy and scoped commands keep their normalized envelopes and published field metadata', () => {
  assert.deepEqual(CollaborationCommandValidator.legacy({ op: 'snapshot' }), { op: 'snapshot' });
  const create = {
    op: 'delivery.create', version: 1, requestId: 'request', goal: 'goal', acceptance: ['pass'],
    budgetMicros: 10, tasks: [{ id: 't', repositoryId: 'repo', title: 'Title', prompt: 'do', acceptance: ['pass'], dependencies: [] }],
  };
  assert.equal(CollaborationInput.command(create)['op'], 'delivery.create');
  const plan = CollaborationCommandValidator.legacy({ ...create, op: 'delivery.plan', id: 'o1', orderVersion: 1, planVersion: 2 });
  assert.equal(plan.op, 'delivery.plan');
  assert.equal((plan as unknown as Record<string, unknown>)['planVersion'], 2);
  assert.equal((plan as unknown as Record<string, unknown>)['budgetMicros'], 10, 'legacy plan payload remains compatible');
  assert.deepEqual(CollaborationInput.scoped('collaboration.order.start', { id: 'order', orderVersion: 1 }), { id: 'order', orderVersion: 1, op: 'delivery.start' });
  assert.deepEqual(CollaborationCommandValidator.fieldsOf('collaboration.snapshot').map((field) => field.name), ['id', 'repo']);
  assert.deepEqual(CollaborationCommandValidator.fieldsOf('collaboration.order.start').map((field) => field.name), ['id', 'orderVersion', 'repo']);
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
  assert.throws(() => CollaborationCommandValidator.scoped('constructor', {}), CollaborationCommandValidationError);
  assert.throws(() => CollaborationCommandValidator.scoped('collaboration.order.start', {}), /Invalid collaboration command/);
  assert.throws(() => CollaborationCommandValidator.scoped('collaboration.order.start', { id: 'o', orderVersion: 1, op: 'delivery.start' }), /not allowed on a scoped/);
  assert.throws(() => CollaborationInput.command({ ...create, unknown: true }), /unknown field/);
  assert.throws(() => CollaborationInput.command({ ...create, tasks: [] }), /1-5 tasks/);
  assert.throws(() => CollaborationInput.command({ ...create, budgetMicros: 1.5 }), /safe integer/);
});

test('real collaboration dispatch rejects prototype-named operations with typed errors and no state changes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-collaboration-command-keys-'));
  const store = new CollaborationStore(join(root, 'state.sqlite'));
  const service = new CollaborationService(join(root, 'project'), join(root, 'data'), store, () => ({
    model: { name: 'controlled', generate: async () => ({ text: '{}' }) },
    execute: async () => ({ sessionId: 'unused', steps: 0, events: [] }),
  }) as never, async () => { throw new Error('project startup should not run'); });
  try {
    const before = JSON.stringify(store.read());
    for (const op of prototypeNames) {
      for (const raw of [Object.fromEntries([['op', op]]), JSON.parse(`{"op":"${op}","marker":"private-dispatch"}`) as Record<string, unknown>]) {
        await assert.rejects(service.dispatch(owner, raw), (error: unknown) => {
          assert.ok(error instanceof AppError, op);
          assert.equal(error.appCode, 'validation_failed', op);
          assert.equal(error.category, 'validation', op);
          assert.equal(error.effect, 'none', op);
          assert.equal(error.retryable, false, op);
          assert.equal(error.message, 'Invalid collaboration command at op: unknown collaboration operation', op);
          return true;
        });
      }
      await assert.rejects(service.dispatchScoped(owner, 'collaboration.order.start', { op }), (error: unknown) => {
        return error instanceof AppError && error.appCode === 'validation_failed'
          && error.message === 'Invalid collaboration command at op: not allowed on a scoped collaboration method';
      });
      await assert.rejects(service.dispatchScoped(owner, op, { id: 'order', orderVersion: 1 }), (error: unknown) => {
        return error instanceof AppError && error.appCode === 'validation_failed'
          && error.message === 'Invalid collaboration command at method: unknown collaboration method';
      });
      await assert.rejects(service.dispatch(owner, { op: 'snapshot', unknownField: 'forbidden' }), (error: unknown) => {
        return error instanceof AppError && error.appCode === 'validation_failed' && /unknown field/.test(error.message);
      });
      assert.equal(JSON.stringify(store.read()), before, `${op} must not change the collaboration store`);
    }
    const reply = await service.dispatch(owner, { op: 'snapshot' });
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

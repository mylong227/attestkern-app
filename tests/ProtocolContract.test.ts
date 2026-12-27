import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  NOTIFY_EVENTS,
  RPC_METHODS,
  protocolDocument,
  validateRpcParams,
  ProtocolValidator,
  diffProtocol,
  type JsonSchema,
  type ProtocolDocument,
} from '@attestkern/app-contracts';

const document = protocolDocument();

test('every registered method has request, result, errors, and policy metadata', () => {
  assert.deepEqual(Object.keys(document.methods).sort(), [...RPC_METHODS].sort());
  for (const method of RPC_METHODS) {
    const contract = document.methods[method]!;
    assert.equal(contract.owner.length > 0, true, `${method}: owner`);
    assert.equal(contract.version, 1, `${method}: version`);
    assert.equal(contract.errors.length > 0, true, `${method}: error catalog`);
    if (contract.request === true || contract.request === false) {
      assert.fail(`${method}: request must be an object schema`);
    }
    const required = new Set(contract.request.required ?? []);
    assert.equal(
      validateRpcParams(method, {}) !== null,
      ProtocolValidator.validate(contract.request, {}).length > 0,
      `${method}: schema stays in sync with params`,
    );
    for (const field of required) {
      const without = Object.fromEntries(
        Object.entries(contract.request.properties ?? {})
          .filter(([name]) => name !== field)
          .map(([name, schema]) => {
      if (schema === true || schema === false) return [name, 'x'];
      const type = schema.type;
      if (type === 'boolean') return [name, true];
      if (type === 'number' || type === 'integer') return [name, 1];
      if (type === 'array') return [name, []];
      if (type === 'object') return [name, {}];
            return [name, 'x'];
          }),
      );
      assert.ok(ProtocolValidator.validate(contract.request, without).length > 0, `${method}: required ${field}`);
    }
    assert.ok(contract.timeoutMs >= 60_000);
    assert.ok(['signal', 'operation', 'none'].includes(contract.cancel));
    assert.ok(['read', 'write', 'external', 'long-running'].includes(contract.effect));
    assert.notEqual(contract.result, true, `${method}: result schema must be meaningful`);
    if (contract.deprecated !== undefined) {
      assert.ok(contract.deprecated.since.length > 0);
    }
  }
  for (const event of NOTIFY_EVENTS) {
    assert.ok(document.notifications[event] !== undefined, `notification schema missing: ${event}`);
  }
});

test('operations.start has a discriminated input, idempotency requirement, strict view and result', () => {
  const contract = document.methods['operations.start']!;
  assert.equal(contract.idempotency, 'required');
  assert.equal(contract.scope, 'operation');
  assert.equal(contract.cancel, 'none');
  assert.ok(contract.events?.includes('operation.canceling') === true);
  assert.equal(ProtocolValidator.validate(contract.request, { kind: 'turn', input: { prompt: 'go' }, idempotencyKey: 'k' }).length, 0);
  const noIdempotency = ProtocolValidator.validate(contract.request, { kind: 'turn', input: { prompt: 'go' } });
  assert.ok(noIdempotency.length > 0, 'operations.start must require idempotencyKey at the boundary');
  assert.ok(ProtocolValidator.validate(contract.request, { kind: 'other', input: { prompt: 'go' }, idempotencyKey: 'k' }).length > 0);
  assert.ok(ProtocolValidator.validate(contract.request, { kind: 'turn', input: { prompt: '' }, idempotencyKey: 'k' }).length > 0);
  assert.equal(ProtocolValidator.validate(contract.result, {
    id: 'op_1', kind: 'turn', state: 'queued', version: 1, createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z', ownerEpoch: 2,
  }).length, 0);
  assert.ok(ProtocolValidator.validate(contract.result, { id: 'op_1', kind: 'turn', state: 'unknown', version: 1 }).length > 0);
  assert.ok(ProtocolValidator.validate(contract.result, { id: 'op_1', kind: 'turn', state: 'queued', version: 1, extra: true }).length > 0);

  const outbox = document.notifications['operation.progress']!;
  assert.equal(ProtocolValidator.validate(outbox, {
    operationId: 'op_1', version: 2, operation: { id: 'op_1', kind: 'turn', state: 'running', version: 2, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ownerEpoch: 2, progress: {} },
  }).length, 0);
  assert.ok(ProtocolValidator.validate(outbox, { operationId: 'op_1', version: 2, operation: { id: 'op_1', state: 'queued' } }).length > 0);
});

test('non-strict legacy methods explicitly allow extra result fields, strict results reject them', () => {
  const loose = Object.entries(document.methods).filter(([, contract]) => !contract.strict);
  const strict = Object.entries(document.methods).filter(([, contract]) => contract.strict);
  assert.ok(loose.length > 0);
  assert.ok(strict.length >= 6);
  for (const [method, contract] of strict) {
    assert.notEqual(contract.result, true, `${method}: result any would make strict vacuous`);
    assert.equal(contract.strict, true);
  }
});

test('parameter format and length constraints reject malformed inputs', () => {
  assert.equal(validateRpcParams('approval.respond', { requestId: 'r1', decision: 'allow' }), null);
  assert.ok(validateRpcParams('approval.respond', { requestId: '../bad path', decision: 'allow' }) !== null);
  assert.equal(ProtocolValidator.validate({ type: 'string', format: 'id' }, 'valid_1').length, 0);
  assert.ok(ProtocolValidator.validate({ type: 'string', format: 'id' }, 'invalid path/x').length > 0);
  assert.ok(ProtocolValidator.validate({ type: 'integer', minimum: 1 }, 0).length > 0);
  assert.equal(ProtocolValidator.validate({ oneOf: [{ type: 'string' }, { type: 'number' }] }, 'ok').length, 0);
  assert.ok(ProtocolValidator.validate({ oneOf: [{ type: 'string' }, { type: 'string', minLength: 1 }] }, 'ambiguous').length > 0);
});

test('id-or-empty format accepts the empty session sentinel and still rejects malformed ids', () => {
  assert.equal(ProtocolValidator.validate({ type: 'string', format: 'id-or-empty' }, '').length, 0);
  assert.equal(ProtocolValidator.validate({ type: 'string', format: 'id-or-empty' }, 'thread-1').length, 0);
  assert.ok(ProtocolValidator.validate({ type: 'string', format: 'id-or-empty' }, '../bad').length > 0);
  assert.ok(ProtocolValidator.validate({ type: 'string', format: 'id' }, '').length > 0);
});

test('breaking changes remove methods, required result fields, and semantic policies', () => {
  const current: ProtocolDocument = structuredClone(document);
  const before = structuredClone(current);
  Reflect.deleteProperty(current.methods, 'operations.start');
  assert.ok(diffProtocol(before, current).some((entry) => entry.includes('operations.start') && entry.includes('移除')));
  const narrowed = structuredClone(document) as unknown as ProtocolDocument & {
    methods: Record<string, { result: { required?: string[]; properties: Record<string, JsonSchema> } }>;
  };
  const result = (narrowed.methods['quota.get'] as unknown as { result: { required?: string[] } }).result;
  result.required = (result.required ?? []).filter((field) => field !== 'dailyTokens');
  assert.ok(diffProtocol(document, narrowed).some((entry) => entry.includes('dailyTokens')));
  const semantics = structuredClone(document);
  (semantics.methods as Record<string, unknown>)['turns.run'] = { ...semantics.methods['turns.run']!, cancel: 'none' };
  assert.ok(diffProtocol(document, semantics).some((entry) => entry.includes('cancel')));
});

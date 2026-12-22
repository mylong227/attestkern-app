import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { STATUS } from '@attestkern/app-contracts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { SqliteDeliveryRepository } from '../src/apps/server/services/delivery/SqliteDeliveryRepository.ts';
import { StorageRuntime } from '../src/apps/server/storage/StorageRuntime.ts';
import type { DeliveryOrder } from '../src/types/delivery/DeliveryOrder.ts';

function orderAt(repoRoot: string, id: string, requestId: string, status: DeliveryOrder['status'] = STATUS.paused): DeliveryOrder {
  const now = '2026-12-21T00:00:00.000Z';
  return {
    id, repo: repoRoot, base: 'a'.repeat(40), createdAt: now, updatedAt: now, requestId,
    title: 'Initial title', goal: 'goal', acceptance: ['accept'],
    checks: [{ name: 'unit', command: 'echo ok', timeoutMs: 120000 }],
    concurrency: 1, planVersion: 1, version: 1, status, tasks: [], plans: [],
  };
}

type OrderRow = {
  scope_id: string;
  id: string;
  request_id: string;
  status: string;
  version: number;
  updated_at: string;
  payload_json: string;
};

function malformedOrder(error: unknown, marker = 'delivery-row-marker'): boolean {
  assert.ok(error instanceof AppError);
  if (!(error instanceof AppError)) return false;
  assert.equal(error.appCode, 'internal');
  assert.equal(error.effect, 'none');
  assert.equal(error.retryable, false);
  assert.equal(error.message, 'Malformed persisted delivery order');
  assert.equal(error.message.includes(marker), false);
  return true;
}

test('SQLite delivery reads reject malformed order payload rows without leaking details or discarding neighboring rows', () => {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-delivery-row-shaped-'));
  const storage = StorageRuntime.open({ home });
  try {
    const root = join(home, 'project');
    const repository = new SqliteDeliveryRepository(storage.database, storage.metadata, root, join(home, 'deliveries', 'scope'), root);
    const order = orderAt(root, 'order-one', 'request-one');
    repository.add(order);
    repository.add(orderAt(root, 'order-two', 'request-two', STATUS.draft));
    const scopeId = storage.database.get<{ scope_id: string }>('SELECT scope_id FROM delivery_orders WHERE id=?', 'order-one')!.scope_id;
    const original = storage.database.get<OrderRow>('SELECT * FROM delivery_orders WHERE scope_id=? AND id=?', scopeId, 'order-one')!;
    const payload = JSON.parse(original.payload_json) as DeliveryOrder;
    const sequenceBefore = repository.sequence();
    const outboxBefore = Number(storage.database.get<{ count: number }>('SELECT count(*) AS count FROM outbox')!.count);
    const changeRow = (sql: string, ...params: Array<string | number | null>): void => { storage.database.run(sql, ...params); };
    const setPayload = (value: unknown): void => { changeRow('UPDATE delivery_orders SET payload_json=? WHERE scope_id=? AND id=?', typeof value === 'string' ? value : JSON.stringify(value), scopeId, 'order-one'); };
    const without = (key: keyof DeliveryOrder): Record<string, unknown> => {
      const copy: Record<string, unknown> = { ...payload };
      delete copy[key];
      return copy;
    };
    const marker = 'delivery-row-marker';
    const malformedPayloads: readonly [string, string][] = [
      ['truncated JSON', `{"id":"order-one","secret":"${marker}"`],
      ['trailing JSON garbage', original.payload_json + ' trailing'],
      ['JSON null', 'null'],
      ['JSON array', '[]'],
      ['JSON string', JSON.stringify(marker)],
      ['blank title', JSON.stringify({ ...payload, title: ' \t\n ' })],
      ['unknown status', JSON.stringify({ ...payload, status: 'invented' })],
      ['negative version', JSON.stringify({ ...payload, version: -1 })],
      ['unsafe version', JSON.stringify({ ...payload, version: Number.MAX_SAFE_INTEGER + 1 })],
      ['missing checks', JSON.stringify(without('checks'))],
      ['missing tasks', JSON.stringify(without('tasks'))],
      ['null plans', JSON.stringify({ ...payload, plans: null })],
      ['extra fake secret', JSON.stringify({ ...payload, status: 'invented', secret: marker })],
    ];
    for (const [label, text] of malformedPayloads) {
      setPayload(text);
      assert.throws(() => repository.list(), (error: unknown) => malformedOrder(error, marker), label);
      assert.throws(() => repository.get('order-one'), (error: unknown) => malformedOrder(error, marker), label);
      assert.throws(() => repository.add(order), (error: unknown) => malformedOrder(error, marker), `${label} duplicate add`);
      let callbackRuns = 0;
      assert.throws(() => repository.commandChange('order-one', () => { callbackRuns += 1; }, {
        expectedVersion: 1, idempotencyKey: `edit-${label}`, intent: { title: 'next' },
      }), (error: unknown) => malformedOrder(error, marker), `${label} command`);
      assert.equal(callbackRuns, 0, `${label} must reject before invoking the mutation callback`);
      assert.deepEqual({ ...storage.database.get<OrderRow>('SELECT * FROM delivery_orders WHERE scope_id=? AND id=?', scopeId, 'order-one')! }, { ...original, payload_json: text });
      assert.equal(Number(storage.database.get<{ count: number }>('SELECT count(*) AS count FROM outbox')!.count), outboxBefore, label);
      assert.equal(repository.sequence(), sequenceBefore, label);
      assert.equal(storage.database.get<{ count: number }>('SELECT count(*) AS count FROM workspace_kv')!.count, 0, label);
    }
    // Unknown optional metadata on an otherwise valid payload stays readable; the row still round-trips.
    const withExtra = { ...payload, extra: 'ignored-field' };
    setPayload(withExtra);
    assert.equal(repository.get('order-one').id, 'order-one');
    assert.equal(repository.list().length, 2);
    assert.equal(repository.add(order).id, 'order-one');
    assert.equal(repository.get('order-two').title, 'Initial title');
    // Restoring the row restores normal writes; rejected reads do not poison the repository.
    setPayload(original.payload_json);
    const changed = repository.change('order-one', (draft) => { draft.title = 'Updated after recovery'; });
    assert.equal(changed.version, 2);
    assert.equal(changed.title, 'Updated after recovery');
    assert.equal(repository.get('order-one').title, 'Updated after recovery');
    assert.equal(repository.list().length, 2);
  } finally {
    storage.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('SQLite delivery row index columns must agree with the validated payload snapshot', () => {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-delivery-row-columns-'));
  const storage = StorageRuntime.open({ home });
  try {
    const root = join(home, 'project');
    const repository = new SqliteDeliveryRepository(storage.database, storage.metadata, root, join(home, 'deliveries', 'scope'), root);
    const order = orderAt(root, 'order-one', 'request-one');
    repository.add(order);
    const original = storage.database.get<OrderRow>('SELECT * FROM delivery_orders WHERE id=?', 'order-one')!;
    const sequenceBefore = repository.sequence();
    const outboxBefore = Number(storage.database.get<{ count: number }>('SELECT count(*) AS count FROM outbox')!.count);
    const mutations: readonly [string, string, string | number][] = [
      ['id', 'UPDATE delivery_orders SET id=? WHERE id=?', 'order-renamed'],
      ['requestId', 'UPDATE delivery_orders SET request_id=? WHERE id=?', 'request-renamed'],
      ['status', 'UPDATE delivery_orders SET status=? WHERE id=?', STATUS.draft],
      ['version', 'UPDATE delivery_orders SET version=? WHERE id=?', 2],
      ['updatedAt', 'UPDATE delivery_orders SET updated_at=? WHERE id=?', '2026-12-22T00:00:00.000Z'],
    ];
    for (const [label, sql, value] of mutations) {
      storage.database.run(sql, value, 'order-one');
      assert.throws(() => repository.list(), (error: unknown) => malformedOrder(error), `${label} list`);
      const lookupId = label === 'id' ? 'order-renamed' : 'order-one';
      assert.throws(() => repository.get(lookupId), (error: unknown) => malformedOrder(error), `${label} get`);
      let callbackRuns = 0;
      assert.throws(() => repository.change(lookupId, () => { callbackRuns += 1; }), (error: unknown) => malformedOrder(error), `${label} change`);
      assert.equal(callbackRuns, 0, `${label} must reject before invoking the mutation callback`);
      assert.equal(Number(storage.database.get<{ count: number }>('SELECT count(*) AS count FROM outbox')!.count), outboxBefore, label);
      assert.equal(repository.sequence(), sequenceBefore, label);
      storage.database.run('DELETE FROM delivery_orders');
      storage.database.run('INSERT INTO delivery_orders(scope_id,id,request_id,status,version,updated_at,payload_json) VALUES(?,?,?,?,?,?,?)',
        original.scope_id, original.id, original.request_id, original.status, original.version, original.updated_at, original.payload_json);
    }
    assert.deepEqual(repository.get('order-one'), order);
    assert.equal(repository.list().length, 1);
    assert.equal(repository.add(order).id, 'order-one');
    assert.equal(repository.change('order-one', (draft) => { draft.title = 'Still writable'; }).title, 'Still writable');
  } finally {
    storage.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('SQLite legacy delivery import rejects malformed JSON or shapes with a bounded error, retains evidence and can import a corrected file', () => {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-delivery-legacy-import-row-'));
  const storage = StorageRuntime.open({ home });
  try {
    const root = join(home, 'project');
    const dir = join(home, 'deliveries', 'scope');
    mkdirSync(root, { recursive: true });
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'orders.json');
    const marker = 'legacy-delivery-import-marker';
    const order = orderAt(root, 'legacy-one', 'legacy-request');
    for (const badBytes of [`{"schema":1,"sequence":0,"orders":[{"id":"legacy-one","secret":"${marker}"`, JSON.stringify({ schema: 1, sequence: 0, orders: [{ ...order, title: ' ' }] })]) {
      writeFileSync(file, badBytes);
      assert.throws(() => new SqliteDeliveryRepository(storage.database, storage.metadata, root, dir, root), (error: unknown) => malformedOrder(error, marker));
      assert.equal(readFileSync(file, 'utf8'), badBytes, 'failed import must preserve legacy file bytes');
      for (const table of ['delivery_scopes', 'delivery_orders', 'outbox', 'legacy_imports']) {
        assert.equal(Number(storage.database.get<{ count: number }>(`SELECT count(*) AS count FROM ${table}`)!.count), 0, `${table} must remain unchanged`);
      }
    }
    const validBytes = JSON.stringify({ schema: 1, sequence: 0, orders: [order] });
    writeFileSync(file, validBytes);
    const repository = new SqliteDeliveryRepository(storage.database, storage.metadata, root, dir, root);
    assert.deepEqual(repository.list(), [order]);
    assert.equal(readFileSync(file, 'utf8'), validBytes);
    assert.equal(repository.sequence(), 1);
  } finally {
    storage.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

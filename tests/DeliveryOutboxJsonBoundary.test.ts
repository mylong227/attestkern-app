import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { NOTIFY } from '@attestkern/app-contracts';
import { DeliveryOutboxPublisher } from '../src/apps/server/collaboration/DeliveryOutboxPublisher.ts';
import { StorageRuntime } from '../src/apps/server/storage/StorageRuntime.ts';

type OutboxRow = {
  readonly seq: number;
  readonly payload_json: string;
  readonly attempts: number;
  readonly last_error: string | null;
  readonly published_at: string | null;
};

test('malformed delivery outbox JSON records a fixed retry error, keeps raw payload and blocks later rows until repaired', () => {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-delivery-outbox-json-'));
  const storage = StorageRuntime.open({ home });
  try {
    const db = storage.database;
    const received: Array<{ event: string; params: Record<string, unknown> }> = [];
    const publisher = new DeliveryOutboxPublisher(db);
    publisher.bind((event, params) => { received.push({ event, params }); });
    const insert = (payload: string, aggregate = 'delivery'): number => {
      db.run(
        `INSERT INTO outbox(event_type,aggregate_type,aggregate_id,payload_json,created_at)
         VALUES(?,?,?,?,?)`,
        'delivery.order.changed', aggregate, 'scope:order-one', payload, '2026-12-22T00:00:00.000Z',
      );
      return Number(db.get<{ seq: number }>('SELECT max(seq) AS seq FROM outbox')!.seq);
    };
    const row = (seq: number): OutboxRow => ({ ...db.get<OutboxRow>('SELECT seq,payload_json,attempts,last_error,published_at FROM outbox WHERE seq=?', seq)! });
    const fixedError = 'Malformed delivery outbox payload';
    const malformed = [
      'not-json-outbox-sec',
      '{"repo":"outbox-sec"',
      '{"repo":"/repo","orderId":"order-one","sequence":1} trailing-outbox-sec',
      '"outbox-sec\\q"',
      '\ufeff{"repo":"/repo","orderId":"order-one","sequence":1}',
    ];
    for (const payload of malformed) {
      db.run('DELETE FROM outbox');
      received.length = 0;
      const first = insert(JSON.stringify({ repo: '/repo', orderId: 'order-one', sequence: 1 }));
      const bad = insert(payload);
      const later = insert(JSON.stringify({ repo: '/repo', orderId: 'order-three', sequence: 3 }));
      assert.equal(publisher.flush(1), 1, 'a valid earlier row in the batch is still delivered');
      assert.equal(received.length, 1);
      assert.equal(received[0]!.event, NOTIFY.delivery.changed);
      assert.deepEqual({ ...received[0]!.params }, {
        repo: '/repo', orderId: 'order-one', sequence: 1, outboxSeq: first,
      });
      assert.equal(publisher.flush(), 0, 'a malformed row stops the batch without throwing');
      const failed = row(bad);
      assert.equal(failed.published_at, null);
      assert.equal(failed.attempts, 1);
      assert.equal(failed.payload_json, payload, 'diagnostic failure must preserve raw persisted payload as evidence');
      assert.equal(failed.last_error, fixedError, 'no raw parser text or input fragment may enter the durable error');
      assert.equal(/outbox-sec|Unexpected|position|escape|JSON|token/iu.test(String(failed.last_error)), false);
      assert.equal(received.length, 1, 'the malformed payload must not reach the notifier');
      const following = row(later);
      assert.equal(following.published_at, null, 'later rows preserve order behind the failed row');
      assert.equal(following.attempts, 0);
      assert.equal(following.last_error, null);
      assert.equal(publisher.flush(), 0);
      assert.equal(row(bad).attempts, 2, 'repeated flush keeps the failed row pending and counts bounded retries');
      assert.equal(row(bad).last_error, fixedError);
      assert.equal(row(later).published_at, null);
      // Once the stored payload is repaired, the original pending row resumes delivery in sequence.
      const repaired = JSON.stringify({ repo: '/repo', orderId: 'order-one', sequence: 1 });
      db.run('UPDATE outbox SET payload_json=? WHERE seq=?', repaired, bad);
      assert.equal(publisher.flush(), 2);
      assert.deepEqual(received.map((item) => item.params['outboxSeq']), [first, bad, later]);
      assert.deepEqual({ ...row(bad) }, {
        seq: bad, payload_json: repaired, attempts: 2, last_error: null, published_at: row(bad).published_at,
      });
      assert.notEqual(row(bad).published_at, null);
      assert.notEqual(row(later).published_at, null);
    }
  } finally {
    storage.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('delivery outbox keeps typed coordinate rejections and only exposes the three event coordinates plus sequence', () => {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-delivery-outbox-shape-'));
  const storage = StorageRuntime.open({ home });
  try {
    const db = storage.database;
    const received: Array<{ event: string; params: Record<string, unknown> }> = [];
    const publisher = new DeliveryOutboxPublisher(db);
    publisher.bind((event, params) => { received.push({ event, params }); });
    const insert = (payload: string): number => {
      db.run(
        `INSERT INTO outbox(event_type,aggregate_type,aggregate_id,payload_json,created_at)
         VALUES(?,?,?,?,?)`,
        'delivery.order.changed', 'delivery', 'scope:order-one', payload, '2026-12-22T00:00:00.000Z',
      );
      return Number(db.get<{ seq: number }>('SELECT max(seq) AS seq FROM outbox')!.seq);
    };
    const invalid: readonly unknown[] = [
      null, [], 'text', 7,
      { repo: '/repo', orderId: 'o1' },
      { repo: '/repo', sequence: 1 },
      { orderId: 'o1', sequence: 1 },
      { repo: 123, orderId: 'o1', sequence: 1 },
      { repo: '/repo', orderId: null, sequence: 1 },
      { repo: '/repo', orderId: 'o1', sequence: '1' },
      { repo: '/repo', orderId: 'o1', sequence: 1.5 },
      { repo: '/repo', orderId: 'o1', sequence: Number.MAX_SAFE_INTEGER + 1 },
    ];
    for (const value of invalid) {
      db.run('DELETE FROM outbox');
      received.length = 0;
      const payload = JSON.stringify(value);
      const seq = insert(payload);
      assert.equal(publisher.flush(), 0, payload);
      assert.equal(received.length, 0, payload);
      const stored = { ...db.get<OutboxRow>('SELECT seq,payload_json,attempts,last_error,published_at FROM outbox WHERE seq=?', seq)! };
      assert.equal(stored.last_error, 'Malformed delivery outbox payload', payload);
      assert.equal(stored.attempts, 1, payload);
      assert.equal(stored.published_at, null, payload);
      assert.equal(stored.payload_json, payload, payload);
    }
    db.run('DELETE FROM outbox');
    received.length = 0;
    const valid = insert(JSON.stringify({
      repo: '/repo', orderId: 'order-one', sequence: 5, internalToken: 'not-for-transport', extra: 'ignored',
    }));
    assert.equal(publisher.flush(), 1);
    assert.equal(received.length, 1);
    assert.equal(received[0]!.event, NOTIFY.delivery.changed);
    assert.deepEqual({ ...received[0]!.params }, {
      repo: '/repo', orderId: 'order-one', sequence: 5, outboxSeq: valid,
    });
    const published = { ...db.get<OutboxRow>('SELECT seq,payload_json,attempts,last_error,published_at FROM outbox WHERE seq=?', valid)! };
    assert.notEqual(published.published_at, null);
    assert.equal(published.last_error, null);
    assert.equal(published.attempts, 0);
    // Failed transport is still retryable without rolling back or rewriting the stored payload.
    db.run('DELETE FROM outbox');
    received.length = 0;
    const transportPayload = JSON.stringify({ repo: '/repo', orderId: 'order-two', sequence: 6 });
    const transportSeq = insert(transportPayload);
    let available = false;
    publisher.bind((event, params) => {
      if (!available) throw new Error('controlled transport failure');
      received.push({ event: String(event), params: { ...params } });
    });
    assert.equal(publisher.flush(), 0);
    const pending = { ...db.get<OutboxRow>('SELECT seq,payload_json,attempts,last_error,published_at FROM outbox WHERE seq=?', transportSeq)! };
    assert.equal(pending.attempts, 1);
    assert.equal(pending.published_at, null);
    assert.equal(pending.last_error, 'controlled transport failure');
    assert.equal(pending.payload_json, transportPayload);
    available = true;
    assert.equal(publisher.flush(), 1);
    assert.deepEqual(received.map((item) => item.params['orderId']), ['order-two']);
    assert.equal(db.get<OutboxRow>('SELECT last_error FROM outbox WHERE seq=?', transportSeq)!.last_error, null);
  } finally {
    storage.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

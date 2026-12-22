import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { STATUS } from '@attestkern/app-contracts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { DeliveryRepository } from '../src/apps/server/services/delivery/DeliveryRepository.ts';
import type { DeliveryOrder } from '../src/types/delivery/DeliveryOrder.ts';

function orderAt(repoRoot: string, id: string, requestId: string): DeliveryOrder {
  const now = '2026-12-21T00:00:00.000Z';
  return {
    id, repo: repoRoot, base: 'a'.repeat(40), createdAt: now, updatedAt: now, requestId,
    title: 'Initial title', goal: 'goal', acceptance: ['accept'],
    checks: [{ name: 'unit', command: 'echo ok', timeoutMs: 120000 }],
    concurrency: 1, planVersion: 1, version: 1, status: STATUS.paused, tasks: [], plans: [],
  };
}

function malformedLedger(error: unknown, marker = 'ledger-secret-marker'): boolean {
  assert.ok(error instanceof AppError, `expected structured AppError, got ${String(error)}`);
  if (!(error instanceof AppError)) return false;
  assert.equal(error.appCode, 'internal');
  // Legacy snapshots may already have produced external effects before being saved.
  assert.equal(error.effect, 'possible');
  assert.equal(error.retryable, false);
  assert.equal(error.message, 'Malformed persisted delivery ledger');
  assert.equal(error.message.includes(marker), false);
  assert.equal(/Unexpected|position|JSON|escape|token/iu.test(error.message), false);
  return true;
}

test('legacy delivery repository rejects corrupted snapshot JSON without leaking parser text, overwriting primary evidence, or running commands', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-legacy-ledger-json-'));
  try {
    const dir = join(root, 'data');
    const repo = new DeliveryRepository(dir);
    const order = orderAt(join(root, 'repo'), 'order-one', 'request-one');
    repo.add(order);
    repo.close();
    const fixture = new DeliveryRepository(dir);
    try {
      const committed = fixture.commandChange('order-one', (draft) => { draft.title = 'Approved update'; }, {
        expectedVersion: 1, idempotencyKey: 'edit-1', intent: { title: 'Approved update' },
      });
      assert.equal(committed.version, 2);
    } finally {
      fixture.close();
    }
    const file = join(dir, 'orders.json');
    const baseline = readFileSync(file, 'utf8');
    const marker = 'ledger-secret-marker';
    const malformed = [
      `not-json-${marker}`,
      `{"schema":1,"secret":"${marker}"`,
      `${baseline} ${marker}`,
      `"${marker}\\q"`,
      `\ufeff${baseline}`,
      `[${marker},]`,
    ];
    // No valid backup is available in this scenario, so the primary must be rejected as-is.
    rmSync(`${file}.bak`, { force: true });
    for (const raw of malformed) {
      writeFileSync(file, raw, 'utf8');
      assert.throws(() => new DeliveryRepository(dir), (error: unknown) => malformedLedger(error, marker), raw.slice(0, 30));
      assert.equal(readFileSync(file, 'utf8'), raw, 'corrupt primary bytes must survive rejected construction');
      assert.equal(readdirSync(dir).some((name) => name.startsWith('orders.json.corrupt-')), false, 'a rejected primary is not quarantined');
    }
    // A held repository refreshes from disk on read and refuses both commands and adds
    // before calling mutation callbacks or writing the corrupt primary.
    writeFileSync(file, baseline, 'utf8');
    const held = new DeliveryRepository(dir);
    try {
      assert.equal(held.get('order-one').title, 'Approved update');
      for (const raw of malformed) {
        writeFileSync(file, raw, 'utf8');
        assert.throws(() => held.list(), (error: unknown) => malformedLedger(error, marker));
        assert.throws(() => held.get('order-one'), (error: unknown) => malformedLedger(error, marker));
        let calls = 0;
        assert.throws(() => held.commandChange('order-one', () => { calls += 1; }, {
          expectedVersion: 2, idempotencyKey: 'edit-2', intent: { title: 'must not apply' },
        }), (error: unknown) => malformedLedger(error, marker));
        assert.throws(() => held.change('order-one', () => { calls += 1; }), (error: unknown) => malformedLedger(error, marker));
        assert.throws(() => held.add({ ...order, id: 'order-two', requestId: 'request-two' }), (error: unknown) => malformedLedger(error, marker));
        assert.equal(calls, 0, 'no mutation callback runs for corrupt persisted JSON');
        assert.equal(readFileSync(file, 'utf8'), raw, 'held-writer refresh preserves corrupt bytes');
      }
      // Restored valid bytes make the same held repository usable again.
      writeFileSync(file, baseline, 'utf8');
      assert.equal(held.get('order-one').title, 'Approved update');
      const duplicate = held.add(order);
      assert.equal(duplicate.id, 'order-one', 'same requestId still replays the existing order');
      assert.equal(duplicate.title, 'Approved update');
      assert.equal(duplicate.version, 2);
      assert.equal(held.change('order-one', (draft) => { draft.title = 'After recovery'; }).title, 'After recovery');
      assert.equal(held.get('order-one').version, 3);
    } finally {
      held.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('corrupt JSON in primary or backup never replaces good evidence; only a valid backup recovers the ledger', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-legacy-ledger-backup-json-'));
  try {
    const marker = 'ledger-backup-secret-marker';
    const primaryBad = `{"schema":1,"secret":"${marker}"`;
    const backupBad = `${JSON.stringify({ schema: 1, sequence: 0, orders: [] })} ${marker}`;
    const failing = join(root, 'both-bad');
    const repo = new DeliveryRepository(failing);
    repo.add(orderAt(join(root, 'repo'), 'order-one', 'request-one'));
    repo.close();
    const file = join(failing, 'orders.json');
    writeFileSync(file, primaryBad, 'utf8');
    writeFileSync(`${file}.bak`, backupBad, 'utf8');
    assert.throws(() => new DeliveryRepository(failing), (error: unknown) => malformedLedger(error, marker));
    assert.equal(readFileSync(file, 'utf8'), primaryBad, 'neither backup failure nor rejection rewrites the primary');
    assert.equal(readFileSync(`${file}.bak`, 'utf8'), backupBad, 'malformed backup retains its bytes');
    assert.equal(readdirSync(failing).some((name) => name.startsWith('orders.json.corrupt-')), false);
    // Recovery uses only a validated backup snapshot and keeps both original evidence files.
    const recoveredDir = join(root, 'valid-backup');
    const original = new DeliveryRepository(recoveredDir);
    original.add(orderAt(join(root, 'repo'), 'order-one', 'request-one'));
    const committed = original.commandChange('order-one', (draft) => { draft.title = 'Approved update'; }, {
      expectedVersion: 1, idempotencyKey: 'edit-1', intent: { title: 'Approved update' },
    });
    original.close();
    const recoveredFile = join(recoveredDir, 'orders.json');
    const goodBackup = readFileSync(recoveredFile, 'utf8');
    writeFileSync(`${recoveredFile}.bak`, goodBackup, 'utf8');
    writeFileSync(recoveredFile, primaryBad, 'utf8');
    const recovered = new DeliveryRepository(recoveredDir);
    try {
      assert.deepEqual(recovered.get('order-one'), committed);
      assert.equal(existsSync(recoveredFile), false, 'quarantined primary is moved out of the active path');
      const quarantined = readdirSync(recoveredDir).filter((name) => name.startsWith('orders.json.corrupt-'));
      assert.equal(quarantined.length, 1);
      assert.equal(readFileSync(join(recoveredDir, quarantined[0]!), 'utf8'), primaryBad);
      assert.equal(readFileSync(`${recoveredFile}.bak`, 'utf8'), goodBackup);
      const replay = recovered.commandChange('order-one', () => { throw new Error('callback must not run'); }, {
        expectedVersion: 1, idempotencyKey: 'edit-1', intent: { title: 'Approved update' },
      });
      assert.deepEqual(replay, committed);
      assert.equal(recovered.add(orderAt(join(root, 'repo'), 'order-two', 'request-two')).id, 'order-two');
    } finally {
      recovered.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

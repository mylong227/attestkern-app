import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { STATUS } from '@attestkern/app-contracts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { DeliveryRepository } from '../src/apps/server/services/delivery/DeliveryRepository.ts';
import type { DeliveryOrder } from '../src/types/delivery/DeliveryOrder.ts';

function fixture(root: string): { readonly dir: string; readonly file: string; readonly original: DeliveryOrder } {
  const dir = join(root, 'data');
  const now = '2026-12-23T00:00:00.000Z';
  const original: DeliveryOrder = {
    id: 'order-one', repo: join(root, 'repo'), base: 'a'.repeat(40), createdAt: now, updatedAt: now,
    requestId: 'request-one', title: 'Initial', goal: 'goal', acceptance: ['ok'],
    checks: [{ name: 'unit', command: 'echo ok', timeoutMs: 120000 }],
    concurrency: 1, planVersion: 1, version: 1, status: STATUS.paused, tasks: [], plans: [],
  };
  const repo = new DeliveryRepository(dir);
  try { repo.add(original); } finally { repo.close(); }
  return { dir, file: join(dir, 'orders.json'), original };
}

function corruptLedger(error: unknown, marker: string): boolean {
  assert.ok(error instanceof AppError);
  if (!(error instanceof AppError)) return false;
  assert.equal(error.appCode, 'internal');
  assert.equal(error.effect, 'none');
  assert.equal(error.retryable, false);
  assert.ok(
    error.message === 'Malformed persisted delivery ledger' ||
      error.message === '交付台账损坏或版本不支持，已保留原文件',
    `got an existing internal corruption message: ${error.message}`,
  );
  assert.equal(error.message.includes(marker), false);
  assert.equal(/必须|验收|验证|并发|需要对象/u.test(error.message), false, 'stored-shape validation text is not a command diagnosis');
  return true;
}

test('legacy snapshots with rejected stored shapes report ledger corruption and leave evidence unchanged', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-delivery-shape-errors-'));
  try {
    const { dir, file, original } = fixture(root);
    const baseline = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const baselineBytes = readFileSync(file, 'utf8');
    const marker = 'shape-secret-marker';
    const variants: readonly [string, unknown][] = [
      ['root-null', null],
      ['root-array', []],
      ['orders-null', { ...baseline, orders: null }],
      ['orders-object', { ...baseline, orders: {} }],
      ['negative-sequence', { ...baseline, sequence: -1 }],
      ['order-null', { ...baseline, orders: [null] }],
      ['order-array', { ...baseline, orders: [[]] }],
      ['order-empty', { ...baseline, orders: [{}] }],
      ['invalid-id', { ...baseline, orders: [{ ...original, id: 'bad id' }] }],
      ['blank-check-name', { ...baseline, orders: [{ ...original, checks: [{ name: '   ', command: 'echo ok', timeoutMs: 1000 }] }] }],
      ['empty-checks', { ...baseline, orders: [{ ...original, checks: [] }] }],
      ['zero-concurrency', { ...baseline, orders: [{ ...original, concurrency: 0 }] }],
      ['task-null', { ...baseline, orders: [{ ...original, tasks: [null] }] }],
      ['plan-null', { ...baseline, orders: [{ ...original, plans: [null] }] }],
      ['rejected-id-with-marker', { ...baseline, orders: [{ ...original, id: `${marker}!` }], secret: marker }],
    ];
    rmSync(`${file}.bak`, { force: true });
    for (const [label, shape] of variants) {
      const corruptBytes = JSON.stringify(shape);
      writeFileSync(file, corruptBytes, 'utf8');
      assert.throws(() => new DeliveryRepository(dir), (error: unknown) => corruptLedger(error, marker), label);
      assert.equal(readFileSync(file, 'utf8'), corruptBytes, `${label} primary bytes remain intact`);
      assert.equal(existsSync(`${file}.bak`), false);
      assert.equal(readdirSync(dir).some((name) => name.startsWith('orders.json.corrupt-')), false, `${label} is not quarantined without a usable backup`);
    }
    // Commands and reads on a live repository also reject a stored-shape mutation before invoking callbacks.
    writeFileSync(file, baselineBytes, 'utf8');
    const held = new DeliveryRepository(dir);
    try {
      assert.equal(held.get('order-one').id, 'order-one');
      writeFileSync(file, JSON.stringify({ ...baseline, orders: [null] }), 'utf8');
      let called = false;
      assert.throws(() => held.commandChange('order-one', () => { called = true; }, { expectedVersion: 1 }), (error: unknown) => corruptLedger(error, marker));
      assert.equal(called, false, 'mutation callback is never called on rejected on-disk shape');
    } finally {
      held.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('a rejected primary shape uses a valid backup without losing its evidence and malformed receipts keep their own contract', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-delivery-shape-backup-'));
  try {
    const { dir, file, original } = fixture(root);
    const baseline = readFileSync(file, 'utf8');
    const badShape = JSON.stringify({ schema: 1, sequence: -10, orders: [{ ...original, checks: [] }] });
    writeFileSync(`${file}.bak`, baseline, 'utf8');
    writeFileSync(file, badShape, 'utf8');
    const recovered = new DeliveryRepository(dir);
    try {
      assert.deepEqual(recovered.get('order-one'), original);
      assert.equal(existsSync(file), false);
      const quarantined = readdirSync(dir).filter((name) => name.startsWith('orders.json.corrupt-'));
      assert.equal(quarantined.length, 1);
      assert.equal(readFileSync(join(dir, quarantined[0]!), 'utf8'), badShape);
      assert.equal(readFileSync(`${file}.bak`, 'utf8'), baseline);
    } finally {
      recovered.close();
    }
    // A valid primary plus specifically malformed replay records remains a structured parse failure.
    const { dir: receiptDir, file: persisted, original: seedOrder } = fixture(join(root, 'receipt-case'));
    const seed = new DeliveryRepository(receiptDir);
    try {
      seed.commandChange('order-one', (draft) => { draft.title = 'Updated'; }, {
        expectedVersion: 1, idempotencyKey: 'edit-1', intent: { title: 'Updated' },
      });
    } finally {
      seed.close();
    }
    assert.equal(seedOrder.id, 'order-one');
    const raw = JSON.parse(readFileSync(persisted, 'utf8')) as Record<string, unknown>;
    const corruptReceipts = JSON.stringify({ ...raw, commands: [null] });
    rmSync(`${persisted}.bak`, { force: true });
    writeFileSync(persisted, corruptReceipts, 'utf8');
    assert.throws(() => new DeliveryRepository(receiptDir), (error: unknown) => {
      assert.ok(error instanceof AppError);
      if (!(error instanceof AppError)) return false;
      assert.equal(error.appCode, 'internal');
      assert.equal(error.effect, 'none');
      assert.equal(error.message, 'Malformed delivery command receipts');
      return true;
    });
    assert.equal(readFileSync(persisted, 'utf8'), corruptReceipts);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

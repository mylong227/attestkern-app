import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { STATUS } from '@attestkern/app-contracts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { DeliveryRepository } from '../src/apps/server/services/delivery/DeliveryRepository.ts';
import { SqliteDeliveryRepository } from '../src/apps/server/services/delivery/SqliteDeliveryRepository.ts';
import { StorageRuntime } from '../src/apps/server/storage/StorageRuntime.ts';
import type { DeliveryOrder } from '../src/types/delivery/DeliveryOrder.ts';

function orderAt(repoRoot: string, id: string, requestId: string): DeliveryOrder {
  const now = '2026-12-21T00:00:00.000Z';
  return {
    id, repo: repoRoot, base: 'a'.repeat(40), createdAt: now, requestId, title: 'Initial title', goal: 'goal',
    acceptance: ['accept'], checks: [{ name: 'unit', command: 'echo ok', timeoutMs: 120000 }],
    concurrency: 1, planVersion: 1, version: 1, updatedAt: now, status: STATUS.paused,
    tasks: [], plans: [],
  };
}

function internalReceiptError(error: unknown, secret = ''): boolean {
  assert.ok(error instanceof AppError);
  if (!(error instanceof AppError)) return false;
  assert.equal(error.appCode, 'internal');
  assert.equal(error.effect, 'none');
  assert.equal(error.retryable, false);
  assert.match(error.message, /Malformed delivery command receipts/u);
  if (secret !== '') assert.equal(error.message.includes(secret), false);
  return true;
}

interface LegacySnapshotWithReceipts {
  commands: Array<Record<string, unknown> & { response: Record<string, unknown> }>;
}

test('legacy delivery receipts reject malformed persisted replay responses and recover only from a valid backup', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-delivery-receipts-'));
  const fixture = (name: string) => {
    const dir = join(root, name);
    const repo = new DeliveryRepository(dir);
    const created = repo.add(orderAt(join(dir, 'repo'), 'o1', 'request-1'));
    assert.equal(created.version, 1);
    const committed = repo.commandChange('o1', (draft) => { draft.title = 'Approved update'; }, {
      expectedVersion: 1, idempotencyKey: 'edit-1', intent: { title: 'Approved update' },
    });
    // A valid durable receipt replays the committed snapshot without invoking the mutation callback.
    const replay = repo.commandChange('o1', () => { throw new Error('callback must not run'); }, {
      expectedVersion: 1, idempotencyKey: 'edit-1', intent: { title: 'Approved update' },
    });
    assert.deepEqual(replay, committed);
    repo.close();
    const file = join(dir, 'orders.json');
    const baseline = readFileSync(file, 'utf8');
    const original = JSON.parse(baseline) as LegacySnapshotWithReceipts;
    assert.equal(original.commands.length, 1);
    return { dir, file, baseline, original };
  };
  try {
    const variants: readonly [string, (copy: LegacySnapshotWithReceipts) => void][] = [
      ['null response', (copy) => { copy.commands[0]!.response = null as unknown as Record<string, unknown>; }],
      ['array response', (copy) => { copy.commands[0]!.response = [] as unknown as Record<string, unknown>; }],
      ['blank title', (copy) => { copy.commands[0]!.response['title'] = '   '; }],
      ['missing checks', (copy) => { delete copy.commands[0]!.response['checks']; }],
      ['unknown report secret', (copy) => { copy.commands[0]!.response = { secret: 'receipt-marker-91', status: 'invented' }; }],
      ['invalid digest', (copy) => { copy.commands[0]!.digest = 'not-a-digest'; }],
      ['empty key', (copy) => { copy.commands[0]!.key = ''; }],
      ['wrong response id', (copy) => { copy.commands[0]!.response['id'] = 'different-order'; }],
    ];
    for (const [index, [label, mutate]] of variants.entries()) {
      const { dir, file, original } = fixture(`variant-${String(index)}`);
      const copy = structuredClone(original);
      mutate(copy);
      const corruptBytes = JSON.stringify(copy);
      writeFileSync(file, corruptBytes);
      // With no valid backup the corrupt primary is rejected and its bytes survive.
      rmSync(`${file}.bak`, { force: true });
      assert.throws(() => new DeliveryRepository(dir), (error: unknown) => internalReceiptError(error, 'receipt-marker-91'), label);
      assert.equal(readFileSync(file, 'utf8'), corruptBytes, `${label} must preserve original bytes`);
    }
    // An open writer refreshes from disk and refuses corrupted receipts before it can replay or commit.
    const held = fixture('held-writer');
    rmSync(`${held.file}.bak`, { force: true });
    const reopen = new DeliveryRepository(held.dir);
    try {
      const corruptReplay = structuredClone(held.original);
      corruptReplay.commands[0]!.response['title'] = ' ';
      writeFileSync(held.file, JSON.stringify(corruptReplay));
      assert.throws(() => reopen.commandChange('o1', () => { throw new Error('must not run'); }, {
        expectedVersion: 1, idempotencyKey: 'edit-1', intent: { title: 'Approved update' },
      }), (error: unknown) => internalReceiptError(error));
      assert.equal(readFileSync(held.file, 'utf8'), JSON.stringify(corruptReplay));
    } finally {
      reopen.close();
    }
    // Receipt layout itself must be an array even before a key lookup can happen.
    const shape = fixture('invalid-layout');
    for (const badCommands of [{}, 'unexpected', 42, null]) {
      const corruptBytes = JSON.stringify({ ...shape.original, commands: badCommands });
      writeFileSync(shape.file, corruptBytes);
      rmSync(`${shape.file}.bak`, { force: true });
      assert.throws(() => new DeliveryRepository(shape.dir), (error: unknown) => internalReceiptError(error));
      assert.equal(readFileSync(shape.file, 'utf8'), corruptBytes);
    }
    // A malformed primary can use only a backup that also passes receipt validation.
    const backupCase = fixture('malformed-backup');
    const malformedBackup = structuredClone(backupCase.original);
    malformedBackup.commands[0]!.response['title'] = '';
    writeFileSync(backupCase.file, '{not-json');
    writeFileSync(`${backupCase.file}.bak`, JSON.stringify(malformedBackup));
    assert.throws(() => new DeliveryRepository(backupCase.dir), (error: unknown) => {
      // The primary JSON failure is the error reported by the existing fallback contract.
      assert.ok(error instanceof AppError);
      if (!(error instanceof AppError)) return false;
      assert.equal(error.appCode, 'internal');
      assert.equal(error.effect, 'possible');
      return true;
    });
    assert.equal(readFileSync(backupCase.file, 'utf8'), '{not-json');
    assert.equal(readFileSync(`${backupCase.file}.bak`, 'utf8'), JSON.stringify(malformedBackup));
    // Valid backup recovery remains available, quarantines the primary and preserves its receipt bytes as evidence.
    const recovery = fixture('valid-backup');
    writeFileSync(`${recovery.file}.bak`, recovery.baseline);
    const corruptPrimary = JSON.stringify({ ...recovery.original, commands: [{ ...recovery.original.commands[0], response: { forged: true } }] });
    writeFileSync(recovery.file, corruptPrimary);
    const recovered = new DeliveryRepository(recovery.dir);
    try {
      assert.equal(recovered.get('o1').title, 'Approved update');
      assert.equal(existsSync(recovery.file), false);
      const quarantined = readdirSync(recovery.dir).filter((name) => name.startsWith('orders.json.corrupt-'));
      assert.equal(quarantined.length, 1);
      assert.equal(readFileSync(join(recovery.dir, quarantined[0]!), 'utf8'), corruptPrimary);
      assert.equal(readFileSync(`${recovery.file}.bak`, 'utf8'), recovery.baseline);
      assert.equal(recovered.commandChange('o1', () => { throw new Error('callback must not run'); }, {
        expectedVersion: 1, idempotencyKey: 'edit-1', intent: { title: 'Approved update' },
      }).version, 2);
    } finally {
      recovered.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('SQLite delivery receipts reject corrupt replay JSON and responses without mutating committed state or outbox', () => {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-delivery-receipts-db-'));
  const storage = StorageRuntime.open({ home });
  try {
    const root = join(home, 'project');
    const repo = new SqliteDeliveryRepository(storage.database, storage.metadata, root, join(home, 'deliveries', 'scope'), root);
    repo.add(orderAt(root, 'o1', 'request-1'));
    const committed = repo.commandChange('o1', (draft) => { draft.title = 'Once'; }, {
      expectedVersion: 1, idempotencyKey: 'edit-1', intent: { title: 'Once' },
    });
    const key = storage.metadata.workspaceId(root);
    const receiptRow = () => storage.database.get<{ key: string; value_json: string }>(
      'SELECT key, value_json FROM workspace_kv WHERE workspace_id=? AND namespace=?', key, 'delivery_order_commands',
    );
    const row = receiptRow();
    assert.ok(row !== undefined);
    const receiptKey = row.key;
    const baseline = row.value_json;
    const parsed = JSON.parse(baseline) as { digest: string; response: DeliveryOrder };
    assert.equal(parsed.response.title, 'Once');
    const writeReceipt = (value: string) => storage.database.run(
      'UPDATE workspace_kv SET value_json=? WHERE workspace_id=? AND namespace=? AND key=?',
      value, key, 'delivery_order_commands', receiptKey,
    );
    const outboxCount = () => Number(storage.database.get<{ count: number }>(
      'SELECT COUNT(*) AS count FROM outbox',
    )?.count);
    const snapshot = () => JSON.stringify({
      order: repo.get('o1'), sequence: repo.sequence(), outbox: outboxCount(), receipt: receiptRow()?.value_json,
    });
    const variance: readonly [string, () => string][] = [
      ['truncated JSON', () => '{"digest":'],
      ['null record', () => 'null'],
      ['array record', () => '[]'],
      ['numeric digest', () => JSON.stringify({ ...parsed, digest: 42 })],
      ['malformed digest', () => JSON.stringify({ ...parsed, digest: 'short' })],
      ['unknown response secret', () => JSON.stringify({ ...parsed, response: { secret: 'receipt-marker-91', status: 'invented' } })],
      ['invalid response seed', () => JSON.stringify({ ...parsed, response: { ...parsed.response, title: ' ' } })],
      ['missing checks seed', () => { const invalid = structuredClone(parsed); delete (invalid.response as unknown as Record<string, unknown>)['checks']; return JSON.stringify(invalid); }],
      ['missing response', () => JSON.stringify({ digest: parsed.digest })],
    ];
    for (const [label, corrupt] of variance) {
      const corruptValue = corrupt();
      writeReceipt(corruptValue);
      const before = snapshot();
      let ran = 0;
      assert.throws(() => repo.commandChange('o1', () => { ran += 1; throw new Error('callback must not run'); }, {
        expectedVersion: 1, idempotencyKey: 'edit-1', intent: { title: 'Once' },
      }), (error: unknown) => internalReceiptError(error, 'receipt-marker-91'), label);
      assert.equal(ran, 0, label);
      assert.equal(snapshot(), before, `${label} must not change order, receipt, sequence or outbox`);
    }
    // Different valid intent still gives the stable idempotency conflict, with no callback or commit.
    writeReceipt(baseline);
    assert.throws(() => repo.commandChange('o1', () => { throw new Error('must not run'); }, {
      expectedVersion: 1, idempotencyKey: 'edit-1', intent: { title: 'Different' },
    }), (error: unknown) => error instanceof AppError && error.appCode === 'conflict' && error.effect === 'none');
    // A well-formed matching receipt still replays the original committed snapshot and never reruns the callback.
    const replay = repo.commandChange('o1', () => { throw new Error('callback must not run'); }, {
      expectedVersion: 1, idempotencyKey: 'edit-1', intent: { title: 'Once' },
    });
    assert.deepEqual(replay, committed);
    assert.equal(repo.sequence(), 2);
    assert.equal(outboxCount(), 2);
    repo.close();
  } finally {
    storage.close();
    rmSync(home, { recursive: true, force: true });
  }
});

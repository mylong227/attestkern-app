import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { SqliteDeliveryRepository } from '../src/apps/server/services/delivery/SqliteDeliveryRepository.ts';
import { DeliveryRepository } from '../src/apps/server/services/delivery/DeliveryRepository.ts';
import { StorageRuntime } from '../src/apps/server/storage/StorageRuntime.ts';
import { STATUS } from '@attestkern/app-contracts';
import { rmRfSync } from './helpers/RmRfSync.ts';

function order(id: string, requestId: string) {
  return {
    id, repo: '/project', base: 'a'.repeat(40), createdAt: '2026-01-01T00:00:00.000Z', requestId,
    title: 'Migration task', goal: 'preserve existing order', acceptance: ['keep the migrated order readable'],
    checks: [{ name: 'unit', command: 'npm test', timeoutMs: 120000 }], concurrency: 1,
    planVersion: 1, version: 1, updatedAt: '2026-01-01T00:00:00.000Z', status: STATUS.paused, tasks: [], plans: [],
  };
}

test('legacy delivery snapshot imports exactly once with digest evidence, then SQLite is sole writer', () => {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-delivery-import-'));
  try {
    const root = join(home, 'project');
    const directory = join(home, 'deliveries', 'scope');
    mkdirSync(root, { recursive: true });
    mkdirSync(directory, { recursive: true });
    const legacy = new DeliveryRepository(directory);
    const added = legacy.add(order('order-1', 'request-1'));
    legacy.close();
    const storage = StorageRuntime.open({ home });
    try {
      const repository = new SqliteDeliveryRepository(storage.database, storage.metadata, root, directory, root);
      assert.deepEqual(repository.get('order-1'), added);
      assert.equal(repository.sequence(), 1);
      repository.change('order-1', (current) => { current.title = 'Updated in SQLite'; });
      assert.equal(repository.list()[0]?.title, 'Updated in SQLite');
      assert.equal(repository.sequence(), 2);
      const imported = storage.database.get<{ imported_at: string }>(
        'SELECT imported_at FROM legacy_imports WHERE workspace_id=? AND source=?',
        storage.metadata.workspaceId(root), '.attestkern/orders.json',
      );
      assert.notEqual(imported, undefined);
      assert.equal(storage.database.all('SELECT seq FROM outbox').length, 2);
      assert.throws(() => repository.add(order('order-1', 'request-2')));
      assert.equal(repository.add(added).id, 'order-1');
      assert.equal(repository.list().length, 1);
      repository.close();
      assert.throws(() => repository.list());
    } finally {
      storage.close();
    }
  } finally {
    rmRfSync(home);
  }
});

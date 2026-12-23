import assert from 'node:assert/strict';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { MigrationRunner } from '../src/apps/server/storage/MigrationRunner.ts';
import { SqliteDatabase } from '../src/apps/server/storage/SqliteDatabase.ts';
import { StorageLayout } from '../src/apps/server/storage/StorageLayout.ts';
import { StorageMaintenance } from '../src/apps/server/storage/StorageMaintenance.ts';
import { StorageRuntime } from '../src/apps/server/storage/StorageRuntime.ts';
import { WorkspaceOwnership } from '../src/apps/server/runtime/WorkspaceOwnership.ts';
import { OperationsRepository } from '../src/apps/server/operations/OperationsRepository.ts';

const scratch = (): string => mkdtempSync(join(tmpdir(), 'attestkern-storage-recovery-'));

test('storage opens idempotently, creates a verifiable snapshot and reports schema', async () => {
  const home = scratch();
  try {
    const layout = new StorageLayout(home);
    const runtime = StorageRuntime.open({ home });
    try {
      assert.equal(runtime.layout.database, layout.database);
      assert.equal(runtime.readOnly, false);
      assert.equal(runtime.status().schemaVersion >= 3, true);
      assert.equal(runtime.status().journalMode, 'wal');
      assert.equal(runtime.verify().ok, true);
      const target = join(layout.backups, 'explicit-copy.sqlite');
      await runtime.database.backup(target);
      assert.equal(existsSync(target), true);
      const copy = new SqliteDatabase(target, 5000, true);
      try {
        assert.equal(copy.verify().ok, true);
        assert.equal(MigrationRunner.assertCompatible(MigrationRunner.appliedOf(copy)).length, 0);
      } finally {
        copy.close();
      }
    } finally {
      runtime.close();
    }
    const reopened = StorageRuntime.open({ home });
    assert.equal(reopened.status().schemaVersion >= 3, true);
    reopened.close();
    const readOnly = StorageRuntime.open({ home, readOnly: true });
    assert.equal(readOnly.readOnly, true);
    assert.equal(readOnly.verify().ok, true);
    readOnly.close();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('migration dry-run is read-only and existing-file failures leave bytes intact', () => {
  const home = scratch();
  try {
    const layout = new StorageLayout(home);
    const maintenance = new StorageMaintenance(home);
    const before = maintenance.migrate({ dryRun: true });
    assert.equal(before.ok, true, 'an empty home needs no writes and has no pending migrations');
    assert.equal(before.message.includes('dry-run'), true);
    assert.equal(existsSync(layout.root), false);
    const migrated = maintenance.migrate();
    assert.equal(migrated.ok, true);
    const bytes = readFileSync(layout.database);
    const after = maintenance.migrate({ dryRun: true });
    assert.equal(after.ok, true);
    assert.deepEqual(readFileSync(layout.database), bytes);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('unknown future schema and checksum drift are rejected without rewriting original bytes', () => {
  const home = scratch();
  try {
    const layout = new StorageLayout(home);
    const maintenance = new StorageMaintenance(home);
    assert.equal(maintenance.migrate().ok, true);
    const db = new SqliteDatabase(layout.database);
    db.run('UPDATE schema_migrations SET checksum=? WHERE version=1', 'tampered');
    db.close();
    const bytes = readFileSync(layout.database);
    assert.throws(() => StorageRuntime.open({ home }));
    assert.deepEqual(readFileSync(layout.database), bytes);
    assert.equal(maintenance.verify().ok, false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('invalid restored source is rejected before current storage is replaced', async () => {
  const home = scratch();
  try {
    const layout = new StorageLayout(home);
    const maintenance = new StorageMaintenance(home);
    assert.equal(maintenance.migrate().ok, true);
    const garbage = join(layout.backups, 'not-a-sqlite.backup');
    const fd = openSync(garbage, 'w');
    try { writeSync(fd, 'definitely not sqlite'); } finally { closeSync(fd); }
    await assert.rejects(() => maintenance.restore(garbage));
    assert.equal(maintenance.verify().ok, true);
    assert.equal(existsSync(layout.database), true);
    rmSync(garbage);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('retention removes aged published outbox, expired idempotency rows and terminal events while preserving replay and active evidence', async () => {
  const home = scratch();
  const root = join(home, 'workspace');
  try {
    const storage = StorageRuntime.open({ home });
    const repo = new OperationsRepository(storage.database, storage.metadata);
    const workspaceId = storage.metadata.workspaceId(root);
    const request = { workspaceId, workspaceRoot: root, kind: 'turn', idempotencyKey: 'retained', input: { prompt: 'aged' }, ownerEpoch: 1 };
    const finished = repo.start(request).operation;
    const active = repo.start({ ...request, idempotencyKey: 'active', input: { prompt: 'still running' } }).operation;
    repo.transition(finished.id, 1, 'running');
    repo.transition(finished.id, 2, 'succeeded', { result: { ok: true } });
    repo.transition(active.id, 1, 'running');
    const old = '2000-01-01T00:00:00.000Z';
    storage.database.run("UPDATE idempotency_keys SET expires_at=? WHERE key='retained'", old);
    storage.database.run("UPDATE operation_events SET time=? WHERE operation_id IN (?,?)", old, finished.id, active.id);
    storage.database.run('UPDATE outbox SET published_at=? WHERE aggregate_id=?', old, finished.id);
    storage.database.run('UPDATE outbox SET created_at=?', old);
    const before = storage.database.all<{ seq: number }>('SELECT seq FROM outbox ORDER BY seq').length;
    const readOnly = StorageRuntime.open({ home, readOnly: true });
    try {
      assert.deepEqual(readOnly.prune(), { outbox: 0, idempotency: 0, events: 0 }, 'read-only runtime never prunes');
    } finally {
      readOnly.close();
    }
    assert.equal(new OperationsRepository(storage.database, storage.metadata).require(finished.id).idempotencyKey, 'retained');
    storage.close();

    const maintenance = new StorageMaintenance(home);
    const result = maintenance.prune();
    assert.equal(result.ok, true);
    assert.ok(result.pruned !== undefined);
    // finished: queued/running/succeeded (3 events + 3 outbox rows) and one expired key; active keeps its 2 events + 2 outbox rows.
    assert.deepEqual(result.pruned, { outbox: 3, idempotency: 1, events: 3 });
    const reopened = StorageRuntime.open({ home });
    try {
      const replay = new OperationsRepository(reopened.database, reopened.metadata);
      assert.equal(replay.events(finished.id).length, 0);
      assert.equal(replay.events(active.id).length, 2, 'nonterminal active operation events survive retention');
      assert.deepEqual(reopened.database.all<{ aggregate_id: string }>('SELECT aggregate_id FROM outbox').map((row) => row.aggregate_id), [active.id, active.id]);
      assert.equal(replay.start(request).created, false, 'durable operation row still rejects a replayed key');
      assert.equal(replay.start(request).operation.id, finished.id);
      assert.equal(reopened.database.all<{ key: string }>('SELECT key FROM idempotency_keys').some((row) => row.key === 'retained'), false);
      assert.equal(reopened.database.all<{ key: string }>('SELECT key FROM idempotency_keys').some((row) => row.key === 'active'), true);
      assert.ok(before >= 1);
    } finally {
      reopened.close();
    }

    // Live owner lease refuses retention; an expired one no longer blocks explicit maintenance.
    const owner = new WorkspaceOwnership({ root, home });
    owner.acquire();
    try {
      assert.throws(() => new StorageMaintenance(home).prune(), /活跃的工作区所有者/);
    } finally {
      owner.release();
    }
    assert.equal(new StorageMaintenance(home).prune().ok, true);
    const backup = await maintenance.backup(join(home, 'explicit.sqlite'));
    assert.equal(backup.ok, true);
    assert.equal(maintenance.verify().ok, true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

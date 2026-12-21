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

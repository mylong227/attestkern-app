import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { MigrationRunner } from '../../src/apps/server/storage/MigrationRunner.ts';
import { SqliteDatabase } from '../../src/apps/server/storage/SqliteDatabase.ts';
import { StorageMaintenance } from '../../src/apps/server/storage/StorageMaintenance.ts';
import { StorageRuntime } from '../../src/apps/server/storage/StorageRuntime.ts';

export interface UpgradeReport {
  readonly ok: true;
  readonly seededSchemaVersion: number;
  readonly upgradedSchemaVersion: number;
  readonly migrationsApplied: number;
  readonly rollbackBackupVerified: boolean;
  readonly restoredStateVerified: boolean;
  readonly futureSchemaRejected: boolean;
  readonly dryRunLeftDatabaseUntouched: boolean;
}

/**
 * Real N-2 → N migration exercise through the existing public storage API:
 * seed the oldest unchanged SQL migration, upgrade with the app runtime, back up,
 * mutate, restore, and prove a future schema fails closed. Uses only a temporary home.
 */
export class UpgradeVerifier {
  public constructor(private readonly appRoot: string) {}

  public async verify(): Promise<UpgradeReport> {
    const migrations = MigrationRunner.list(join(this.appRoot, 'src/apps/server/storage/migrations'));
    if (migrations.length < 3) throw new Error(`UpgradeVerifier needs at least three SQL migrations; found ${String(migrations.length)}`);
    const oldest = migrations[0]!;
    const latest = migrations.at(-1)!;
      const home = mkdtempSync(join(tmpdir(), 'attestkern-upgrade-check-'));
    try {
      const workspace = join(home, 'workspace');
      mkdirSync(workspace, { recursive: true });
      const layout = new StorageMaintenance(home).layout;
      mkdirSync(dirname(layout.database), { recursive: true });
      const seed = new SqliteDatabase(layout.database);
      try {
        seed.transaction(() => {
          seed.exec(`CREATE TABLE schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            checksum TEXT NOT NULL,
            applied_at TEXT NOT NULL,
            execution_ms INTEGER NOT NULL
          ) STRICT`);
          seed.exec(oldest.sql);
          seed.run(
            'INSERT INTO schema_migrations(version,name,checksum,applied_at,execution_ms) VALUES(?,?,?,?,?)',
            oldest.version, oldest.name, oldest.checksum, '2026-01-01T00:00:00.000Z', 0,
          );
          seed.run(
            `INSERT INTO workspaces(id,root,identity,current_epoch,created_at,updated_at) VALUES(?,?,?,?,?,?)`,
            'upgrade-preserved', workspace, workspace, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
          );
        });
      } finally {
        seed.close();
      }

      const maintenance = new StorageMaintenance(home);
      const beforeDryRun = maintenance.inspect();
      const dryRun = maintenance.migrate({ dryRun: true });
      if (!dryRun.ok) throw new Error(`upgrade dry-run failed: ${dryRun.message}`);
      const afterDryRun = maintenance.inspect();
      assert.equal(afterDryRun.exists, beforeDryRun.exists, 'dry-run must not create storage');
      assert.deepEqual(afterDryRun.applied, beforeDryRun.applied, 'dry-run must not migrate');
      assert.deepEqual(afterDryRun.pending, beforeDryRun.pending, 'dry-run must not consume migrations');

      const runtime = StorageRuntime.open({ home });
      let backupVerified = false;
      let restoredStateVerified = false;
      try {
        assert.deepEqual(runtime.status().migrations.map((item) => item.version), migrations.map((item) => item.version));
        const preserved = runtime.database.get<{ id: string; root: string }>(
          'SELECT id,root FROM workspaces WHERE id=?', 'upgrade-preserved',
        );
        assert.equal(preserved?.root, workspace, 'the pre-upgrade workspace row must survive forward migration');
        runtime.metadata.write(workspace, 'upgrade-check', 'checkpoint', { schema: latest.version, retained: true });
        const backup = join(home, 'rollback-verified.sqlite');
        const created = await maintenance.backup(backup);
        if (!created.ok) throw new Error(`backup failed: ${created.message}`);
        backupVerified = true;

        runtime.database.run('UPDATE workspaces SET current_epoch=? WHERE id=?', 99, 'upgrade-preserved');
        runtime.database.run('DELETE FROM workspace_kv WHERE namespace=? AND key=?', 'upgrade-check', 'checkpoint');
        runtime.close();
        const restored = await maintenance.restore(backup);
        if (!restored.ok) throw new Error(`restore failed: ${restored.message}`);
        const readBack = StorageRuntime.open({ home, readOnly: true });
        try {
          assert.equal(readBack.verify().ok, true);
          assert.equal(readBack.status().schemaVersion, latest.version);
          assert.equal(
            readBack.database.get<{ current_epoch: number }>(
              'SELECT current_epoch FROM workspaces WHERE id=?', 'upgrade-preserved',
            )?.current_epoch,
            0,
          );
          assert.deepEqual(
            JSON.parse(readBack.database.get<{ value_json: string }>(
              'SELECT value_json FROM workspace_kv WHERE namespace=? AND key=?', 'upgrade-check', 'checkpoint',
            )?.value_json ?? 'null') as unknown,
            { schema: latest.version, retained: true },
          );
          restoredStateVerified = true;
        } finally {
          readBack.close();
        }
      } finally {
        runtime.close();
      }

      let futureSchemaRejected = false;
      const futureHome = join(home, 'future-home');
      const future = StorageRuntime.open({ home: futureHome });
      future.close();
      const futureDatabase = new SqliteDatabase(join(futureHome, 'storage', 'state.sqlite'));
      try {
        futureDatabase.run(
          'INSERT INTO schema_migrations(version,name,checksum,applied_at,execution_ms) VALUES(?,?,?,?,?)',
          latest.version + 1, 'future_schema_fixture', 'not-a-current-migration', '2026-01-01T00:00:00.000Z', 0,
        );
      } finally {
        futureDatabase.close();
      }
      try {
        const rejected = StorageRuntime.open({ home: futureHome });
        rejected.close();
      } catch {
        futureSchemaRejected = true;
      }
      assert.equal(futureSchemaRejected, true, 'a database with a newer migration version must fail closed');
      assert.equal(backupVerified && restoredStateVerified, true);
      return {
        ok: true,
        seededSchemaVersion: oldest.version,
        upgradedSchemaVersion: latest.version,
        migrationsApplied: migrations.length - 1,
        rollbackBackupVerified: backupVerified,
        restoredStateVerified,
        futureSchemaRejected,
        dryRunLeftDatabaseUntouched: true,
      };
    } finally {
      rmSync(resolve(home), { recursive: true, force: true });
    }
  }
}

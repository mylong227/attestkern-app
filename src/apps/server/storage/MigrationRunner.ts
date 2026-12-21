import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../runtime/AppError.ts';
import type { PendingMigration, StorageKit, StorageMigrationRecord } from './StorageKit.ts';

const MIGRATION_FILE = /^(\d+)_([A-Za-z0-9_-]+)\.sql$/u;

/** 不可变 SQL 迁移执行器；应用前校验已执行迁移摘要。 */
export class MigrationRunner {
  public static list(directory = join(import.meta.dirname, 'migrations')): readonly PendingMigration[] {
    return readdirSync(directory)
      .map((file) => ({ file, match: MIGRATION_FILE.exec(file) }))
      .filter((entry): entry is { file: string; match: RegExpExecArray } => entry.match !== null)
      .map(({ file, match }) => {
        const sql = readFileSync(join(directory, file), 'utf8');
        return {
          version: Number(match[1]),
          name: match[2]!,
          checksum: createHash('sha256').update(sql).digest('hex'),
          sql,
        };
      })
      .sort((left, right) => left.version - right.version);
  }

  public static pending(
    _storage: StorageKit,
    applied: readonly StorageMigrationRecord[],
    directory?: string,
  ): readonly PendingMigration[] {
    const versions = new Set(applied.map((item) => item.version));
    return MigrationRunner.list(directory).filter((item) => !versions.has(item.version));
  }

  public static run(storage: StorageKit, directory?: string): readonly PendingMigration[] {
    return storage.transaction(() => MigrationRunner.runUnsafe(storage, directory));
  }

  /** 每次迁移与其版本记录同事务；外层事务覆盖候选初始化，失败一起回滚。 */
  private static runUnsafe(storage: StorageKit, directory?: string): readonly PendingMigration[] {
    const hasTable =
      storage.get<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'",
      ) !== undefined;
    const applied = hasTable ? MigrationRunner.appliedOf(storage) : [];
    const known = MigrationRunner.list(directory);
    const byVersion = new Map(known.map((item) => [item.version, item]));
    for (const record of applied) {
      const source = byVersion.get(record.version);
      if (source === undefined) {
        throw AppError.conflict(`Database schema version ${String(record.version)} is not supported by this application`);
      }
      if (source.checksum !== record.checksum) {
        throw AppError.internal(`Migration ${String(record.version)} checksum changed after application`, 'none');
      }
    }
    const appliedVersions = new Set(applied.map((item) => item.version));
    const pending = known.filter((item) => !appliedVersions.has(item.version));
    if (pending.length === 0) return pending;
    storage.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL,
      execution_ms INTEGER NOT NULL
    ) STRICT`);
    for (const migration of pending) {
      const started = Date.now();
      storage.exec(migration.sql);
      storage.run(
        'INSERT INTO schema_migrations(version,name,checksum,applied_at,execution_ms) VALUES(?,?,?,?,?)',
        migration.version,
        migration.name,
        migration.checksum,
        new Date().toISOString(),
        Date.now() - started,
      );
    }
    return pending;
  }

  /** 读取已应用迁移；表不存在返回空集合。只做读取，不触发任何写事务。 */
  public static appliedOf(storage: StorageKit): readonly StorageMigrationRecord[] {
    const hasTable =
      storage.get<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'",
      ) !== undefined;
    if (!hasTable) return [];
    return storage
      .all<{
        version: number;
        name: string;
        checksum: string;
        applied_at: string;
        execution_ms: number;
      }>('SELECT version,name,checksum,applied_at,execution_ms FROM schema_migrations ORDER BY version')
      .map((row) => ({
        version: Number(row.version),
        name: row.name,
        checksum: row.checksum,
        appliedAt: row.applied_at,
        executionMs: Number(row.execution_ms),
      }));
  }

  /** 校验已应用迁移与本版本迁移目录兼容；未知新版本与篡改摘要都拒绝。 */
  public static assertCompatible(
    applied: readonly StorageMigrationRecord[],
    directory?: string,
  ): readonly PendingMigration[] {
    const known = MigrationRunner.list(directory);
    const byVersion = new Map(known.map((item) => [item.version, item]));
    for (const record of applied) {
      const source = byVersion.get(record.version);
      if (source === undefined) {
        throw AppError.conflict(`Database schema ${String(record.version)} is newer than this application`);
      }
      if (source.checksum !== record.checksum) {
        throw AppError.internal(`Migration ${String(record.version)} checksum changed after application`, 'none');
      }
    }
    const appliedVersions = new Set(applied.map((item) => item.version));
    return known.filter((item) => !appliedVersions.has(item.version));
  }
}

import { mkdirSync, existsSync, statSync, fsyncSync, openSync, closeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { backup as sqliteBackup, DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { AppError } from '../runtime/AppError.ts';
import type {
  PendingMigration,
  StorageKit,
  StorageMigrationRecord,
  StorageRetentionPolicy,
  StorageStatus,
  StorageVerifyResult,
} from './StorageKit.ts';
import { MigrationRunner } from './MigrationRunner.ts';

/** SQLite StorageKit：WAL、外键、完整同步和有界忙等待是唯一事务入口。 */
export class SqliteDatabase implements StorageKit {
  private readonly db: DatabaseSync;
  private transactionDepth = 0;
  private isClosed = false;

  public constructor(public readonly path: string, busyTimeoutMs = 5000) {
    const target = resolve(path);
    mkdirSync(dirname(target), { recursive: true });
    this.db = new DatabaseSync(target, {
      timeout: busyTimeoutMs,
      enableForeignKeyConstraints: true,
      enableDoubleQuotedStringLiterals: false,
      allowExtension: false,
    });
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY;');
  }

  public get closed(): boolean { return this.isClosed; }

  public close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.db.close();
  }

  public exec(sql: string): void {
    this.openGuard();
    this.db.exec(sql);
  }

  public prepare(sql: string): StatementSync {
    this.openGuard();
    return this.db.prepare(sql);
  }

  public run(sql: string, ...params: SQLInputValue[]): ReturnType<StatementSync['run']> {
    return this.prepare(sql).run(...params);
  }

  public get<T extends Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.prepare(sql).get(...params) as T | undefined;
  }

  public all<T extends Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.prepare(sql).all(...params) as T[];
  }

  public transaction<T>(action: () => T): T {
    this.openGuard();
    const savepoint = `storage_${String(this.transactionDepth)}`;
    if (this.transactionDepth === 0) this.db.exec('BEGIN IMMEDIATE');
    else this.db.exec(`SAVEPOINT ${savepoint}`);
    this.transactionDepth += 1;
    try {
      const result = action();
      this.transactionDepth -= 1;
      if (this.transactionDepth === 0) this.db.exec('COMMIT');
      else this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      this.transactionDepth -= 1;
      try {
        if (this.transactionDepth === 0) this.db.exec('ROLLBACK');
        else this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`);
      } catch {
        /* 保留原始失败；连接会被上层关闭并重新打开。 */
      }
      throw error;
    }
  }

  public status(): StorageStatus {
    this.openGuard();
    const journal = this.get<{ journal_mode: string }>('PRAGMA journal_mode')?.['journal_mode'] ?? '';
    const migrations = this.migrations();
    return {
      path: this.path,
      healthy: true,
      journalMode: journal,
      schemaVersion: migrations.at(-1)?.version ?? 0,
      pendingMigrations: MigrationRunner.pending(this, migrations),
      migrations,
    };
  }

  public verify(): StorageVerifyResult {
    this.openGuard();
    const integrity = this.all<{ integrity_check: string }>('PRAGMA integrity_check')
      .map((row) => String(row['integrity_check']));
    const foreignKeyViolations = this.all<Record<string, unknown>>('PRAGMA foreign_key_check');
    return {
      ok: integrity.length === 1 && integrity[0] === 'ok' && foreignKeyViolations.length === 0,
      integrity,
      foreignKeyViolations,
    };
  }

  public async backup(to: string): Promise<void> {
    this.openGuard();
    const target = resolve(to);
    mkdirSync(dirname(target), { recursive: true });
    await sqliteBackup(this.db, target);
    const fd = openSync(target, 'r+');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }

  public prune(policy: StorageRetentionPolicy): { outbox: number; idempotency: number; events: number } {
    this.openGuard();
    const now = Date.now();
    return this.transaction(() => {
      const outboxCutoff = new Date(now - policy.outboxPublishedDays * 86_400_000).toISOString();
      const idempotencyCutoff = new Date(now - policy.idempotencyDays * 86_400_000).toISOString();
      const eventCutoff = new Date(now - policy.operationEventDays * 86_400_000).toISOString();
      const outbox = Number(this.run(
        'DELETE FROM outbox WHERE published_at IS NOT NULL AND published_at < ?',
        outboxCutoff,
      ).changes);
      const idempotency = Number(this.run(
        'DELETE FROM idempotency_keys WHERE expires_at IS NOT NULL AND expires_at < ?',
        idempotencyCutoff,
      ).changes);
      const events = Number(this.run(
        `DELETE FROM operation_events
         WHERE time < ? AND operation_id IN (
           SELECT id FROM operations WHERE state IN ('succeeded','failed','canceled','interrupted')
         )`,
        eventCutoff,
      ).changes);
      return { outbox, idempotency, events };
    });
  }

  private migrations(): StorageMigrationRecord[] {
    return this.all<{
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

  private openGuard(): void {
    if (this.isClosed) throw AppError.unavailable('StorageKit is closed');
  }
}

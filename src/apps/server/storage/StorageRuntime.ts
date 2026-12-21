import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FileLock } from '../../../host/kernel/util.ts';
import { AppError } from '../runtime/AppError.ts';
import { BlobStore } from './BlobStore.ts';
import { MigrationRunner } from './MigrationRunner.ts';
import { SqliteDatabase } from './SqliteDatabase.ts';
import { StorageLayout } from './StorageLayout.ts';
import type { StorageStatus, StorageVerifyResult } from './StorageKit.ts';
import { WorkspaceMetadataStore } from './WorkspaceMetadataStore.ts';

/** 运行时存储依赖；测试可注入隔离归属根和时钟。 */
export interface StorageRuntimeOptions {
  readonly home?: string | undefined;
  /** 只提供查询：不执行迁移、不创建数据库。 */
  readonly readOnly?: boolean | undefined;
  readonly busyTimeoutMs?: number | undefined;
  readonly leaseMs?: number | undefined;
  readonly migrationDirectory?: string | undefined;
  /** 实际生成迁移前快照时回调（供 CLI/运维报告精确路径）。 */
  readonly onPreMigrationBackup?: ((path: string) => void) | undefined;
}

/** 存储运行时：迁移锁、前向迁移、pre-migration 快照与唯一 StorageKit 事务入口。 */
export class StorageRuntime {
  public readonly layout: StorageLayout;
  public readonly database: SqliteDatabase;
  public readonly metadata: WorkspaceMetadataStore;
  public readonly blobs: BlobStore;
  public readonly readOnly: boolean;
  private isClosed = false;

  private constructor(layout: StorageLayout, database: SqliteDatabase, readOnly: boolean) {
    this.layout = layout;
    this.database = database;
    this.readOnly = readOnly;
    this.metadata = new WorkspaceMetadataStore(database, readOnly);
    this.blobs = new BlobStore(layout.blobs);
  }

  /** 打开并迁移应用存储；迁移过程由跨进程 FileLock 串行，失败不留下半迁移库。 */
  public static open(options: StorageRuntimeOptions = {}): StorageRuntime {
    const layout = new StorageLayout(options.home);
    const readOnlyRequested = options.readOnly === true;
    if (readOnlyRequested) {
      if (existsSync(layout.database)) {
        const database = new SqliteDatabase(layout.database, options.busyTimeoutMs ?? 5000, true);
        try {
          const applied = MigrationRunner.appliedOf(database);
          const pending = MigrationRunner.assertCompatible(applied, options.migrationDirectory);
          if (pending.length > 0) throw AppError.conflict('Storage schema requires migration by an owner process');
          const verified = database.verify();
          if (!verified.ok) throw AppError.internal('Storage integrity check failed', 'none');
          return new StorageRuntime(layout, database, true);
        } catch (error) {
          database.close();
          throw error;
        }
      }
      // 只读实例无库时使用内存结构读取默认值与旧文件，不创建任何磁盘状态。
      const memory = new SqliteDatabase(':memory:');
      MigrationRunner.run(memory, options.migrationDirectory);
      return new StorageRuntime(layout, memory, true);
    }
    layout.ensureDirectories();
    const lock = new FileLock(join(layout.home, 'locks', 'storage-migrate'), {
      leaseMs: Math.max(10_000, options.leaseMs ?? 30_000),
      waitMs: 10_000,
    });
    let runtime: StorageRuntime | undefined;
    let failure: unknown;
    const ran = lock.withLock((guard) => {
      try {
        const existed = existsSync(layout.database);
        const database = new SqliteDatabase(layout.database, options.busyTimeoutMs ?? 5000);
        try {
          const beforeApplied = MigrationRunner.appliedOf(database);
          const pending = MigrationRunner.assertCompatible(beforeApplied, options.migrationDirectory);
          const integrity = existed
            ? database.verify()
            : { ok: true, integrity: ['ok'], foreignKeyViolations: [] };
          if (!integrity.ok || integrity.integrity[0] !== 'ok' || integrity.foreignKeyViolations.length !== 0) {
            throw AppError.internal('Storage integrity check failed before migration', 'none');
          }
          if (pending.length > 0 && existed && beforeApplied.length > 0) {
            const snapshot = join(layout.backups, `pre-migration-${String(Date.now())}.sqlite`);
            database.snapshotSync(snapshot);
            options.onPreMigrationBackup?.(snapshot);
          }
          guard();
          MigrationRunner.run(database, options.migrationDirectory);
          guard();
          const verified = database.verify();
          if (!verified.ok) throw AppError.internal('Storage integrity check failed after migration', 'none');
          runtime = new StorageRuntime(layout, database, false);
        } catch (error) {
          database.close();
          throw error;
        }
      } catch (error) {
        failure = error;
      }
    });
    if (!ran) throw AppError.unavailable('Storage migration lock is held by another process');
    if (failure !== undefined) throw failure;
    if (runtime === undefined) throw AppError.internal('Storage runtime did not initialize', 'none');
    return runtime;
  }

  public get closed(): boolean { return this.isClosed; }

  public status(): StorageStatus { return this.database.status(); }
  public verify(): StorageVerifyResult { return this.database.verify(); }

  /** 保留策略仅清理完成态操作与过期幂等键，不触碰审计、进行中操作或对象引用。 */
  public prune(): { outbox: number; idempotency: number; events: number } {
    if (this.readOnly) return { outbox: 0, idempotency: 0, events: 0 };
    return this.database.prune({
      outboxPublishedDays: 30,
      idempotencyDays: 30,
      operationEventDays: 90,
    });
  }

  /** 事务内写业务状态与 outbox；外部 I/O 必须在事务外完成。 */
  public transaction<T>(action: () => T): T { return this.database.transaction(action); }

  /** 关闭顺序：先停发事件、再 checkpoint 关库；幂等。 */
  public close(): void {
    if (this.closed) return;
    this.isClosed = true;
    this.database.close();
  }
}

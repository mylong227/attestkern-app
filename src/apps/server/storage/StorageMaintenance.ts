import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { StorageVerifyResult } from './StorageKit.ts';
import { AppError } from '../runtime/AppError.ts';
import { MigrationRunner } from './MigrationRunner.ts';
import { SqliteDatabase } from './SqliteDatabase.ts';
import { StorageLayout } from './StorageLayout.ts';
import type { StorageStatus } from './StorageKit.ts';
import { StorageRuntime } from './StorageRuntime.ts';

export interface MaintenanceResult {
  readonly ok: boolean;
  readonly message: string;
  readonly status?: StorageStatus;
  readonly backup?: string;
  readonly pruned?: { readonly outbox: number; readonly idempotency: number; readonly events: number };
}

/** 存储运维：只读状态/校验、前向迁移（dry-run）、在线备份与仅无所有者时恢复。 */
export class StorageMaintenance {
  public readonly layout: StorageLayout;

  public constructor(home?: string) {
    this.layout = new StorageLayout(home);
  }

  /** 只读状态：不会创建数据库；未知未来版本/校验和被篡改时 fail-closed。 */
  public inspect(): {
    readonly exists: boolean;
    readonly compatible: boolean;
    readonly applied: ReturnType<typeof MigrationRunner.appliedOf>;
    readonly pending: ReturnType<typeof MigrationRunner.list>;
    readonly integrity?: StorageVerifyResult;
    readonly reason?: string;
  } {
    if (!existsSync(this.layout.database)) {
      return { exists: false, compatible: true, applied: [], pending: MigrationRunner.list() };
    }
    try {
      const readOnly = new SqliteDatabase(resolve(this.layout.database), 5000, true);
      try {
        const applied = MigrationRunner.appliedOf(readOnly);
        const pending = MigrationRunner.assertCompatible(applied);
        const integrity = readOnly.verify();
        return { exists: true, compatible: integrity.ok, applied, pending, integrity };
      } finally {
        readOnly.close();
      }
    } catch (error) {
      return {
        exists: true,
        compatible: false,
        applied: [],
        pending: [],
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** 基于真实 schema_migrations 的只读状态（与运行时 status 同形，不创建文件）。 */
  public status(): StorageStatus {
    const inspected = this.inspect();
    const ok = inspected.compatible && inspected.integrity?.ok !== false;
    if (!ok) {
      throw AppError.internal(inspected.reason ?? 'Storage integrity or schema compatibility check failed', 'none');
    }
    let journalMode = 'wal';
    if (inspected.exists) {
      let db: DatabaseSync | undefined;
      try {
        db = new DatabaseSync(resolve(this.layout.database), { readOnly: true, timeout: 5000 });
        journalMode = String((db.prepare('PRAGMA journal_mode').get() as { journal_mode?: unknown } | undefined)?.journal_mode ?? '');
      } finally {
        db?.close();
      }
    }
    return {
      path: this.layout.database,
      healthy: true,
      journalMode,
      schemaVersion: inspected.applied.at(-1)?.version ?? 0,
      pendingMigrations: inspected.pending,
      migrations: inspected.applied,
    };
  }

  /** dry-run 只读报告；真实迁移在迁移锁内做一致性快照后再执行。 */
  public migrate(options: { readonly dryRun?: boolean | undefined } = {}): MaintenanceResult {
    if (options.dryRun === true) {
      const inspected = this.inspect();
      if (!inspected.compatible) {
        return { ok: false, message: inspected.reason ?? 'Storage is not compatible' };
      }
      return {
        ok: true,
        message: `dry-run：${String(inspected.pending.length)} 条待执行迁移；未写入任何文件`,
      };
    }
    // 与运行时共用同一条迁移路径：跨进程锁、完整性前置校验、旧库快照、前向迁移、迁移后校验。
    // 不再在此另写一套无锁迁移。
    let runtime: StorageRuntime | undefined;
    try {
      let backupBefore: string | undefined;
      runtime = StorageRuntime.open({
        home: this.layout.home,
        onPreMigrationBackup: (snapshot) => { backupBefore = snapshot; },
      });
      const status = runtime.status();
      const created = backupBefore;
      return {
        ok: true,
        message: `存储已就绪；schema=${String(status.schemaVersion)}；待应用 ${String(status.pendingMigrations.length)} 条`,
        status,
        ...(created === undefined ? {} : { backup: created }),
      };
    } finally {
      runtime?.close();
    }
  }

  /** 只读校验当前库。 */
  public verify(): MaintenanceResult {
    const inspected = this.inspect();
    if (!inspected.exists) return { ok: false, message: '存储库不存在' };
    const integrity = inspected.integrity;
    const ok = inspected.compatible && integrity?.ok === true && integrity.foreignKeyViolations.length === 0;
    return {
      ok,
      message: ok ? '存储完整性校验通过' : inspected.reason ?? (integrity?.integrity.join('; ') ?? '完整性校验失败'),
    };
  }

  /** 在线备份到显式路径（缺省在 backups/ 下生成时间戳快照）；不覆盖已存在文件。 */
  public async backup(to?: string): Promise<MaintenanceResult> {
    if (!existsSync(this.layout.database)) throw AppError.notFound('存储库不存在');
    mkdirSync(this.layout.backups, { recursive: true });
    const target = resolve(to ?? join(this.layout.backups, `backup-${String(Date.now())}.sqlite`));
    if (existsSync(target)) throw AppError.conflict(`备份目标已存在：${target}`);
    mkdirSync(dirname(target), { recursive: true });
    const database = new SqliteDatabase(this.layout.database);
    try {
      const verified = database.verify();
      if (!verified.ok) throw AppError.internal('存储完整性校验失败，拒绝备份损坏库', 'none');
      await database.backup(target);
    } finally {
      database.close();
    }
    return { ok: true, message: `备份完成：${target}`, backup: target };
  }

  /** Explicit retention pass for terminal evidence; refuses while any workspace owner is live. */
  public prune(): MaintenanceResult {
    if (!existsSync(this.layout.database)) throw AppError.notFound('存储库不存在');
    this.assertNoActiveOwners();
    const runtime = StorageRuntime.open({ home: this.layout.home });
    try {
      const pruned = runtime.prune();
      return {
        ok: true,
        message: `已清理 outbox ${String(pruned.outbox)} 条、过期幂等键 ${String(pruned.idempotency)} 条、终态操作事件 ${String(pruned.events)} 条`,
        pruned,
      };
    } finally {
      runtime.close();
    }
  }

  /**
   * 恢复前校验来源库完整性、应用迁移并校验结果；然后备份当前库、原子替换。
   * 存在活跃工作区所有者时拒绝（fail-closed）。来源校验失败不会改变当前库。
   */
  public async restore(source: string): Promise<MaintenanceResult> {
    const from = resolve(source);
    if (!existsSync(from)) throw AppError.notFound(`备份不存在：${from}`);
    this.assertNoActiveOwners();
    this.layout.ensureDirectories();
    const staging = join(this.layout.backups, `restore-${String(Date.now())}-${String(process.pid)}.sqlite`);
    let next: string | undefined;
    let installed = false;
    try {
      copyFileSync(from, staging);
      const fd = openSync(staging, 'r+');
      try { fsyncSync(fd); } finally { closeSync(fd); }
      const candidate = new SqliteDatabase(staging);
      let restoreEvidence: string | undefined;
      try {
        const pending = MigrationRunner.assertCompatible(MigrationRunner.appliedOf(candidate));
        const restoredBackup = pending.length > 0 && existsSync(this.layout.database)
          ? join(this.layout.backups, `pre-restore-${String(Date.now())}.sqlite`)
          : undefined;
        if (pending.length > 0) MigrationRunner.run(candidate);
        const verified = candidate.verify();
        if (!verified.ok) throw AppError.internal('备份库完整性校验失败', 'none');
        if (MigrationRunner.assertCompatible(MigrationRunner.appliedOf(candidate)).length > 0) {
          throw AppError.internal('备份库迁移不完整', 'none');
        }
        restoreEvidence = restoredBackup;
      } finally {
        candidate.close();
      }
      let safetyBackup: string | undefined;
      if (existsSync(this.layout.database)) {
        safetyBackup = join(this.layout.backups, `pre-restore-current-${String(Date.now())}.sqlite`);
        const current = new SqliteDatabase(this.layout.database);
        try {
          if (current.verify().ok) current.snapshotSync(safetyBackup);
          else {
            // 即使现库已损坏，也保留原字节作为取证，不直接丢弃。
            mkdirSync(this.layout.backups, { recursive: true });
            copyFileSync(this.layout.database, safetyBackup);
          }
        } finally {
          current.close();
        }
      }
      next = join(this.layout.backups, `restore-next-${String(Date.now())}-${String(process.pid)}.sqlite`);
      const nextPath = next;
      copyFileSync(staging, nextPath);
      const nextFd = openSync(nextPath, 'r+');
      try { fsyncSync(nextFd); } finally { closeSync(nextFd); }
      // 在拷贝前当前 WAL 连接已 checkpoint+关闭；读取旧 WAL 的窗口已结束。
      const targetDir = dirname(this.layout.database);
    // 先把现库连同旁路文件改名留作回滚，再换入已校验的新库。
    const previous = join(targetDir, `state.previous-${String(Date.now())}.sqlite`);
    const hadCurrent = existsSync(this.layout.database);
    const movedSidecars: string[] = [];
    let movedCurrent = false;
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const sidecar = this.layout.database + suffix;
      if (!existsSync(sidecar)) continue;
      renameSync(sidecar, previous + suffix);
      movedSidecars.push(suffix);
    }
    if (hadCurrent) {
      renameSync(this.layout.database, previous);
      movedCurrent = true;
    }
    try {
      renameSync(nextPath, this.layout.database);
      installed = true;
    } catch (error) {
      if (movedCurrent && existsSync(previous) && !existsSync(this.layout.database)) renameSync(previous, this.layout.database);
      for (const suffix of movedSidecars) {
        const sidecar = previous + suffix;
        if (existsSync(sidecar) && !existsSync(this.layout.database + suffix)) renameSync(sidecar, this.layout.database + suffix);
      }
        throw error;
      }
      if (hadCurrent) {
        try { rmSync(previous, { force: true }); } catch { /* 留作取证 */ }
        for (const suffix of ['-wal', '-shm', '-journal']) {
          try { rmSync(previous + suffix, { force: true }); } catch { /* 留作取证 */ }
        }
      }
      return {
        ok: true,
        message: `已恢复并校验：${from}`,
        ...(safetyBackup !== undefined ? { backup: safetyBackup } : restoreEvidence !== undefined ? { backup: restoreEvidence } : {}),
        status: this.status(),
      };
    } finally {
      if (!installed && next !== undefined) { try { rmSync(next, { force: true }); } catch { /* validated source never replaced current */ } }
      try { unlinkSync(staging); } catch { /* 已清理或从未创建 */ }
    }
  }

  /** 当前活跃工作区计数（锁目录存在，非陈旧）。仅用于诊断/恢复前置检查。 */
  public activeWorkspaceOwners(): number {
    const locksDir = join(this.layout.home, 'locks', 'workspaces');
    if (!existsSync(locksDir)) return 0;
    let active = 0;
    for (const entry of readdirSync(locksDir)) {
      if (!entry.endsWith('.lock')) continue;
      const owner = join(locksDir, entry, 'owner.json');
      if (!existsSync(owner)) continue;
      try {
        const record = JSON.parse(readFileSync(owner, 'utf8')) as { at?: unknown; token?: unknown; leaseMs?: unknown };
        const at = Number(record.at);
        let lastHeartbeat = at;
        if (typeof record.token === 'number') {
          try {
            const heartbeat = Number.parseInt(
              readFileSync(join(locksDir, entry, `lease.${String(record.token)}`), 'utf8').trim(),
              10,
            );
            if (Number.isFinite(heartbeat)) lastHeartbeat = Math.max(lastHeartbeat, heartbeat);
          } catch {
            // 尚未产生心跳时使用 owner.json 时间戳。
          }
        }
        const leaseMs = Number.isFinite(Number(record.leaseMs)) ? Number(record.leaseMs) : 5_000;
        if (Number.isFinite(lastHeartbeat) && Date.now() - lastHeartbeat <= leaseMs) active += 1;
      } catch {
        // 持有者记录损坏按活跃处理，恢复必须保守拒绝。
        active += 1;
      }
    }
    return active;
  }

  private assertNoActiveOwners(): void {
    if (this.activeWorkspaceOwners() > 0) {
      throw AppError.conflict('仍有活跃的工作区所有者：请先停止服务再恢复存储');
    }
  }

}

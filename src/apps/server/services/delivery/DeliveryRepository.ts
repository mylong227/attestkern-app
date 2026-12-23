import { STATUS } from '@attestkern/app-contracts';
import { AppText } from '../../../i18n/AppText.ts';
import {
  closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import { AppError } from '../../runtime/AppError.ts';
import { DeliveryStoredState } from './DeliveryStoredState.ts';
import { DeliveryOrderState } from './DeliveryOrderState.ts';
import { DeliveryCommandReceipts, type DeliveryCommandReceipt } from './DeliveryCommandReceipts.ts';
import type { DeliveryOrderCommandOptions, DeliveryOrderStore } from './DeliveryOrderStore.ts';
import { FileLock, log } from '../../../../host/kernel/util.ts';

type PersistedState = { schema: 1; sequence: number; orders: DeliveryOrder[]; commands?: DeliveryCommandReceipt[] };

/** A single-writer durable snapshot: state, sequence and idempotent command results are committed together. */
export class DeliveryRepository implements DeliveryOrderStore {
  private readonly file: string;
  private readonly lock: FileLock;
  private readonly token = randomUUID();
  private data: PersistedState;
  private leased = false;
  private closed = false;
  private heartbeat: ReturnType<typeof setInterval> | undefined;

  public constructor(public readonly directory: string, private readonly onCompromise: () => void = () => {}) {
    mkdirSync(directory, { recursive: true });
    this.file = join(directory, 'orders.json');
    this.lock = new FileLock(this.file, { leaseMs: 30000, waitMs: 0 });
    this.data = { schema: 1, sequence: 0, orders: [] };
    this.cleanupTemps();
    if (existsSync(this.file)) this.data = this.read();
  }

  public list(): DeliveryOrder[] { this.data = existsSync(this.file) ? this.read() : this.data; return structuredClone(this.data.orders); }
  public sequence(): number { return this.data.sequence; }
  public get(id: string): DeliveryOrder {
    const order = this.list().find((item) => item.id === id);
    if (order === undefined) throw AppError.notFound(AppText.t('交付单不存在'));
    return order;
  }

  public change(id: string, change: (order: DeliveryOrder) => void): DeliveryOrder { return this.commit(id, change, {}); }
  public commandChange(id: string, change: (order: DeliveryOrder) => void, options: DeliveryOrderCommandOptions = {}): DeliveryOrder { return this.commit(id, change, options); }

  private commit(id: string, action: (order: DeliveryOrder) => void, options: DeliveryOrderCommandOptions): DeliveryOrder {
    this.acquire();
    this.data = existsSync(this.file) ? this.read() : this.data;
    const next = structuredClone(this.data);
    const order = next.orders.find((item) => item.id === id);
    if (order === undefined) throw AppError.notFound(AppText.t('交付单不存在'));
    const key = options.idempotencyKey === undefined || options.idempotencyKey === '' ? undefined : options.idempotencyKey;
    if (key !== undefined && (key.length > 128 || key.includes('\0'))) throw AppError.validation('幂等键无效');
    const digest = DeliveryOrderState.intentDigest(options.intent);
    if (key !== undefined) {
      const duplicate = (next.commands ?? []).find((item) => item.id === id && item.key === key);
      if (duplicate !== undefined) {
        if (duplicate.digest !== digest) throw AppError.conflict('幂等键已用于不同的交付命令');
        return structuredClone(duplicate.response);
      }
    }
    if (options.expectedVersion !== undefined && order.version !== options.expectedVersion) throw AppError.conflict(AppText.t('交付单版本已变化，请刷新后重试'));
    DeliveryOrderState.applyChange(order, action);
    order.version += 1;
    order.updatedAt = new Date().toISOString();
    next.sequence++;
    if (key !== undefined) {
      next.commands = [...(next.commands ?? []), { id, key, digest, response: structuredClone(order) }];
    }
    this.commitState(next);
    return structuredClone(order);
  }

  public add(order: DeliveryOrder): DeliveryOrder {
    this.acquire();
    this.data = existsSync(this.file) ? this.read() : this.data;
    const duplicate = this.data.orders.find((item) => item.requestId === order.requestId);
    if (duplicate !== undefined) return structuredClone(duplicate);
    if (this.data.orders.some((item) => item.id === order.id)) throw AppError.conflict(AppText.t('重复交付单'));
    this.commitState({ ...this.data, sequence: this.data.sequence + 1, orders: [...this.data.orders, structuredClone(order)] });
    return structuredClone(order);
  }

  public recover(): void {
    this.acquire();
    for (const order of this.list()) {
      if (order.status !== STATUS.running && order.status !== STATUS.paused) continue;
      this.change(order.id, (record) => {
        record.status = STATUS.needsAttention;
        if (record.candidate !== undefined && (record.candidate.status === STATUS.running || (record.candidate.status === undefined && record.candidate.commit === ''))) {
          record.candidate.status = STATUS.interrupted; delete record.candidate.observedHead; record.candidate.endedAt = new Date().toISOString(); record.candidate.error = AppText.t('集成执行已中断，请核对候选工作区后重新集成');
        }
        for (const task of record.tasks) {
          if (!([STATUS.running, STATUS.queued] as readonly string[]).includes(task.status)) continue;
          task.status = STATUS.interrupted; task.reason = AppText.t('执行进程已结束，继续将创建新的执行记录');
          const attempt = task.attempts.at(-1);
          if (attempt?.status === STATUS.running) { attempt.status = STATUS.interrupted; attempt.endedAt = new Date().toISOString(); }
        }
      });
    }
  }

  public close(): void {
    this.closed = true;
    if (!this.leased) return;
    clearInterval(this.heartbeat);
    this.lock.release();
    this.leased = false;
  }

  private read(): PersistedState {
    try {
      return this.readFile(this.file);
    } catch (error) {
      try {
        const backup = this.readFile(`${this.file}.bak`);
        const quarantine = `${this.file}.corrupt-${String(Date.now())}`;
        try { renameSync(this.file, quarantine); } catch { /* quarantine failure preserves original bytes */ }
        log.warn('delivery.orders.recovered', { quarantine, source: 'backup' });
        return backup;
      } catch {
        log.warn('delivery.orders.corrupt', { error: error instanceof Error ? error.message : String(error) });
        throw AppError.fromUnknown(error);
      }
    }
  }

  /** Decode one legacy snapshot without propagating parser text into a filesystem error message. */
  private readFile(file: string): PersistedState {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw AppError.internal('Malformed persisted delivery ledger');
    }
    try {
      return DeliveryRepository.persisted(raw);
    } catch (error) {
      if (error instanceof AppError) throw DeliveryRepository.ledgerFailure(error);
      throw AppError.internal('Malformed persisted delivery ledger', 'none');
    }
  }

  /**
   * Validation failures describe caller commands, not an untrusted on-disk snapshot.
   * Keep structured parse failures (including malformed receipts), normalize rejected
   * stored shape to the ledger corruption error and preserve I/O/fencing failures.
   */
  private static ledgerFailure(error: unknown): AppError {
    if (error instanceof AppError && (error.appCode !== 'validation_failed' || error.effect !== 'none')) return error;
    return AppError.internal('Malformed persisted delivery ledger', 'none');
  }

  /** Validate both the aggregate snapshot and its durable replay records, including backup candidates. */
  private static persisted(raw: unknown): PersistedState {
    const stored = DeliveryStoredState.parse(raw);
    const commands = (raw as Record<string, unknown>)['commands'];
    return commands === undefined ? stored : { ...stored, commands: DeliveryCommandReceipts.parseLegacy(commands) };
  }

  private cleanupTemps(): void {
    try {
      for (const name of readdirSync(this.directory)) {
        if (!name.startsWith('orders.json.') || !name.endsWith('.tmp')) continue;
        try { unlinkSync(join(this.directory, name)); } catch { /* occupied temps are left for the next start */ }
      }
    } catch { /* unreadable directories surface on later reads/writes */ }
  }

  private acquire(): void {
    if (this.closed) throw AppError.unavailable(AppText.t('任务中心正在关闭'));
    if (this.leased) { this.lock.assertHeld(); return; }
    if (!this.lock.tryAcquire()) throw AppError.conflict(AppText.t('该项目的任务中心已由另一进程管理'));
    this.leased = true;
    this.heartbeat = setInterval(() => {
      let held = false;
      try { held = this.lock.renew(); } catch { held = false; }
      if (!held) { clearInterval(this.heartbeat); this.onCompromise(); }
    }, 5000);
    this.heartbeat.unref();
    this.data = existsSync(this.file) ? this.read() : this.data;
  }

  private commitState(next: PersistedState): void {
    this.lock.assertHeld();
    const temp = this.file + '.' + this.token + '.tmp';
    writeFileSync(temp, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 });
    const fd = openSync(temp, 'r+');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    if (existsSync(this.file)) { try { copyFileSync(this.file, `${this.file}.bak`); } catch { /* backup failure does not block the primary write */ } }
    renameSync(temp, this.file);
    this.data = next;
  }
}

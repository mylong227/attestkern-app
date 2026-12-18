import { STATUS } from '@attestkern/app-contracts';
import { AppText } from '../../../i18n/AppText.ts';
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
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import { AppError } from '../../runtime/AppError.ts';
import { DeliveryStoredState } from './DeliveryStoredState.ts';
import { FileLock, log } from '../../../../host/kernel/util.ts';

/** A single-writer durable snapshot: state and sequence are committed together. */
export class DeliveryRepository {
  private readonly file: string;
  private readonly lock: FileLock;
  private readonly token = randomUUID();
  private data: { schema: 1; sequence: number; orders: DeliveryOrder[] };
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

  public change(id: string, change: (order: DeliveryOrder) => void): DeliveryOrder {
    this.acquire();
    this.data = existsSync(this.file) ? this.read() : this.data;
    const next = structuredClone(this.data);
    const order = next.orders.find((item) => item.id === id);
    if (order === undefined) throw AppError.notFound(AppText.t('交付单不存在'));
    change(order);
    order.version++;
    order.updatedAt = new Date().toISOString();
    next.sequence++;
    this.commit(next);
    return structuredClone(order);
  }

  public add(order: DeliveryOrder): DeliveryOrder {
    this.acquire();
    this.data = existsSync(this.file) ? this.read() : this.data;
    const duplicate = this.data.orders.find((item) => item.requestId === order.requestId);
    if (duplicate !== undefined) return structuredClone(duplicate);
    if (this.data.orders.some((item) => item.id === order.id)) throw AppError.conflict(AppText.t('重复交付单'));
    this.commit({ ...this.data, sequence: this.data.sequence + 1, orders: [...this.data.orders, structuredClone(order)] });
    return structuredClone(order);
  }

  public recover(): void {
    this.acquire();
    for (const order of this.list()) {
      if (order.status !== STATUS.running && order.status !== STATUS.paused) continue;
      this.change(order.id, (record) => {
        record.status = STATUS.needsAttention;
        if (record.candidate !== undefined && (record.candidate.status === STATUS.running || (record.candidate.status === undefined && record.candidate.commit === ''))) { record.candidate.status = STATUS.interrupted; delete record.candidate.observedHead; record.candidate.endedAt = new Date().toISOString(); record.candidate.error = AppText.t('集成执行已中断，请核对候选工作区后重新集成'); }
        for (const task of record.tasks) {
          if (!([STATUS.running, STATUS.queued] as readonly string[]).includes(task.status)) continue;
          task.status = STATUS.interrupted;
          task.reason = AppText.t('执行进程已结束，继续将创建新的执行记录');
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

  private read(): { schema: 1; sequence: number; orders: DeliveryOrder[] } {
    try {
      return DeliveryStoredState.parse(JSON.parse(readFileSync(this.file, 'utf8')) as unknown);
    } catch (error) {
      // 主文件损坏：只有在**上一版 `.bak` 可解析**时才回退，并把坏文件隔离留证；
      // 没有可用备份则 fail-closed 抛错（绝不静默接受坏数据，也绝不覆盖原字节）。
      try {
        const backup = DeliveryStoredState.parse(
          JSON.parse(readFileSync(`${this.file}.bak`, 'utf8')) as unknown,
        );
        const quarantine = `${this.file}.corrupt-${String(Date.now())}`;
        try {
          renameSync(this.file, quarantine);
        } catch {
          /* 隔离失败仍可使用备份内存态，但原文件保持不动 */
        }
        log.warn('delivery.orders.recovered', { quarantine, source: 'backup' });
        return backup;
      } catch {
        log.warn('delivery.orders.corrupt', {
          file: this.file,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error instanceof Error ? error : new Error(String(error));
      }
    }
  }

  /** 清理上次崩溃残留的临时文件（`orders.json.<uuid>.tmp`）。 @returns 无返回值。 */
  private cleanupTemps(): void {
    try {
      for (const name of readdirSync(this.directory)) {
        if (!name.startsWith('orders.json.') || !name.endsWith('.tmp')) continue;
        try {
          unlinkSync(join(this.directory, name));
        } catch {
          /* 被占用的临时文件留给下次清理 */
        }
      }
    } catch {
      /* 目录不可读时由后续读写给出明确错误 */
    }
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

  private commit(next: { schema: 1; sequence: number; orders: DeliveryOrder[] }): void {
    this.lock.assertHeld();
    const temp = this.file + '.' + this.token + '.tmp';
    writeFileSync(temp, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 });
    // 先 fsync 再 rename：否则断电后可能出现「文件名已换、内容仍是空/半页」。
    const fd = openSync(temp, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    // 保留上一版：主文件被外部改坏时可回退，而不是整个任务中心不可用。
    if (existsSync(this.file)) {
      try {
        copyFileSync(this.file, `${this.file}.bak`);
      } catch {
        /* 备份失败不阻断主写入 */
      }
    }
    renameSync(temp, this.file);
    this.data = next;
  }
}

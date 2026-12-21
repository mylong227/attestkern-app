import { FileLock } from '../../../host/kernel/util.ts';
import { AppText } from '../../i18n/AppText.ts';
import { AppError } from './AppError.ts';

/** 运行层长租约选项：在内核 FileLock 之上只增加心跳与丢失回调。 */
export interface RuntimeLeaseOptions {
  /** 目标路径；内核在 `<target>.lock` 建锁目录并维护 fencing token。 */
  readonly target: string;
  /** 无锁时租约自动过期毫秒数。 */
  readonly leaseMs: number;
  /** 心跳间隔；缺省为租约的 1/3。 */
  readonly heartbeatMs?: number | undefined;
  /** 续租或 fencing 失败时通知持有者停止继续写入。 */
  readonly onLost?: (() => void) | undefined;
}

/**
 * 应用运行层长租约：复用内核 FileLock 的原子获取/接管/fencing，只补应用一直需要的
 * 心跳定时器和丢失状态；不自行实现锁协议。
 */
export class RuntimeLease {
  private readonly lock: FileLock;
  private readonly heartbeatMs: number;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private held = false;
  private compromised = false;
  private ownerEpoch = 0;
  private readonly onLost: (() => void) | undefined;

  /** @param options 目标、租约和丢失回调。 */
  public constructor(options: RuntimeLeaseOptions) {
    this.lock = new FileLock(options.target, { waitMs: 0, leaseMs: options.leaseMs });
    this.heartbeatMs = Math.max(
      25,
      Math.floor(options.heartbeatMs ?? Math.max(25, options.leaseMs / 3)),
    );
    this.onLost = options.onLost;
  }

  /** 单次非阻塞获取；成功即启动心跳。 */
  public acquire(): boolean {
    if (this.held) return true;
    this.compromised = false;
    if (!this.lock.tryAcquire()) return false;
    this.ownerEpoch = this.lock.holder()?.token ?? 0;
    this.held = true;
    this.heartbeat = setInterval(() => {
      if (!this.lock.renew()) this.lose();
    }, this.heartbeatMs);
    this.heartbeat.unref?.();
    return true;
  }

  /** 写前 fencing；锁被接管或已丢失时抛错并停止心跳。 */
  public guard(): void {
    if (!this.held || this.compromised) {
      throw new AppError({ code: 'conflict', message: AppText.t('运行租约已失效') });
    }
    try {
      this.lock.assertHeld();
    } catch {
      this.lose();
      throw RuntimeLease.lostError();
    }
  }

  /** 释放本实例租约；只释放自己持有且 token 匹配的锁。 */
  public release(): void {
    if (this.heartbeat !== undefined) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    if (this.held) this.lock.release();
    this.held = false;
  }

  /** 当前磁盘持有者（诊断/运行态查询；可能已过期，仅用于展示与冲突说明）。 */
  public holder(): ReturnType<FileLock['holder']> {
    return this.lock.holder();
  }

  /** 获取时的 fencing epoch（释放后仍保留供日志）。 */
  public get epoch(): number {
    return this.ownerEpoch;
  }

  /** 本实例是否仍自信持有租约（不代替 guard）。 */
  public get healthy(): boolean {
    return this.held && !this.compromised;
  }

  /** 是否因续租或 fencing 失败而丢失；正常 release 不算丢失。 */
  public get lost(): boolean {
    return this.compromised;
  }

  /** 标记丢失并停止心跳；回调只触发一次。 */
  private lose(): void {
    if (this.compromised) return;
    this.compromised = true;
    if (this.heartbeat !== undefined) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    this.held = false;
    try {
      this.onLost?.();
    } catch {
      // The lease is already revoked and fenced. Listener teardown must neither mask guard's
      // conflict nor escape the heartbeat timer and terminate the host process.
    }
  }

  private static lostError(): AppError {
    return new AppError({ code: 'conflict', message: AppText.t('运行租约已失效') });
  }
}

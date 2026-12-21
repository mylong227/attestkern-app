import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { AttestHome } from '../../../host/kernel/util.ts';
import { RuntimeLease } from './RuntimeLease.ts';

/** 会话租约存活层选项。 */
export interface SessionLeaseManagerOptions {
  /** 已解析的 ATTESTKERN_HOME 根；缺省走 AttestHome.dir()，不会再追加 .attestkern。 */
  readonly home?: string | undefined;
  readonly leaseMs?: number | undefined;
  readonly heartbeatMs?: number | undefined;
  readonly onLost?: ((sessionId: string) => void) | undefined;
  readonly onConflict?: ((sessionId: string) => void) | undefined;
}

/** 单个跨进程会话租约句柄。 */
export interface SessionLease {
  readonly sessionId: string;
  readonly epoch: number;
  /** 写前 fencing；发现被接管抛错。 */
  guard(): void;
  /** 释放本次会话租约（幂等）。 */
  release(): void;
}

/** 会话运行态摘要（诊断/列表用；不暴露锁路径）。 */
export interface SessionLeaseHolder {
  readonly pid: number;
  readonly host: string;
  readonly epoch: number;
}

/**
 * 跨工作区、跨进程的会话单飞锁。会话 id 只以哈希进入路径，不把用户内容写入锁目录。
 */
export class SessionLeaseManager {
  private readonly home: string;
  private readonly leaseMs: number;
  private readonly heartbeatMs: number | undefined;
  private readonly onLost: ((sessionId: string) => void) | undefined;
  private readonly onConflict: ((sessionId: string) => void) | undefined;

  /** @param options 归属根、租约参数与丢失回调。 */
  public constructor(options: SessionLeaseManagerOptions = {}) {
    this.home = options.home === undefined ? AttestHome.dir() : options.home;
    this.leaseMs = Math.max(100, options.leaseMs ?? 30_000);
    this.heartbeatMs = options.heartbeatMs;
    this.onLost = options.onLost;
    this.onConflict = options.onConflict;
  }

  /** 尝试获取会话租约；已有持有者返回 null，不自旋等待。 */
  public acquire(sessionId: string): SessionLease | null {
    if (sessionId.trim() === '') return null;
    const lease = this.newLease(sessionId);
    if (!lease.acquire()) {
      try {
        this.onConflict?.(sessionId);
      } catch {
        // 冲突观察者失败不能改变拒绝结果，也不能释放仍由其他持有者持有的会话锁。
      }
      return null;
    }
    return {
      sessionId,
      epoch: lease.epoch,
      guard: () => lease.guard(),
      release: () => lease.release(),
    };
  }

  /** 返回当前磁盘持有者摘要；过期锁仍可能在下次获取时被原子接管。 */
  public holder(sessionId: string): SessionLeaseHolder | undefined {
    if (sessionId.trim() === '') return undefined;
    const owner = this.newLease(sessionId).holder();
    return owner === undefined
      ? undefined
      : { pid: owner.pid, host: owner.host, epoch: owner.token };
  }

  /** 构造会话租约；session id 哈希后作路径，避免路径分隔符与信息泄漏。 */
  private newLease(sessionId: string): RuntimeLease {
    const hash = createHash('sha256').update(sessionId).digest('hex');
    return new RuntimeLease({
      target: join(this.home, 'locks', 'sessions', hash),
      leaseMs: this.leaseMs,
      ...(this.heartbeatMs !== undefined ? { heartbeatMs: this.heartbeatMs } : {}),
      onLost: () => this.onLost?.(sessionId),
    });
  }
}

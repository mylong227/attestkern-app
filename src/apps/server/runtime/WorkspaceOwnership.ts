import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AppText } from '../../i18n/AppText.ts';
import { AttestHome, WorkspaceIdentity } from '../../../host/kernel/util.ts';
import { RuntimeLease } from './RuntimeLease.ts';
import { WorkspaceOwnershipConflict } from './WorkspaceOwnershipConflict.ts';
import { AppError } from './AppError.ts';

/** 进程运行角色：只有 owner 可以执行变更；read-only 共享持久快照。 */
export type RuntimeRole = 'owner' | 'read-only';

/** 工作区所有权状态（供健康/诊断展示）。 */
export interface WorkspaceOwnershipStatus {
  readonly role: RuntimeRole;
  readonly workspace: string;
  readonly epoch: number | undefined;
  readonly held: boolean;
  readonly compromised: boolean;
}

/** 工作区所有权选项。 */
export interface WorkspaceOwnershipOptions {
  readonly root: string;
  readonly role?: RuntimeRole | undefined;
  readonly home?: string | undefined;
  readonly leaseMs?: number | undefined;
  readonly heartbeatMs?: number | undefined;
  readonly onLost?: (() => void) | undefined;
}

/**
 * 工作区唯一执行所有者。锁位于 ATTESTKERN_HOME，不污染用户仓库；租约丢失只标记并通知，
 * 后续关键入口由 assertHeld 拒绝继续写入。
 */
export class WorkspaceOwnership {
  public readonly home: string;
  public readonly role: RuntimeRole;
  private root: string;
  private lease: RuntimeLease | undefined;
  private lostHandler: (() => void) | undefined;
  private readonly leaseMs: number;
  private readonly heartbeatMs: number | undefined;

  /** @param options 工作区、角色、归属根与租约参数。 */
  public constructor(options: WorkspaceOwnershipOptions) {
    this.root = WorkspaceOwnership.canonical(options.root);
    this.role = options.role ?? 'owner';
    this.home = options.home === undefined ? AttestHome.dir() : resolve(options.home);
    this.leaseMs = Math.max(100, options.leaseMs ?? 30_000);
    this.heartbeatMs = options.heartbeatMs;
    this.lostHandler = options.onLost;
    if (this.role === 'owner') this.lease = this.newLease(this.root);
  }

  /** 获取当前工作区所有权；owner 冲突立即抛错，read-only 无需取锁。 */
  public acquire(): void {
    if (this.role !== 'owner') return;
    const lease = this.lease ?? this.newLease(this.root);
    if (!lease.acquire()) throw new WorkspaceOwnershipConflict(this.root);
    this.lease = lease;
  }

  /** 把现有所有者原子切换到新工作区；新锁失败时仍保留旧锁，不制造无主空窗。 */
  public switchTo(root: string): void {
    const next = WorkspaceOwnership.canonical(root);
    if (WorkspaceIdentity.same(next, this.root)) {
      this.root = next;
      return;
    }
    if (this.role !== 'owner') {
      this.root = next;
      return;
    }
    const candidate = this.newLease(next);
    if (!candidate.acquire()) throw new WorkspaceOwnershipConflict(next);
    const previous = this.lease;
    this.lease = candidate;
    this.root = next;
    previous?.release();
  }

  /** 每次 owner 写入/分发前核对 fencing；read-only 由 RPC 策略拒绝变更。 */
  public assertHeld(): void {
    if (this.role !== 'owner') return;
    try {
      this.lease?.guard();
      if (this.lease === undefined) {
        throw new AppError({ code: 'conflict', message: AppText.t('未获取工作区所有权') });
      }
    } catch {
      throw new AppError({
        code: 'conflict',
        message: AppText.t('工作区所有权租约已失效，请重启服务'),
      });
    }
  }

  /** 登记租约丢失回调；后续注册覆盖此前回调。 */
  public setLostHandler(handler: (() => void) | undefined): void {
    this.lostHandler = handler;
  }

  /** 释放所有权；关闭幂等。 */
  public release(): void {
    this.lease?.release();
  }

  /** 健康与诊断快照；不暴露锁路径或 owner pid/host。 */
  public status(): WorkspaceOwnershipStatus {
    return {
      role: this.role,
      workspace: this.root,
      epoch: this.lease?.epoch,
      held: this.role === 'read-only' || this.lease?.healthy === true,
      compromised: this.lease?.lost === true,
    };
  }

  /** 当前规范化工作区根。 */
  public currentRoot(): string {
    return this.root;
  }

  /** 为某工作区创建租约；锁目录仅由规范化身份哈希决定。 */
  private newLease(root: string): RuntimeLease {
    const identity = WorkspaceOwnership.identityOf(root);
    const hash = createHash('sha256').update(identity).digest('hex');
    const target = join(this.home, 'locks', 'workspaces', hash);
    return new RuntimeLease({
      target,
      leaseMs: this.leaseMs,
      ...(this.heartbeatMs !== undefined ? { heartbeatMs: this.heartbeatMs } : {}),
      onLost: () => this.lostHandler?.(),
    });
  }

  /** 规范化并解析现有路径；Windows 比较键统一小写。 */
  private static canonical(raw: string): string {
    const normalized = WorkspaceIdentity.normalize(raw);
    let physical = normalized;
    try {
      if (normalized !== '' && existsSync(normalized)) {
        physical = WorkspaceIdentity.normalize(realpathSync.native(normalized));
      }
    } catch {
      physical = normalized;
    }
    return /^[A-Za-z]:/.test(physical) ? physical[0]!.toUpperCase() + physical.slice(1) : physical;
  }

  /** 身份键：Windows 路径大小写不敏感，POSIX 保持大小写语义。 */
  private static identityOf(root: string): string {
    return /^[A-Za-z]:/.test(root) ? root.toLowerCase() : root;
  }
}

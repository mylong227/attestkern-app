import { AppText } from '../../../i18n/AppText.ts';
import { AppError } from '../../runtime/AppError.ts';
import type { StoragePort } from '../../../../host/kernel/contracts.ts';
import { invalidateEventsCache } from './SessionEventsCache.ts';
import { CheckpointManager } from '../../../../host/kernel/core.ts';
import { GitWorkspaceSnapshot } from '../../../../host/kernel/adapters-misc.ts';

/** SessionCheckpoints 构造选项。 */
export interface SessionCheckpointsOptions {
  /** 会话存储端口（检查点索引落在此，复用会话同一份存储）。 */
  readonly storage: StoragePort;
  /**
   * 工作区根（检查点文件快照还原用；缺省回退进程当前目录）。
   *
   * 支持 getter：切换项目后检查点必须跟随**当前**根，不能用服务启动时的那份快照——
   * 否则切到 B 项目后创建的检查点仍拍 A 项目，回滚会跨项目覆盖文件。
   */
  readonly workspaceRoot?: string | (() => string) | undefined;
  /**
   * 取得会话运行锁（与 rewind / 压缩同一口径）；缺省不校验。
   *
   * 回滚会还原事件流与工作区文件，运行中的回合会继续写盘/写文件——两者叠加会互相覆盖。
   */
  readonly tryAcquire?: ((sessionId: string) => boolean | Promise<boolean>) | undefined;
  /** 快照/还原前核对跨进程 fencing；缺省兼容纯单测。 */
  readonly guard?: ((sessionId: string) => void) | undefined;
  /** 释放会话运行锁。 */
  readonly release?: ((sessionId: string) => void) | undefined;
}

/**
 * 会话检查点领域服务：列出 / 创建 / 回滚（对话 + 代码）。
 *
 * 惰性构造 `CheckpointManager`：复用会话 StoragePort 存索引 + Git 文件快照适配器还原代码，
 * 每次调用重建（管理器无长驻状态，避免跨会话串味）。
 */
export class SessionCheckpoints {
  /**
   * @param options 已解析配置与工作区根。
   */
  public constructor(private readonly options: SessionCheckpointsOptions) {}

  /**
   * 列出某会话的全部检查点。
   * @param params RPC 参数，需非空 `sessionId`。
   * @returns `{ sessionId, checkpoints }`。
   * @throws sessionId 缺失或为空时。
   */
  public async list(params: Record<string, unknown>): Promise<unknown> {
    const sessionId = params['sessionId'];
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw AppError.validation(AppText.t('checkpoint.list 需要 sessionId'));
    }
    const list = await this.manager().list(sessionId);
    return { sessionId, checkpoints: list };
  }

  /**
   * 为某会话创建检查点（对话索引 + 代码快照）。
   * @param params RPC 参数，需非空 `sessionId` 与非空 `label`。
   * @returns `{ ok: true, checkpoint }`。
   * @throws sessionId/label 缺失或为空时。
   */
  public async create(params: Record<string, unknown>): Promise<unknown> {
    const sessionId = params['sessionId'];
    const label = params['label'];
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw AppError.validation(AppText.t('checkpoint.create 需要 sessionId'));
    }
    if (typeof label !== 'string' || label.length === 0) {
      throw AppError.validation(AppText.t('checkpoint.create 需要 label'));
    }
    const acquire = this.options.tryAcquire;
    if (acquire !== undefined && !(await acquire(sessionId))) {
      throw AppError.conflict(AppText.t('会话正在运行，无法创建检查点'));
    }
    try {
      this.options.guard?.(sessionId);
      const checkpoint = await this.manager().snapshot(sessionId, label);
      this.options.guard?.(sessionId);
      return { ok: true, checkpoint };
    } finally {
      if (acquire !== undefined) this.options.release?.(sessionId);
    }
  }

  /**
   * 回滚到某会话的检查点（缺省回滚到最近一个）。
   * @param params RPC 参数，需非空 `sessionId`；可选 `label`。
   * @returns `{ ok: true, checkpoint }`。
   * @throws sessionId 缺失或为空时。
   */
  public async rollback(params: Record<string, unknown>): Promise<unknown> {
    const sessionId = params['sessionId'];
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw AppError.validation(AppText.t('checkpoint.rollback 需要 sessionId'));
    }
    const label = typeof params['label'] === 'string' ? params['label'] : undefined;
    const acquire = this.options.tryAcquire;
    if (acquire !== undefined && !(await acquire(sessionId))) {
      throw AppError.conflict(AppText.t('会话正在运行，无法回滚检查点'));
    }
    try {
      this.options.guard?.(sessionId);
      const checkpoint = await this.manager().rollback(sessionId, label);
      this.options.guard?.(sessionId);
      // B1：检查点回滚会还原（可能被截断过的）事件流——读档缓存失效。
      invalidateEventsCache(sessionId);
      return { ok: true, checkpoint };
    } finally {
      if (acquire !== undefined) this.options.release?.(sessionId);
    }
  }

  /**
   * 惰性构造检查点管理器（复用会话 StoragePort + Git 文件快照适配器）。
   * @returns 新的 CheckpointManager 实例。
   */
  private manager(): CheckpointManager {
    const configured = this.options.workspaceRoot;
    const workspaceRoot =
      typeof configured === 'function' ? configured() : (configured ?? process.cwd());
    return new CheckpointManager(this.options.storage, {
      snapshotter: new GitWorkspaceSnapshot(),
      workspaceRoot,
    });
  }
}

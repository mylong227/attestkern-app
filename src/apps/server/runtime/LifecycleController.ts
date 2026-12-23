import { AppError } from './AppError.ts';
import { AppText } from '../../i18n/AppText.ts';
import { SecretRedactor } from '../../../host/kernel/util.ts';

/** 进程生命周期状态：draining 后拒绝新的变更操作。 */
const LIFECYCLE_STATES = {
  created: 'created', starting: 'starting', ready: 'ready', draining: 'draining',
  stopping: 'stopping', stopped: 'stopped', failed: 'failed',
} as const;

export type LifecycleState =
  | 'created'
  | 'starting'
  | 'ready'
  | 'draining'
  | 'stopping'
  | 'stopped'
  | 'failed';

/** 可公开的组件就绪摘要。 */
export interface LifecycleSnapshot {
  readonly state: LifecycleState;
  readonly accepting: boolean;
  readonly draining: boolean;
  readonly reason: string | undefined;
  readonly changedAt: string;
  readonly traceId: string | undefined;
  readonly readinessComponents: Readonly<Record<string, boolean>>;
}

/** 允许的状态迁移表；同态调用按幂等处理，不在表内的迁移一律拒绝。 */
const ALLOWED_TRANSITIONS: Readonly<Record<LifecycleState, readonly LifecycleState[]>> = {
  created: ['starting', 'failed'],
  starting: ['ready', 'draining', 'stopping', 'failed'],
  ready: ['draining', 'stopping', 'failed'],
  draining: ['stopping', 'stopped', 'failed'],
  stopping: ['stopped', 'failed'],
  stopped: [],
  failed: [],
};

/** 可公开诊断字段的最大长度（reason 还须经凭据打码）。 */
const MAX_REASON_CHARS = 200;
const MAX_TRACE_CHARS = 128;

/**
 * 生命周期控制器：桌面壳、CLI serve 与嵌入 API 共用同一 draining 状态。
 * 只负责状态与组件就绪聚合；不直接做 I/O，也不承担存储关闭。
 * 状态机：created → starting → ready → draining → stopping → stopped；任何阶段启动失败进入 failed。
 * 终止态（stopped/failed）不可回到可接单状态，后续迁移必须由调用方显式创建新实例。
 */
export class LifecycleController {
  private state: LifecycleState = 'created';
  private reason: string | undefined;
  private changedAt = new Date().toISOString();
  private traceId: string | undefined;
  private readonly components = new Map<string, () => boolean>();

  /** 注册（或替换）一个只读组件健康探针；探针异常按 false 计，不向外抛错。 */
  public registerComponent(name: string, probe: () => boolean): void {
    this.components.set(name, probe);
  }

  /** created → starting（同态幂等；已就绪或终止后不可重新启动）。 */
  public markStarting(): void {
    this.transition(LIFECYCLE_STATES.starting);
  }

  /** 仅允许 created/stopped/failed 进入新建态，用于同一对象的显式复位；运行中拒绝。 */
  public markCreated(): void {
    if (this.state === LIFECYCLE_STATES.created) {
      this.traceId = undefined;
      return;
    }
    if (!LifecycleController.isTerminal(this.state)) {
      throw LifecycleController.illegal(this.state, 'created');
    }
    this.state = LIFECYCLE_STATES.created;
    this.reason = undefined;
    this.traceId = undefined;
    this.changedAt = new Date().toISOString();
  }

  /** starting → ready（同态幂等）。 */
  public markReady(): void {
    this.transition(LIFECYCLE_STATES.ready);
    this.reason = undefined;
  }

  /**
   * 进入 draining：立即不再接新变更；幂等。
   * 已处于 draining/stopping/stopped/failed 时只保留首次原因与追踪标识，不再回退或重新开放。
   */
  public beginDrain(reason: string, traceId?: string): void {
    if (this.state === LIFECYCLE_STATES.draining || this.state === LIFECYCLE_STATES.stopping || this.state === LIFECYCLE_STATES.stopped || this.state === LIFECYCLE_STATES.failed) {
      return;
    }
    this.transition('draining', {
      reason: LifecycleController.safeReason(reason, 'draining'),
      traceId: LifecycleController.safeTrace(traceId),
    });
  }

  /** draining/starting/ready → stopping（同态幂等；终止态拒绝）。 */
  public markStopping(): void {
    this.transition(LIFECYCLE_STATES.stopping);
  }

  /** draining/stopping → stopped；已停止时幂等，failed 保持失败事实（不悄悄改为 stopped）。 */
  public finishStopped(): void {
    if (this.state === LIFECYCLE_STATES.failed) return;
    this.transition('stopped');
  }

  /** 进入失败终止态；已停止或已失败时保留首次失败事实（幂等）。 */
  public markFailed(reason: string): void {
    if (this.state === LIFECYCLE_STATES.stopped || this.state === LIFECYCLE_STATES.failed) {
      throw LifecycleController.illegal(this.state, 'failed');
    }
    this.transition(LIFECYCLE_STATES.failed, { reason: LifecycleController.safeReason(reason, 'failed') });
  }

  public get current(): LifecycleState {
    return this.state;
  }

  public get isDraining(): boolean {
    return this.state === LIFECYCLE_STATES.draining || this.state === LIFECYCLE_STATES.stopping || this.state === LIFECYCLE_STATES.stopped || this.state === LIFECYCLE_STATES.failed;
  }

  /** 只有完全就绪的实例才接新变更；starting/created/draining/终止态均拒绝。 */
  public get accepting(): boolean {
    return this.state === LIFECYCLE_STATES.ready;
  }

  /** 新变更入口的统一闸门；任何非 ready 状态都抛出 unavailable，绝不侧漏半就绪实例。 */
  public assertAccepting(): void {
    if (this.accepting) return;
    throw AppError.unavailable(
      this.state === LIFECYCLE_STATES.draining || this.state === LIFECYCLE_STATES.stopping
        ? AppText.t('服务正在关闭，不再接收新的变更操作')
        : this.state === LIFECYCLE_STATES.created || this.state === LIFECYCLE_STATES.starting
          ? AppText.t('服务尚未就绪或已停止')
          : AppText.t('服务已停止或失败，不再接收新的变更操作'),
    );
  }

  /** 生成可公开的健康摘要；组件探针异常按 false，不泄露异常文本。 */
  public snapshot(): LifecycleSnapshot {
    const components: Record<string, boolean> = {};
    for (const [name, probe] of this.components) {
      try {
        Object.defineProperty(components, name, {
          value: probe() === true, enumerable: true, writable: true, configurable: true,
        });
      } catch {
        Object.defineProperty(components, name, {
          value: false, enumerable: true, writable: true, configurable: true,
        });
      }
    }
    return {
      state: this.state,
      accepting: this.accepting,
      draining: this.isDraining,
      reason: this.reason,
      changedAt: this.changedAt,
      traceId: this.traceId,
      readinessComponents: components,
    };
  }

  private transition(
    next: LifecycleState,
    fields?: { readonly reason?: string | undefined; readonly traceId?: string | undefined },
  ): void {
    if (next === this.state) return;
    const allowed = ALLOWED_TRANSITIONS[this.state];
    if (!allowed.includes(next)) {
      throw LifecycleController.illegal(this.state, next);
    }
    this.state = next;
    if (fields !== undefined) {
      if ('reason' in fields) this.reason = fields.reason;
      if ('traceId' in fields) this.traceId = fields.traceId;
    }
    this.changedAt = new Date().toISOString();
  }

  private static isTerminal(state: LifecycleState): boolean {
    return state === LIFECYCLE_STATES.stopped || state === LIFECYCLE_STATES.failed;
  }

  private static illegal(from: LifecycleState, to: LifecycleState): AppError {
    return AppError.conflict(
      AppText.t('生命周期状态不允许从 {from} 转换为 {to}', { from, to }),
    );
  }

  private static safeReason(reason: string, fallback: string): string {
    const redacted = SecretRedactor.redactText(reason.trim() || fallback);
    return redacted.length > MAX_REASON_CHARS ? redacted.slice(0, MAX_REASON_CHARS) : redacted;
  }

  private static safeTrace(traceId: string | undefined): string | undefined {
    if (traceId === undefined) return undefined;
    const trimmed = traceId.trim();
    if (trimmed === '') return undefined;
    return trimmed.length > MAX_TRACE_CHARS ? trimmed.slice(0, MAX_TRACE_CHARS) : trimmed;
  }
}

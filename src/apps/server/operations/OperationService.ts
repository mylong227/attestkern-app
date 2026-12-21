import {
  OPERATION_KIND_TURN,
  OPERATION_STATES,
  OPERATION_STATE_VALUES,
  type OperationState,
  type OperationView,
} from '@attestkern/app-contracts';
import { Id, log } from '../../../host/kernel/util.ts';
import { AppError } from '../runtime/AppError.ts';
import { AppText } from '../../i18n/AppText.ts';
import { RequestContext, type AppRequestContext } from '../runtime/RequestContext.ts';
import type { OperationsRepository, OperationRecord } from './OperationsRepository.ts';
import { OpenOutboxPublisher } from '../storage/OpenOutboxPublisher.ts';

export interface OperationServiceDeps {
  readonly repository: OperationsRepository;
  readonly workspaceId: () => string;
  readonly workspaceRoot: () => string;
  readonly ownerEpoch: () => number;
  readonly execute: (operation: OperationRecord, signal: AbortSignal) => Promise<unknown>;
  readonly cancelExecution: (operation: OperationRecord) => void;
  readonly notify: (event: string, params: Record<string, unknown>) => void;
  readonly maxTurnMs?: number | undefined;
}

/**
 * 持久化操作服务：RPC 只负责启动/查询/取消；真实执行继续由业务用例完成。
 * 重复 start 命中幂等键返回原操作；断连不取消；只有显式 cancel 才请求协作取消。
 */
export class OperationService {
  private readonly controllers = new Map<string, { abort: AbortController; timedOut: boolean }>();
  private readonly started = new Set<string>();
  private readonly recovered: OperationRecord[] = [];
  private closed = false;
  private readonly outbox: OpenOutboxPublisher;

  public constructor(private readonly deps: OperationServiceDeps) {
    this.outbox = new OpenOutboxPublisher(deps.repository, deps.notify, deps.workspaceId);
  }

  public async start(params: Record<string, unknown>, supplied?: AppRequestContext): Promise<OperationView> {
    const context = supplied ?? RequestContext.current();
    if (params['kind'] !== OPERATION_KIND_TURN) throw AppError.validation('当前仅支持 start kind=turn');
    const rawKind = OPERATION_KIND_TURN;
    const rawInput = params['input'];
    if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
      throw AppError.validation('input 必须是对象');
    }
    const input = { ...(rawInput as Record<string, unknown>) };
    if (typeof input['prompt'] !== 'string' || input['prompt'].trim() === '') {
      throw AppError.validation('input.prompt 必须是非空字符串');
    }
    if (input['threadId'] !== undefined && (typeof input['threadId'] !== 'string' || input['threadId'].length > 200)) {
      throw AppError.validation('input.threadId 必须是不超过 200 字符的字符串');
    }
    const idempotencyKey = typeof params['idempotencyKey'] === 'string' ? params['idempotencyKey'].trim() : '';
    if (idempotencyKey.length > 128) throw AppError.validation('idempotencyKey 过长');
    if (idempotencyKey === '') throw AppError.validation('idempotencyKey 必须提供');
    const threadId = typeof input['threadId'] === 'string' && input['threadId'].trim() !== ''
      ? input['threadId']
      : Id.id('sess');
    input['threadId'] = threadId;
    let started: { readonly operation: OperationRecord; readonly created: boolean };
    const correlation = context === undefined ? {} : { requestId: context.requestId, traceId: context.traceId };
    try {
      started = this.deps.repository.start({
        workspaceId: this.deps.workspaceId(),
        workspaceRoot: this.deps.workspaceRoot(),
        kind: rawKind,
        idempotencyKey,
        sessionId: threadId,
        targetType: 'session',
        targetId: threadId,
        input,
        ownerEpoch: this.deps.ownerEpoch(),
        correlation,
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw AppError.fromUnknown(error);
    }
    // 新操作与遗留操作都在提交后用持久 outbox 补发；通知失败不回滚 committed 事实。
    if (started.created) this.outbox.flush();
    const view = this.deps.repository.toView(started.operation);
    if (started.created) {
      const captured = context ?? RequestContext.create();
      const snapshot: AppRequestContext = {
        requestId: captured.requestId,
        traceId: captured.traceId,
        traceparent: captured.traceparent,
        deadlineAt: undefined,
        signal: new AbortController().signal,
      };
      queueMicrotask(() => {
        if (this.closed) return;
        this.started.add(started.operation.id);
        void RequestContext.run(snapshot, () => log.withTrace(snapshot.traceId, async () => {
          try {
            await this.run(started.operation.id);
          } catch (error) {
            log.warn('operation.runner.failed', {
              operationId: started.operation.id,
              errorCode: AppError.fromUnknown(error).appCode,
            });
          }
        }));
      });
    }
    return view;
  }

  public get(id: string): OperationView {
    return this.deps.repository.toView(this.deps.repository.requireForWorkspace(id, this.deps.workspaceId()));
  }

  public list(params: Record<string, unknown>): { readonly items: OperationView[]; readonly nextCursor?: string } {
    const rawState = typeof params['state'] === 'string' ? params['state'] : undefined;
    const state = rawState === undefined ? undefined : OPERATION_STATE_VALUES.find((value) => value === rawState);
    if (rawState !== undefined && state === undefined) throw AppError.validation('无效的 state');
    const page = this.deps.repository.list({
      workspaceId: this.deps.workspaceId(),
      ...(typeof params['sessionId'] === 'string' && params['sessionId'] !== ''
        ? { sessionId: params['sessionId'] }
        : {}),
      ...(state === undefined ? {} : { state }),
      ...(typeof params['limit'] === 'number' ? { limit: params['limit'] } : {}),
      ...(typeof params['cursor'] === 'string' ? { cursor: params['cursor'] } : {}),
    });
    return {
      items: page.items.map((item) => this.deps.repository.toView(item)),
      ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
    };
  }

  public events(id: string, params: Record<string, unknown>):
    { readonly operation: OperationView; readonly events: ReturnType<OperationsRepository['events']>; readonly nextAfter: number } {
    const operation = this.deps.repository.requireForWorkspace(id, this.deps.workspaceId());
    const after = typeof params['after'] === 'number' && Number.isFinite(params['after']) && params['after'] >= 0
      ? Math.floor(params['after']) : 0;
    const rawLimit = typeof params['limit'] === 'number' && Number.isFinite(params['limit'])
      ? Math.floor(params['limit']) : 100;
    const limit = Math.max(1, Math.min(500, rawLimit));
    const events = this.deps.repository.events(id, after, limit);
    return {
      operation: this.deps.repository.toView(operation),
      events,
      nextAfter: events.at(-1)?.seq ?? after,
    };
  }

  /** 请求取消：只发出取消意图；真实终态由 runner 或 queued 短路径写入。 */
  public cancel(id: string, expectedVersion?: number, supplied?: AppRequestContext): OperationView {
    const active = supplied ?? RequestContext.current();
    const correlation = active === undefined ? {} : { requestId: active.requestId, traceId: active.traceId };
    const current = this.deps.repository.requireForWorkspace(id, this.deps.workspaceId());
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw AppError.conflict('操作版本已变化，请刷新后重试');
    }
    if (current.state === OPERATION_STATES.needsReconciliation) {
      throw AppError.conflict(AppText.t('操作结果未知，需先核对外部副作用，不能直接取消'));
    }
    if (['succeeded', 'failed', 'canceled', 'interrupted'].includes(current.state)) {
      return this.deps.repository.toView(current);
    }
    if (current.state === OPERATION_STATES.canceling) return this.deps.repository.toView(current);
    if (current.state === OPERATION_STATES.queued) {
      const canceled = this.deps.repository.transition(id, current.version, 'canceled', {
        error: { code: 'aborted', message: AppText.t('操作在开始前已取消'), retryable: false, effect: 'none' },
      }, correlation);
      this.outbox.flush();
      return this.deps.repository.toView(canceled);
    }
    const canceling = this.deps.repository.transition(id, current.version, 'canceling', {}, correlation);
    this.outbox.flush();
    this.abortLocal(id);
    try {
      this.deps.cancelExecution(canceling);
    } catch {
      log.warn('operation.cancel.dispatch_failed', { operationId: id });
    }
    return this.deps.repository.toView(canceling);
  }

  /** 仅对“未开始副作用”或“明确失败且 effect=none”的操作重试；复用确定性幂等键。 */
  public retry(id: string, context?: AppRequestContext): Promise<OperationView> {
    const source = this.deps.repository.requireForWorkspace(id, this.deps.workspaceId());
    const safe = source.state === OPERATION_STATES.interrupted
      || (source.state === OPERATION_STATES.failed && source.error?.effect === 'none')
      || source.state === OPERATION_STATES.queued;
    if (!safe) {
      throw AppError.conflict('操作可能已产生副作用或仍在运行，不能自动重试');
    }
    return this.start({
      kind: source.kind,
      input: source.input,
      idempotencyKey: `retry:${source.id}`,
    }, context);
  }

  /** 从持久层恢复遗留操作（启动时调用）；持久 outbox 统一发布提醒，不重复发送。 */
  public recover(): number {
    const count = this.deps.repository.recover(this.deps.workspaceId(), this.deps.ownerEpoch());
    this.recovered.length = 0;
    for (const row of this.deps.repository.recoveryCandidates(this.deps.workspaceId(), this.deps.ownerEpoch())) {
      this.recovered.push(row);
    }
    this.outbox.flush();
    return count;
  }

  public get isHealthy(): boolean { return !this.closed && this.deps.repository.isOpen; }

  public async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.abortAllLocally();
    // 先持久化所有未开始意图，避免关闭与微任务间启动竞争。轮询覆盖当前非终态；
    // 未启动的排队项立即取消，其余只发取消意图而不伪造“已停止”。
    for (const operation of this.deps.repository.activeForWorkspace(this.deps.workspaceId())) {
      if (operation.state !== OPERATION_STATES.queued) continue;
      try {
        this.deps.repository.transition(operation.id, operation.version, 'canceled', {
          error: {
            code: 'unavailable', message: '服务关闭，操作未开始执行；可显式重试', retryable: true, effect: 'none',
          },
        });
      } catch {
        /* 执行器可能已抢先写入终态 */
      }
    }
    this.outbox.flush();
    for (const operation of this.deps.repository.activeForWorkspace(this.deps.workspaceId())) {
      if (operation.state === OPERATION_STATES.running || operation.state === OPERATION_STATES.waitingInput) {
        try { this.cancel(operation.id, operation.version); } catch { /* 状态竞争由执行器收口 */ }
      }
    }
    this.outbox.flush();
    // 等待执行器完成收尾，由它们写入 canceled/failed 并保留真实副作用状态。
    const deadline = Date.now() + 2_000;
    while (this.controllers.size > 0 && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
    // 来不及收尾的执行不冒充 canceled（外部可能已生效），而是显式留下需核对事实。
    for (const operation of this.deps.repository.activeForWorkspace(this.deps.workspaceId())) {
      if (operation.state === OPERATION_STATES.queued) {
        try {
          this.deps.repository.transition(operation.id, operation.version, 'interrupted', {
            error: { code: 'unavailable', message: '服务关闭前操作尚未开始；可显式重试', retryable: false, effect: 'none' },
          });
        } catch { /* 由执行器写入终态 */ }
      } else if (operation.state !== OPERATION_STATES.needsReconciliation) {
        try {
          this.deps.repository.transition(operation.id, operation.version, 'needs_reconciliation', {
            error: {
              code: 'unavailable',
              message: AppText.t('服务关闭时执行仍未完成；外部副作用未知，须核对结果'),
              retryable: false,
              effect: 'possible',
            },
          });
        } catch { /* 终态由并发执行器抢占 */ }
      }
    }
    this.controllers.clear();
    this.outbox.flush();
  }

  public get pendingCount(): number { return this.controllers.size + this.started.size; }

  /**
   * 兼容同步 RPC 使用：只等待操作到达终态，不因客户端断连而取消操作。
   * 轮询持久状态（SQLite），不依赖 SSE 事实源；超时返回当前快照供调用方报告未决。
   */
  public async awaitTerminal(
    id: string,
    signal?: AbortSignal,
    timeoutMs = this.deps.maxTurnMs ?? 30 * 60_000,
  ): Promise<OperationView> {
    this.deps.repository.requireForWorkspace(id, this.deps.workspaceId());
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const current = this.deps.repository.requireForWorkspace(id, this.deps.workspaceId());
      if (['succeeded', 'failed', 'canceled', 'interrupted', 'needs_reconciliation'].includes(current.state)) {
        return this.deps.repository.toView(current);
      }
      if (Date.now() >= deadline) {
        throw new AppError({
          code: 'timeout',
          message: AppText.t('操作仍在执行，当前状态：{state}', { state: current.state }),
          operationId: id,
          effect: 'possible',
        });
      }
      if (signal?.aborted === true) {
        throw new AppError({
          code: 'aborted',
          message: AppText.t('等待连接已断开；操作仍独立执行，可通过 operations.get 恢复'),
          operationId: id,
          effect: 'possible',
        });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
  }

  /** 取消所有本地正在执行的操作（关闭阶段；持久化终态由 runner 写入）。 */
  public abortAllLocally(): void {
    for (const [id, entry] of this.controllers) {
      entry.abort.abort();
      try { this.cancel(id); } catch { /* 终态竞争或已关闭 */ }
    }
  }

  public async run(id: string): Promise<void> {
    const initial = this.deps.repository.require(id);
    if (this.closed || !this.started.delete(id)) {
      if (this.closed) this.started.delete(id);
      return;
    }
    if (initial.state !== OPERATION_STATES.queued || this.closed) {
      if (this.closed && initial.state === OPERATION_STATES.queued) {
        this.deps.repository.transition(initial.id, initial.version, 'interrupted', {
          error: { code: 'unavailable', message: AppText.t('服务关闭前操作尚未开始，可显式重试'), retryable: false, effect: 'none' },
        });
        this.outbox.flush();
      }
      return;
    }
    const controller = new AbortController();
    const entry = { abort: controller, timedOut: false };
    this.controllers.set(id, entry);
    const timeoutMs = this.deps.maxTurnMs ?? 30 * 60_000;
    const timer = setTimeout(() => {
      entry.timedOut = true;
      controller.abort();
      const current = this.deps.repository.find(id);
      if (this.closed) return;
      if (current !== undefined && ['queued', 'running', 'waiting_input'].includes(current.state)) {
        try {
          const canceling = this.deps.repository.transition(id, current.version, 'canceling');
          this.outbox.flush();
          this.deps.cancelExecution(canceling);
        } catch { /* 竞争终态时由 runner 写入真实结果 */ }
      }
    }, timeoutMs);
    timer.unref?.();
    try {
      const running = this.deps.repository.transition(id, initial.version, 'running');
      this.outbox.flush();
      const result = await this.deps.execute(running, controller.signal);
      const current = this.deps.repository.require(id);
      if (current.state === OPERATION_STATES.canceling) {
        // 已进入 running 后外部调用可能发生；只有执行器确认成功才写成功，
        // 否则写取消意图对应的终态，并保留可能的副作用边界。
        if (result !== null && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
          throw AppError.aborted(String((result as { error?: unknown }).error ?? '操作执行未成功'));
        }
        this.deps.repository.transition(id, current.version, 'succeeded', { result });
        this.outbox.flush();
        return;
      }
      if (current.state !== OPERATION_STATES.running) return;
      if (result !== null && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
        throw AppError.conflict(String((result as { error?: unknown }).error ?? '操作执行未成功'));
      }
      this.deps.repository.transition(id, current.version, 'succeeded', { result });
      this.outbox.flush();
    } catch (error) {
      const normalized = AppError.fromUnknown(error);
      const current = this.deps.repository.find(id);
      if (current === undefined) return;
      if (current.state === OPERATION_STATES.canceled || current.state === OPERATION_STATES.interrupted || current.state === OPERATION_STATES.needsReconciliation) return;
      if (current.state === OPERATION_STATES.canceling) {
        const next: OperationState = 'canceled';
        try {
          const cancelingFailure = next === 'canceled';
          this.deps.repository.transition(id, current.version, next, {
            error: {
              code: cancelingFailure && entry.timedOut ? 'timeout' : normalized.appCode,
              message: normalized.message,
              retryable: false,
              effect: 'possible',
            },
          });
          this.outbox.flush();
        } catch { /* 并发取消已写入终态 */ }
        return;
      }
      try {
        this.deps.repository.transition(id, current.version, 'failed', {
          error: {
            code: normalized.appCode,
            message: normalized.message,
            retryable: normalized.retryable,
            effect: normalized.effect,
          },
        });
        this.outbox.flush();
      } catch (transitionError) {
        log.warn('operation.failed_transition_error', {
          operationId: id,
          errorCode: AppError.fromUnknown(transitionError).appCode,
        });
      }
    } finally {
      clearTimeout(timer);
      this.controllers.delete(id);
    }
  }

  /** 供取消入口使用：中止本进程操作控制器并通知业务资源取消。 */
  public abortLocal(id: string): void {
    this.controllers.get(id)?.abort.abort();
  }
}

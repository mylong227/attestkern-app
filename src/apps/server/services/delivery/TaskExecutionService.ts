import { FLEET_VERIFICATION, STATUS } from '@attestkern/app-contracts';
import { AppText } from '../../../i18n/AppText.ts';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import type { AgentResult } from '../../../../host/kernel/core.ts';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import type { DeliveryOrderStore } from './DeliveryOrderStore.ts';
import { DeliveryGit } from './DeliveryGit.ts';
import { DeliveryCapacity } from './DeliveryCapacity.ts';
import { DeliveryOrderState } from './DeliveryOrderState.ts';
import { VerificationService } from './VerificationService.ts';
import { TaskReviewService } from './TaskReviewService.ts';
import type { DeliveryRuntimeFactory } from './DeliveryRuntimeFactory.ts';
import { AppError } from '../../runtime/AppError.ts';
import { DeliveryEnvironmentManager } from './DeliveryEnvironmentManager.ts';
import { DeliveryUsageCollector } from './DeliveryUsageCollector.ts';
import { TaskContractEnforcer } from './TaskContractEnforcer.ts';
import { GIT } from '../GitCommand.ts';

/** Owns one task attempt, including source-bound checks and review. */
export class TaskExecutionService {
  private readonly cancellations = new Map<string, AbortController>();
  private readonly contractEnforcer = new TaskContractEnforcer();

  public constructor(
    private readonly repository: DeliveryOrderStore,
    private readonly git: DeliveryGit,
    private readonly capacity: DeliveryCapacity,
    private readonly verification: VerificationService,
    private readonly review: TaskReviewService,
    private readonly changed: (order: DeliveryOrder) => void,
  ) {}

  /**
   * 等待订单解除 paused：100ms → 2s 指数退避。
   *
   * 固定 100ms 轮询会对 orders.json 做每 100ms 的整表读 + parse；退避后恢复最迟 2s 内继续。
   * @param orderId 交付单 id
   * @param signal 取消信号
   * @returns 解除暂停后 resolve
   */
  private async waitWhilePaused(orderId: string, signal: AbortSignal): Promise<void> {
    for (let wait = 100; this.repository.get(orderId).status === STATUS.paused; wait = Math.min(wait * 2, 2000)) {
      await delay(wait, undefined, { signal });
    }
  }

  public cancel(orderId: string, taskId: string): void {
    const active = this.cancellations.get(orderId + ':' + taskId);
    active?.abort('user');
    this.update(orderId, (order) => {
      const task = DeliveryOrderState.task(order, taskId);
      if (task.status !== STATUS.ready && task.status !== STATUS.integrated) { if (active === undefined) task.status = STATUS.canceled; task.reason = active === undefined ? AppText.t('用户已取消，改动已保留') : AppText.t('正在停止该任务'); }
    });
  }

  public async run(orderId: string, taskId: string, prompt: string, parentSignal: AbortSignal, factory: DeliveryRuntimeFactory): Promise<AgentResult> {
    const controller = new AbortController();
    const key = orderId + ':' + taskId;
    const forward = (): void => controller.abort(parentSignal.reason);
    parentSignal.addEventListener('abort', forward, { once: true });
    if (parentSignal.aborted) forward();
    this.cancellations.set(key, controller);
    let attemptId: string | undefined;
    try {
      await this.waitWhilePaused(orderId, controller.signal);
      const order = this.repository.get(orderId);
      const task = DeliveryOrderState.task(order, taskId);
      if (task.status === STATUS.canceled) { controller.abort('user'); throw AppError.aborted(AppText.t('任务已取消')); }
      const previous = task.attempts.at(-1);
      const inputs = Object.fromEntries(task.dependsOn.map((id) => [id, DeliveryOrderState.task(order, id).attempts.at(-1)?.artifact ?? '']));
      const inputsMatch = task.dependsOn.every((id) => inputs[id] !== '' && previous?.inputs?.[id] === inputs[id]);
      if (inputsMatch && (task.status === STATUS.ready || task.status === STATUS.integrated) && previous?.artifact !== undefined && task.workspace !== undefined && await this.git.revision(task.workspace, controller.signal) === previous.revision) {
        return { sessionId: previous.sessionId, finalText: previous.summary, steps: 0, events: [] };
      }
      this.update(orderId, (record) => { const row = DeliveryOrderState.task(record, taskId); row.status = STATUS.queued; row.reason = AppText.t('等待执行资源'); });
      for (;;) {
      const admitted = await this.capacity.use(controller.signal, async () => {
        if (this.repository.get(orderId).status === STATUS.paused) return undefined;
        const fresh = this.repository.get(orderId);
        const current = DeliveryOrderState.task(fresh, taskId);
        const inputs = Object.fromEntries(current.dependsOn.map((dependency) => [dependency, DeliveryOrderState.task(fresh, dependency).attempts.at(-1)?.artifact ?? '']));
        const workspace = current.workspace;
        if (workspace === undefined) throw AppError.conflict(AppText.t('任务工作区未准备'));
        for (const dependency of current.dependsOn) {
          const upstream = DeliveryOrderState.task(fresh, dependency);
          const artifact = upstream.attempts.at(-1)?.artifact;
          if (artifact === undefined || !([STATUS.ready, STATUS.integrated] as readonly string[]).includes(upstream.status)) throw AppError.conflict(AppText.t('上游成果不可消费：') + dependency);
          await this.git.run(workspace, ['-c', 'user.name=AttestKernel', '-c', 'user.email=attestkern@localhost', 'merge', '--no-edit', artifact], controller.signal);
        }
        attemptId = randomUUID();
        const id = attemptId;
        const environments = new DeliveryEnvironmentManager(this.repository.directory);
        const environment = await environments.create(id, fresh.dependencyPolicy ?? 'manual', controller.signal);
        const sessionId = 'sess_delivery_' + id.replaceAll('-', '');
        try {
        this.update(orderId, (record) => {
          const row = DeliveryOrderState.task(record, taskId);
          row.status = STATUS.running; delete row.reason;
          row.attempts.push({ id, sessionId, model: factory.model.name, startedAt: new Date().toISOString(), inputs, environment, status: STATUS.running, phase: STATUS.preparing, evidence: [], findings: [] });
        });
        try { await environments.prepare(workspace, environment, controller.signal); }
        finally { this.update(orderId, (record) => { DeliveryOrderState.attempt(record, taskId, id).environment = environment; }); }
        this.update(orderId, (record) => { DeliveryOrderState.attempt(record, taskId, id).phase = STATUS.implementing; });
        const startedAt = Date.now();
        const outcome = await factory.execute(workspace, sessionId, prompt + AppText.t('\n\n验收要求：\n') + current.acceptance.join('\n') + AppText.t('\n\n预期产出：\n') + (current.outputs ?? []).join('\n') + AppText.t('\n\n任务服务端口：') + environment.port + AppText.t('。使用环境变量 PORT；临时目录由本任务独占。') + AppText.t('\n\n前次评审待处理问题：\n') + JSON.stringify(current.attempts.at(-1)?.findings.filter((finding) => finding.status === STATUS.open) ?? []), controller.signal, environment);
        controller.signal.throwIfAborted();
        if (outcome.aborted || outcome.truncated || outcome.persisted === false || outcome.verificationState === FLEET_VERIFICATION.failed) throw new AppError({ code: 'conflict', effect: 'possible', message: AppText.t('任务未完成或执行记录未成功保存') });
        // TaskContract 执行层强制（P0）：路径约束对实际改动文件裁决，预算按回报用量裁决——
        // 违约即失败收口（keepOnFailure 决定工作树去留），而不是让约束停留在保存面。
        const contract = fresh.contract;
        // 执行期改动尚未提交到 HEAD；以与封存一致的临时索引树对比，包含未跟踪、已暂存和未暂存内容。
        const pendingRevision = await this.git.revision(workspace, controller.signal);
        await this.contractEnforcer.assertPathsAllowed(contract, await this.contractEnforcer.changedPaths((cwd, args, signal, raw) => this.git.run(cwd, args, signal, undefined, raw), workspace, fresh.base, controller.signal, pendingRevision));
        const toolCalls = outcome.events.filter((event) => event.type === 'tool_call').length;
        this.contractEnforcer.assertWithinBudget(contract, {
          steps: outcome.steps,
          toolCalls,
          ...(outcome.usageTokens !== undefined ? { outputTokens: outcome.usageTokens } : {}),
          elapsedMs: Date.now() - startedAt,
        });
        this.update(orderId, (record) => { const row = DeliveryOrderState.attempt(record, taskId, id); row.summary = outcome.finalText ?? ''; row.usage = DeliveryUsageCollector.from(outcome.events); row.phase = STATUS.verifying; });
        const revision = await this.verification.run(workspace, fresh.checks.filter((check) => current.checkNames.length === 0 || current.checkNames.includes(check.name)), id, join(this.repository.directory, 'tmp'), controller.signal,
          (evidence) => this.update(orderId, (record) => { DeliveryOrderState.attempt(record, taskId, id).evidence.push(evidence); }), fresh.checks.filter((check) => current.checkNames.length > 0 && !current.checkNames.includes(check.name)), environment.variables);
        this.update(orderId, (record) => { const row = DeliveryOrderState.attempt(record, taskId, id); row.revision = revision; row.phase = STATUS.reviewing; });
        const reviewed = await this.review.review(workspace, fresh.base, current.acceptance, factory.model, controller.signal);
        this.update(orderId, (record) => { const row = DeliveryOrderState.attempt(record, taskId, id); row.reviewRevision = reviewed.revision; row.findings = reviewed.findings; row.reviewUsage = reviewed.usage; row.reviewModel = factory.model.name; });
        if (reviewed.findings.length > 0) throw AppError.conflict(AppText.t('独立评审发现问题，请处理后继续'));
        await this.finalize(orderId, taskId, controller.signal);
        return { ...outcome, verificationState: undefined };
        } finally { environments.release(environment); }
      });
      if (admitted !== undefined) return admitted;
      await this.waitWhilePaused(orderId, controller.signal);
      }
    } catch (error) {
      // keepOnFailure（P0-1c）：显式 false 时在失败/取消收口后清理工作树；缺省 true 保留现状。
      const keep = this.contractEnforcer.shouldKeepOnFailure(this.repository.get(orderId).contract);
      if (!keep && attemptId !== undefined) {
        try {
          const failed = this.repository.get(orderId);
          const failedTask = DeliveryOrderState.task(failed, taskId);
          if (failedTask.workspace !== undefined) await this.git.run(failedTask.workspace, [GIT.worktree, 'remove', '--force', '--', failedTask.workspace], undefined).catch(() => {});
        } catch { /* 保留兜底：清理失败不掩盖原始错误 */ }
      }
      this.update(orderId, (record) => {
        const task = DeliveryOrderState.task(record, taskId);
        task.status = controller.signal.aborted ? 'canceled' : 'failed';
        task.reason = error instanceof Error ? error.message : String(error);
        if (attemptId !== undefined) {
          const attempt = DeliveryOrderState.attempt(record, taskId, attemptId);
          attempt.status = controller.signal.aborted ? 'canceled' : 'failed'; attempt.error = task.reason; attempt.endedAt = new Date().toISOString();
        }
      });
      throw error;
    } finally {
      parentSignal.removeEventListener('abort', forward);
      this.cancellations.delete(key);
    }
  }

  public async finalize(orderId: string, taskId: string, signal?: AbortSignal): Promise<void> {
    const order = this.repository.get(orderId);
    DeliveryOrderState.assertMutable(order);
    const task = DeliveryOrderState.task(order, taskId);
    const attempt = task.attempts.at(-1);
    if (task.workspace === undefined || attempt?.revision === undefined || !DeliveryOrderState.verified(attempt, attempt.revision, order.checks.filter((check) => task.checkNames.length === 0 || task.checkNames.includes(check.name)).length)) throw AppError.conflict(AppText.t('验证或评审尚未闭环'));
    const artifact = await this.git.seal(task.workspace, attempt.revision, 'delivery: ' + task.title, task.branch ?? '', signal);
    this.update(orderId, (record) => {
      const current = DeliveryOrderState.task(record, taskId);
      const row = DeliveryOrderState.attempt(record, taskId, attempt.id);
      if (current.attempts.at(-2)?.artifact !== artifact) DeliveryOrderState.invalidate(record, taskId, AppText.t('上游成果已变化，请重新执行'), false);
      row.artifact = artifact; row.status = STATUS.ready; row.phase = STATUS.finished; row.endedAt = new Date().toISOString(); delete row.error;
      current.status = STATUS.ready; delete current.reason;
    });
  }

  private update(id: string, change: (order: DeliveryOrder) => void): void { this.changed(this.repository.change(id, change)); }
}

import { DEPENDENCY_POLICY, FINDING_RESOLUTION, FINDING_SEVERITY, STATUS } from '@attestkern/app-contracts';
import { AppText } from '../../../i18n/AppText.ts';
import { AppError } from '../../runtime/AppError.ts';
import { DeliveryTargetGuard } from './DeliveryTargetGuard.ts';
import { DeliveryPlanService } from './DeliveryPlanService.ts';
import { DeliveryAttentionBuilder } from './DeliveryAttentionBuilder.ts';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { SubagentPortsShape } from '../../../../host/kernel/contracts.ts';
import { SecretRedactor } from '../../../../host/kernel/util.ts';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import type { DeliverySnapshot } from '../../../../types/delivery/DeliverySnapshot.ts';
import { DeliveryInput } from './DeliveryInput.ts';
import type { DeliveryOrderStore } from './DeliveryOrderStore.ts';
import { DeliveryRepository } from './DeliveryRepository.ts';
import { DeliveryGit } from './DeliveryGit.ts';
import { DeliveryCapacity } from './DeliveryCapacity.ts';
import { TaskWorkspaceManager } from './TaskWorkspaceManager.ts';
import { TaskExecutionService } from './TaskExecutionService.ts';
import { TaskOrchestrator } from './TaskOrchestrator.ts';
import { TaskReviewService } from './TaskReviewService.ts';
import { VerificationService } from './VerificationService.ts';
import { IntegrationService } from './IntegrationService.ts';
import { DeliveryOrderState } from './DeliveryOrderState.ts';
import type { DeliveryRuntimeFactory } from './DeliveryRuntimeFactory.ts';
import { validateTaskContract } from '@attestkern/app-contracts/task';
import { GIT } from '../GitCommand.ts';

/** Project-scoped facade. Its root never follows the currently selected workspace. */
export class DeliveryProject {
  private readonly repository: DeliveryOrderStore;
  private readonly git: DeliveryGit;
  private readonly workspaces: TaskWorkspaceManager;
  private readonly execution: TaskExecutionService;
  private readonly orchestrator: TaskOrchestrator;
  private readonly integration: IntegrationService;
  private readonly planService: DeliveryPlanService;
  private readonly operations = new Set<string>();
  private closed = false;

  public constructor(
    private readonly repo: string,
    directory: string,
    ports: () => Promise<SubagentPortsShape>,
    private readonly factory: () => DeliveryRuntimeFactory,
    private readonly capacity: DeliveryCapacity,
    private readonly validationCapacity: DeliveryCapacity,
    private readonly notify: (params: Record<string, unknown>) => void,
    repository?: DeliveryOrderStore,
  ) {
    this.repository = repository ?? new DeliveryRepository(directory, () => { this.orchestrator?.abortAll(); this.integration?.abortAll(); });
    this.git = new DeliveryGit(join(directory, 'indices'));
    this.planService = new DeliveryPlanService(this.repository, this.git);
    this.workspaces = new TaskWorkspaceManager(this.git, directory);
    const changed = (order: DeliveryOrder): void => {
      if (this.repository.durableNotifications === true) return;
      try { this.notify({ repo, orderId: order.id, sequence: this.repository.sequence() }); } catch { /* Persisted state remains authoritative. */ }
    };
    const verification = new VerificationService(this.git, validationCapacity);
    const review = new TaskReviewService(this.git);
    this.execution = new TaskExecutionService(this.repository, this.git, capacity, verification, review, changed);
    this.orchestrator = new TaskOrchestrator(this.repository, this.workspaces, this.execution, ports, factory, changed);
    this.integration = new IntegrationService(this.repository, this.git, this.workspaces, verification, review, factory, changed, validationCapacity);
    this.repository.setCompromiseHandler?.(() => { this.orchestrator.abortAll(); this.integration.abortAll(); });
    this.repository.bindNotifier?.((event, params) => { void event; this.notify(params); });
    this.repository.recover();
  }

  public list(): DeliverySnapshot {
    const orders = this.repository.list();
    return { repo: this.repo, sequence: this.repository.sequence(), orders: orders.map((order) => ({ id: order.id, title: order.title, status: order.status, version: order.version, planVersion: order.planVersion, taskCount: order.tasks.length, readyCount: order.tasks.filter((task) => task.status === STATUS.ready || task.status === STATUS.integrated).length, updatedAt: order.updatedAt })), active: orders.filter((order) => this.busy(order.id)).length, ...DeliveryAttentionBuilder.from(orders), resources: { executions: this.capacity.snapshot(), checks: this.validationCapacity.snapshot() } };
  }

  public async get(id: string): Promise<DeliveryOrder> {
    return this.busy(id) || this.operations.has(id) ? this.repository.get(id) : this.refresh(id);
  }

  private async refresh(id: string): Promise<DeliveryOrder> {
    let order = this.repository.get(id);
    if (!this.busy(id) && order.status !== STATUS.accepted && order.status !== STATUS.archived && order.candidate?.status === STATUS.interrupted && order.candidate.observedHead === undefined) {
      await this.workspaces.validate(order, 'candidate', order.candidate.workspace, order.candidate.branch);
      const observedHead = await this.git.run(order.candidate.workspace, [GIT.revParse, 'HEAD']);
      if (this.repository.get(id).version !== order.version || this.busy(id)) return this.repository.get(id);
      order = this.repository.change(id, (record) => { if (record.candidate !== undefined) record.candidate.observedHead = observedHead; });
    }
    if (!this.busy(id) && order.status !== STATUS.accepted && order.status !== STATUS.archived) {
      for (const task of order.tasks) {
        if (!([STATUS.ready, STATUS.integrated] as readonly string[]).includes(task.status) || task.workspace === undefined) continue;
        await this.workspaces.validate(order, task.id, task.workspace, task.branch ?? '');
        const last = task.attempts.at(-1);
        if (last?.revision !== undefined && await this.git.revision(task.workspace) !== last.revision) {
          if (this.repository.get(id).version !== order.version || this.busy(id)) return this.repository.get(id);
          this.repository.change(id, (record) => {
            DeliveryOrderState.invalidate(record, task.id, AppText.t('代码已变化，原验证和评审已过期'));
          });
        }
      }
      order = this.repository.get(id);
    }
    return order;
  }

  public async create(params: Record<string, unknown>): Promise<DeliveryOrder> {
    const requestId = DeliveryInput.text(params['requestId'], AppText.t('创建请求标识'), 100);
    const existing = this.repository.list().find((order) => order.requestId === requestId);
    if (existing !== undefined) return existing;
    const contract = validateTaskContract({
      goal: params['goal'],
      acceptance: params['acceptance'] ?? [params['goal']],
      allowedPaths: params['allowedPaths'],
      forbiddenPaths: params['forbiddenPaths'],
      budget: params['budget'],
      evidence: params['evidence'],
      keepOnFailure: params['keepOnFailure'],
    });
    const goal = contract.goal;
    const checks = DeliveryInput.checks(params['checks']);
    const target = await new DeliveryTargetGuard(this.git).capture(this.repo, typeof params['targetRef'] === 'string' ? params['targetRef'] : undefined);
    if (params['baseArtifact'] !== undefined && (typeof params['baseArtifact'] !== 'string' || !/^[a-f0-9]{40,64}$/.test(params['baseArtifact']))) throw AppError.validation('Invalid base artifact');
    const base = typeof params['baseArtifact'] === 'string' ? await this.git.run(this.repo, [GIT.revParse, '--verify', params['baseArtifact'] + '^{commit}']) : target.commit;
    const now = new Date().toISOString();
    const acceptance = DeliveryInput.strings(contract.acceptance, AppText.t('验收项'), 50);
    return this.repository.add({
      id: randomUUID(), requestId, repo: this.repo, base, target, dependencyPolicy: params['dependencyPolicy'] === DEPENDENCY_POLICY.lockfile ? DEPENDENCY_POLICY.lockfile : DEPENDENCY_POLICY.manual, createdAt: now, updatedAt: now,
      title: DeliveryInput.text(params['title'] ?? goal.slice(0, 80), AppText.t('标题'), 120),
      goal, acceptance, contract, checks,
      concurrency: DeliveryInput.concurrency(params['concurrency'] ?? 2),
      planVersion: 1, version: 1, status: STATUS.draft, tasks: [], plans: [],
    });
  }

  public async propose(id: string): Promise<DeliveryOrder> {
    return this.operation(id, async () => {
    const order = this.repository.get(id);
    const version = order.version;
    const response = await this.factory().model.generate({
      messages: [
        { role: 'system', content: 'ATTESTKERN_DELIVERY_PLAN. Propose 1-5 small coding tasks for one repository. Return JSON only: {"tasks":[{"id":"task1","title":"title","prompt":"specific work","acceptance":["verifiable criterion"],"outputs":["expected file or behavior"],"dependsOn":[]}]}. Independent tasks may run in separate worktrees. Specify dependencies for shared interfaces. Do not propose or change verification commands. The user must confirm the plan before execution.' },
        { role: 'user', content: JSON.stringify({ goal: order.goal, acceptance: order.acceptance, contract: order.contract }) },
      ], tools: [], maxOutputTokens: 4096,
    });
    const tasks = DeliveryInput.record(DeliveryInput.modelJson(response.text ?? ''))['tasks'];
    if (this.repository.get(id).version !== version || this.busy(id)) throw AppError.conflict(AppText.t('计划已变化，请重新生成'));
    return this.applyPlan(id, { tasks, planVersion: order.planVersion });
    });
  }

  public savePlan(id: string, params: Record<string, unknown>): DeliveryOrder {
    if (!this.orchestrator.isActive(id) || this.operations.has(id) || this.integration.isActive(id) || this.closed) this.requireIdle(id);
    return this.planService.save(id, params, this.orchestrator.isActive(id));
  }

  private applyPlan(id: string, params: Record<string, unknown>): DeliveryOrder {
    return this.planService.save(id, params, false);
  }

  public async applyDraft(id: string): Promise<DeliveryOrder> { return this.operation(id, async () => this.planService.applyDraft(id)); }
  public async updateBase(id: string): Promise<DeliveryOrder> { return this.operation(id, async () => this.planService.updateBase(id)); }

  public async proposeAcceptance(id: string, currentAcceptance?: unknown): Promise<string[]> {
    return this.operation(id, async () => {
      const order = this.repository.get(id);
      const acceptanceInput = currentAcceptance === undefined ? order.acceptance : DeliveryInput.strings(currentAcceptance, AppText.t('验收项'));
      const response = await this.factory().model.generate({ messages: [{ role: 'system', content: 'ATTESTKERN_DELIVERY_CRITERIA. Propose concrete, verifiable acceptance criteria for the entire delivery goal. Return JSON only: {"acceptance":["criterion"]}. Do not claim implementation or verification happened.' }, { role: 'user', content: JSON.stringify({ goal: order.goal, acceptance: acceptanceInput, contract: order.contract }) }], tools: [], maxOutputTokens: 2048 });
      if (this.closed || this.repository.get(id).version !== order.version) throw AppError.conflict(AppText.t('交付单已变化，请重新生成'));
      const acceptance = DeliveryInput.strings(DeliveryInput.record(DeliveryInput.modelJson(response.text ?? ''))['acceptance'], AppText.t('验收项'));
      if (acceptance.length === 0) throw AppError.validation(AppText.t('至少需要一项交付验收要求'));
      return acceptance;
    });
  }

  public async start(id: string, planVersion: unknown): Promise<DeliveryOrder> {
    if (planVersion !== this.repository.get(id).planVersion) throw AppError.conflict(AppText.t('计划已变化，请重新确认'));
    if (this.orchestrator.isActive(id)) { await this.orchestrator.start(id); return this.repository.get(id); }
    return this.operation(id, async () => {
      await this.refresh(id);
      if (planVersion !== this.repository.get(id).planVersion) throw AppError.conflict(AppText.t('计划已变化，请重新确认'));
      await this.orchestrator.start(id);
      return this.repository.get(id);
    });
  }
  public pause(id: string): DeliveryOrder { this.orchestrator.pause(id); return this.repository.get(id); }
  public async stop(id: string): Promise<DeliveryOrder> { await this.orchestrator.stop(id); await this.integration.cancel(id); return this.repository.get(id); }
  public cancelTask(id: string, taskId: string): DeliveryOrder { DeliveryOrderState.assertMutable(this.repository.get(id)); this.execution.cancel(id, taskId); return this.repository.get(id); }
  public async integrate(id: string): Promise<DeliveryOrder> { return this.operation(id, async () => { await this.refresh(id); return this.integration.integrate(id); }); }
  public async accept(id: string, commit: string): Promise<DeliveryOrder> { return this.operation(id, async () => { await this.refresh(id); return this.integration.accept(id, commit); }); }

  public async resolveFinding(id: string, taskId: string, findingId: string, resolution: string, reason: string): Promise<DeliveryOrder> {
    return this.operation(id, async () => {
    DeliveryOrderState.assertMutable(this.repository.get(id));
    if (resolution !== FINDING_RESOLUTION.dismissed && resolution !== FINDING_RESOLUTION.accepted) throw AppError.validation(AppText.t('修复问题后请重新执行验证和评审'));
    this.repository.change(id, (order) => {
      const findings = taskId === 'candidate' ? order.candidate?.findings : DeliveryOrderState.task(order, taskId).attempts.at(-1)?.findings;
      const finding = findings?.find((row) => row.id === findingId);
      if (finding === undefined) throw AppError.notFound(AppText.t('问题不存在'));
      if (resolution === FINDING_RESOLUTION.accepted && finding.severity !== FINDING_SEVERITY.p3) throw AppError.conflict(AppText.t('阻塞问题需修复或有证据地驳回'));
      finding.status = resolution; finding.resolution = DeliveryInput.text(reason, AppText.t('处理依据'), 4000);
    });
    if (taskId === 'candidate') await this.integration.finalizeReviewed(id);
    else if (DeliveryOrderState.task(this.repository.get(id), taskId).attempts.at(-1)?.findings.every((finding) => finding.status !== STATUS.open)) await this.execution.finalize(id, taskId);
    return this.repository.get(id);
    });
  }

  public async inspect(id: string, taskId: string): Promise<{ workspace: string; patch: string; revision: string }> {
    const order = await this.get(id);
    const workspace = taskId === 'candidate' ? order.candidate?.workspace : DeliveryOrderState.task(order, taskId).workspace;
    if (workspace === undefined) throw AppError.conflict(AppText.t('工作区尚未创建'));
    const branch = taskId === 'candidate' ? order.candidate?.branch : DeliveryOrderState.task(order, taskId).branch;
    await this.workspaces.validate(order, taskId, workspace, branch ?? '');
    return { workspace, patch: SecretRedactor.redactText(await this.git.patch(workspace, order.base)), revision: await this.git.revision(workspace) };
  }

  public async archive(id: string, discard: boolean): Promise<DeliveryOrder> {
    return this.operation(id, async () => {
    const order = this.repository.get(id);
    if (discard) await this.workspaces.discard(order);
    return this.repository.change(id, (record) => {
      if (record.status === STATUS.archived) {
        if (discard && record.workspacesDiscarded !== true) throw AppError.conflict('已归档交付单不可修改');
        return;
      }
      record.status = STATUS.archived;
      record.workspacesDiscarded = discard || record.workspacesDiscarded === true;
    });
    });
  }

  public async conversation(id: string, taskId: string, attemptId: string): Promise<{ sessionId: string; events: readonly import('../../../../host/kernel/contracts.ts').SessionEvent[] }> {
    const order = this.repository.get(id);
    const attempt = [...order.tasks, ...order.plans.flatMap((plan) => plan.tasks)].find((task) => task.id === taskId && task.attempts.some((row) => row.id === attemptId))?.attempts.find((row) => row.id === attemptId);
    if (attempt === undefined) throw AppError.notFound(AppText.t('执行记录不存在'));
    const reader = this.factory().events;
    if (reader === undefined) throw AppError.unavailable(AppText.t('当前运行时不支持会话读取'));
    return { sessionId: attempt.sessionId, events: (SecretRedactor.redact(await reader(attempt.sessionId)) as readonly import('../../../../host/kernel/contracts.ts').SessionEvent[]).slice(-500) };
  }

  public log(id: string, evidenceId: string): string {
    const order = this.repository.get(id);
    const found = [...[...order.tasks, ...order.plans.flatMap((plan) => plan.tasks)].flatMap((task) => task.attempts.flatMap((attempt) => attempt.evidence)), ...(order.candidate?.evidence ?? []), ...(order.candidateHistory ?? []).flatMap((candidate) => candidate.evidence)].find((item) => item.id === evidenceId);
    if (found === undefined || !/^[a-f0-9-]{36}$/.test(evidenceId)) throw AppError.notFound(AppText.t('验证日志不存在'));
    return SecretRedactor.redactText(readFileSync(join(this.repository.directory, 'evidence', evidenceId + '.log'), 'utf8'));
  }

  public async report(id: string): Promise<string> { return SecretRedactor.redactText(JSON.stringify(SecretRedactor.redact(await this.get(id)), null, 2)); }
  public async close(): Promise<void> { this.closed = true; await Promise.all([this.orchestrator.close(), this.integration.close()]); this.repository.close(); }

  private async operation<T>(id: string, action: () => Promise<T>): Promise<T> {
    this.requireIdle(id); this.operations.add(id);
    try { return await action(); } finally { this.operations.delete(id); }
  }
  private busy(id: string): boolean { return this.orchestrator.isActive(id) || this.integration.isActive(id); }
  private requireIdle(id: string): void { if (this.closed) throw AppError.unavailable(AppText.t('任务中心正在关闭')); if (this.busy(id) || this.operations.has(id)) throw AppError.conflict(AppText.t('请先停止当前执行后再操作')); }
}

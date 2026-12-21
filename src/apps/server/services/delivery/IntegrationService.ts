import { STATUS } from '@attestkern/app-contracts';
import { join } from 'node:path';
import { DeliveryEnvironmentManager } from './DeliveryEnvironmentManager.ts';
import type { DeliveryCapacity } from './DeliveryCapacity.ts';
import type { DeliveryExecutionEnvironment } from '../../../../types/delivery/DeliveryExecutionEnvironment.ts';
import { AppText } from '../../../i18n/AppText.ts';
import { AppError } from '../../runtime/AppError.ts';
import { DeliveryOrderState } from './DeliveryOrderState.ts';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import type { DeliveryOrderStore } from './DeliveryOrderStore.ts';
import { DeliveryGit } from './DeliveryGit.ts';
import { TaskWorkspaceManager } from './TaskWorkspaceManager.ts';
import { VerificationService } from './VerificationService.ts';
import { TaskReviewService } from './TaskReviewService.ts';
import { DeliveryTargetGuard } from './DeliveryTargetGuard.ts';
import { TaskContractEnforcer } from './TaskContractEnforcer.ts';
import type { DeliveryRuntimeFactory } from './DeliveryRuntimeFactory.ts';
import { GIT } from '../GitCommand.ts';

/** Serializes candidate integration; acceptance always checks the actual source. */
export class IntegrationService {
  private readonly active = new Map<string, AbortController>();
  private readonly environments: DeliveryEnvironmentManager;
  private readonly contractEnforcer = new TaskContractEnforcer();
  public constructor(
    private readonly repository: DeliveryOrderStore,
    private readonly git: DeliveryGit,
    private readonly workspaces: TaskWorkspaceManager,
    private readonly verification: VerificationService,
    private readonly review: TaskReviewService,
    private readonly factory: () => DeliveryRuntimeFactory,
    private readonly changed: (order: DeliveryOrder) => void,
    private readonly preparationCapacity: DeliveryCapacity,
  ) { this.environments = new DeliveryEnvironmentManager(repository.directory); }

  public isActive(id: string): boolean { return this.active.has(id); }
  public abortAll(): void { for (const controller of this.active.values()) controller.abort('shutdown'); }

  public async cancel(id: string): Promise<void> { this.active.get(id)?.abort('user'); while (this.active.has(id)) await delay(20); }
  public async close(): Promise<void> { this.abortAll(); while (this.active.size > 0) await delay(20); }

  public async integrate(id: string): Promise<DeliveryOrder> {
    if (this.isActive(id)) throw AppError.conflict(AppText.t('集成已在进行'));
    const order = this.repository.get(id);
    DeliveryOrderState.assertMutable(order);
    if (order.tasks.some((task) => !([STATUS.ready, STATUS.integrated] as readonly string[]).includes(task.status))) throw AppError.conflict(AppText.t('请先完成全部任务的验证与评审'));
    const factory = this.factory();
    const controller = new AbortController();
    this.active.set(id, controller);
    let environment: DeliveryExecutionEnvironment | undefined;
    try {
      await new DeliveryTargetGuard(this.git).assertCurrent(order, controller.signal);
      for (const task of order.tasks) {
        if (task.workspace !== undefined) await this.workspaces.validate(order, task.id, task.workspace, task.branch ?? '');
        const attempt = task.attempts.at(-1);
        if (task.workspace === undefined || attempt?.artifact === undefined || !DeliveryOrderState.inputsMatch(order, task) || await this.git.revision(task.workspace, controller.signal) !== attempt.revision) throw AppError.conflict(AppText.t('任务代码已变化：') + task.title);
      }
      const candidate = await this.workspaces.ensure(order, 'candidate', controller.signal);
      const observedHead = await this.git.run(candidate.workspace, [GIT.revParse, 'HEAD'], controller.signal);
      this.update(id, (record) => {
        record.status = STATUS.running;
        if (record.candidate?.status === STATUS.interrupted) record.candidate.observedHead = observedHead;
        DeliveryOrderState.archiveCandidate(record);
        record.candidate = { ...candidate, id: randomUUID(), base: order.base, planVersion: order.planVersion, acceptance: [...order.acceptance], observedHead, reviewModel: factory.model.name, startedAt: new Date().toISOString(), status: STATUS.running, commit: '', evidence: [], findings: [] };
        delete record.error;
      });
      await this.git.serialized(async () => {
        await new DeliveryTargetGuard(this.git).assertCurrent(order, controller.signal);
        const conflicts = await this.git.run(candidate.workspace, [GIT.diff, '--name-only', '--diff-filter=U'], controller.signal);
        if (conflicts !== '') throw new AppError({ code: 'conflict', effect: 'possible', message: AppText.t('候选工作区仍有冲突，请解决并提交后重新集成：') + candidate.workspace });
        // TaskContract 集成期裁决（P0-1a）：**逐个产物合并前**先裁决该产物自身的改动路径——
        // 越界产物不落进候选分支，避免「先污染再报错」；合并后再整体复核一次（跨任务组合兜底）。
        for (const task of order.tasks) {
          const artifact = task.attempts.at(-1)!.artifact!;
          const artifactPaths = await this.contractEnforcer.changedPaths(
            (cwd, args, signal, raw) => this.git.run(cwd, args, signal, undefined, raw),
            candidate.workspace,
            order.base,
            controller.signal,
            artifact,
          );
          this.contractEnforcer.assertPathsAllowed(order.contract, artifactPaths);
          await this.git.run(candidate.workspace, ['-c', 'user.name=AttestKernel', '-c', 'user.email=attestkern@localhost', 'merge', '--no-edit', artifact], controller.signal);
        }
        // 合并后整体复核：单产物各自合规不代表组合合规（后并的产物可改写先并的路径）。
        const integratedPaths = await this.contractEnforcer.changedPaths(
          (cwd, args, signal, raw) => this.git.run(cwd, args, signal, undefined, raw),
          candidate.workspace,
          order.base,
          controller.signal,
        );
        this.contractEnforcer.assertPathsAllowed(order.contract, integratedPaths);
      });
      const attemptId = 'integration_' + randomUUID();
      const preparedEnvironment = await this.environments.create(attemptId, order.dependencyPolicy ?? 'manual', controller.signal);
      environment = preparedEnvironment;
      this.update(id, (record) => { record.candidate!.environment = preparedEnvironment; });
      await this.preparationCapacity.use(controller.signal, () => this.environments.prepare(candidate.workspace, preparedEnvironment, controller.signal));
      this.update(id, (record) => { record.candidate!.environment = preparedEnvironment; });
      const revision = await this.verification.run(candidate.workspace, order.checks, attemptId, join(this.repository.directory, 'tmp'), controller.signal,
        (evidence) => this.update(id, (record) => { record.candidate!.evidence.push(evidence); }), [], preparedEnvironment.variables);
      const reviewed = await this.review.review(candidate.workspace, order.base, order.acceptance, factory.model, controller.signal);
      this.update(id, (record) => { record.candidate!.findings = reviewed.findings; record.candidate!.reviewedRevision = reviewed.revision; record.candidate!.reviewUsage = reviewed.usage; });
      if (reviewed.findings.length > 0) throw new AppError({ code: 'conflict', effect: 'possible', message: AppText.t('集成评审发现问题：') + reviewed.findings.map((finding) => finding.path + ':' + finding.line + ' ' + finding.message).join('\n') });
      const commit = await this.git.seal(candidate.workspace, revision, 'delivery: integrate ' + order.title, candidate.branch, controller.signal);
      await new DeliveryTargetGuard(this.git).assertCurrent(order, controller.signal);
      return this.update(id, (record) => {
        record.candidate!.commit = commit; record.candidate!.reviewedRevision = reviewed.revision;
        for (const task of record.tasks) task.status = STATUS.integrated;
        record.status = STATUS.awaitingAcceptance;
        record.candidate!.status = STATUS.awaitingAcceptance; record.candidate!.endedAt = new Date().toISOString(); delete record.error;
      });
    } catch (error) {
      this.update(id, (order) => { order.status = STATUS.needsAttention; order.error = error instanceof Error ? error.message : String(error); if (order.candidate !== undefined) { if (environment !== undefined) order.candidate.environment = environment; order.candidate.status = controller.signal.aborted ? 'interrupted' : 'failed'; order.candidate.error = order.error; order.candidate.endedAt = new Date().toISOString(); } });
      throw error;
    } finally { if (environment !== undefined) this.environments.release(environment); this.active.delete(id); }
  }

  public async accept(id: string, expectedCommit: string): Promise<DeliveryOrder> {
    if (this.isActive(id)) throw AppError.conflict(AppText.t('集成正在进行'));
    const order = this.repository.get(id);
    const candidate = order.candidate;
    if (order.status === STATUS.accepted && order.acceptedCommit === expectedCommit) return order;
    await new DeliveryTargetGuard(this.git).assertCurrent(order);
    if (order.status !== STATUS.awaitingAcceptance || candidate === undefined || candidate.commit !== expectedCommit) throw AppError.conflict(AppText.t('候选版本已变化，请刷新后验收'));
    const revision = await this.git.revision(candidate.workspace);
    if (await this.git.run(candidate.workspace, [GIT.revParse, 'HEAD']) !== candidate.commit) throw AppError.conflict(AppText.t('候选提交已变化'));
    if (candidate.reviewedRevision !== revision || candidate.evidence.length !== order.checks.length || candidate.evidence.some((item) => item.status !== STATUS.passed || item.revision !== revision)) throw AppError.conflict(AppText.t('集成证据已过期'));
    return this.update(id, (record) => { record.status = STATUS.accepted; record.acceptedCommit = expectedCommit; record.candidate!.status = STATUS.accepted; delete record.error; });
  }

  public async finalizeReviewed(id: string): Promise<void> {
    const order = this.repository.get(id);
    DeliveryOrderState.assertMutable(order);
    await new DeliveryTargetGuard(this.git).assertCurrent(order);
    const candidate = order.candidate;
    if (candidate === undefined || candidate.reviewedRevision === undefined || candidate.findings.some((finding) => finding.status === STATUS.open)) return;
    const revision = await this.git.revision(candidate.workspace);
    if (candidate.reviewedRevision !== revision || candidate.evidence.length !== order.checks.length || candidate.evidence.some((item) => item.status !== STATUS.passed || item.revision !== revision)) throw AppError.conflict(AppText.t('候选验证已过期'));
    const commit = await this.git.seal(candidate.workspace, revision, 'delivery: reviewed ' + order.title, candidate.branch);
    this.update(id, (record) => { record.candidate!.commit = commit; record.candidate!.status = STATUS.awaitingAcceptance; record.candidate!.endedAt = new Date().toISOString(); delete record.candidate!.error; for (const task of record.tasks) task.status = STATUS.integrated; record.status = STATUS.awaitingAcceptance; delete record.error; });
  }

  private update(id: string, change: (order: DeliveryOrder) => void): DeliveryOrder {
    const order = this.repository.change(id, change); this.changed(order); return order;
  }
}

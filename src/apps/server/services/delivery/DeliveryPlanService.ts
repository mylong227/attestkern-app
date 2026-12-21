import { COLLAB_OP, STATUS } from '@attestkern/app-contracts';
import { AppText } from '../../../i18n/AppText.ts';
import { AppError } from '../../runtime/AppError.ts';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import type { DeliveryTask } from '../../../../types/delivery/DeliveryTask.ts';
import { DeliveryInput } from './DeliveryInput.ts';
import type { DeliveryOrderStore } from './DeliveryOrderStore.ts';
import { DeliveryOrderState } from './DeliveryOrderState.ts';
import { DeliveryGit } from './DeliveryGit.ts';
import { DeliveryTargetGuard } from './DeliveryTargetGuard.ts';
import { GIT } from '../GitCommand.ts';

/** Keeps next-version planning separate from the immutable running plan. */
export class DeliveryPlanService {
  public constructor(private readonly repository: DeliveryOrderStore, private readonly git: DeliveryGit) {}

  public save(id: string, params: Record<string, unknown>, running: boolean): DeliveryOrder {
    const current = this.repository.get(id);
    if (params['planVersion'] !== current.planVersion) throw AppError.conflict(AppText.t('计划已变化，请刷新后保存'));
    DeliveryOrderState.assertMutable(current);
    const tasks = Array.isArray(params['tasks']) && params['tasks'].length === 0 && current.tasks.length === 0 ? [] : DeliveryInput.tasks(params['tasks']);
    const acceptance = params['acceptance'] === undefined ? current.acceptance : DeliveryInput.strings(params['acceptance'], AppText.t('验收项'));
    if (acceptance.length === 0) throw AppError.validation(AppText.t('至少需要一项交付验收要求'));
    for (const task of tasks) if (task.checkNames.some((name) => !current.checks.some((check) => check.name === name))) throw AppError.validation(AppText.t('任务引用了不存在的验证项'));
    return this.commit(id, { expectedVersion: current.version, intent: { command: COLLAB_OP.delivery.plan, planVersion: current.planVersion, tasks, acceptance } }, (order) => {
      if (running) {
        order.pendingPlan = { sourceVersion: order.planVersion, version: order.planVersion + 1, createdAt: new Date().toISOString(), tasks, acceptance, affectedTaskIds: this.affected(order.tasks, tasks, JSON.stringify(acceptance) !== JSON.stringify(order.acceptance)) };
      } else this.replace(order, tasks, acceptance);
    });
  }

  public applyDraft(id: string): DeliveryOrder {
    const order = this.repository.get(id);
    DeliveryOrderState.assertMutable(order);
    if (order.pendingPlan === undefined || order.pendingPlan.sourceVersion !== order.planVersion) throw AppError.conflict(AppText.t('没有可应用的下一版计划'));
    return this.commit(id, { expectedVersion: order.version, intent: { command: 'delivery.applyDraft', planVersion: order.planVersion } }, (record) => { this.replace(record, order.pendingPlan!.tasks, order.pendingPlan!.acceptance); });
  }

  public async updateBase(id: string): Promise<DeliveryOrder> {
    const order = this.repository.get(id);
    DeliveryOrderState.assertMutable(order);
    const target = order.target === undefined ? await new DeliveryTargetGuard(this.git).capture(order.repo) : { ...order.target, commit: await this.git.run(order.repo, [GIT.revParse, '--verify', order.target.ref]) };
    if (target.commit === order.base && order.target !== undefined) return order;
    return this.commit(id, { expectedVersion: order.version, intent: { command: 'delivery.updateBase', base: target.commit } }, (record) => {
      const tasks = record.pendingPlan?.tasks ?? record.tasks;
      this.replace(record, tasks.length === 0 ? [] : DeliveryInput.tasks(tasks), record.pendingPlan?.acceptance ?? record.acceptance);
      record.base = target.commit; record.target = target;
    });
  }

  private replace(order: DeliveryOrder, tasks: DeliveryTask[], acceptance: string[]): void {
    if (order.tasks.length > 0) { order.plans.push({ version: order.planVersion, tasks: order.tasks, base: order.base, acceptance: [...order.acceptance] }); order.planVersion++; }
    DeliveryOrderState.archiveCandidate(order);
    order.tasks = tasks; order.acceptance = acceptance; order.status = STATUS.draft;
    delete order.pendingPlan; delete order.workflowRunId; delete order.error;
  }

  /** Version-checked durable command; legacy store adapters without command support remain compatible. */
  private commit(id: string, options: { expectedVersion: number; intent: unknown }, change: (order: DeliveryOrder) => void): DeliveryOrder {
    return this.repository.commandChange === undefined
      ? this.repository.change(id, change)
      : this.repository.commandChange(id, change, options);
  }

  private affected(before: DeliveryTask[], after: DeliveryTask[], all: boolean): string[] {
    const ids = new Set([...before, ...after].filter((task) => all || JSON.stringify(this.spec(before.find((row) => row.id === task.id))) !== JSON.stringify(this.spec(after.find((row) => row.id === task.id)))).map((task) => task.id));
    for (let changed = true; changed;) { changed = false; for (const task of [...before, ...after]) if (!ids.has(task.id) && task.dependsOn.some((id) => ids.has(id))) { ids.add(task.id); changed = true; } }
    return [...ids];
  }

  private spec(task: DeliveryTask | undefined): unknown {
    return task === undefined ? null : { title: task.title, prompt: task.prompt, acceptance: task.acceptance, dependsOn: task.dependsOn, checkNames: task.checkNames, outputs: task.outputs ?? [] };
  }
}

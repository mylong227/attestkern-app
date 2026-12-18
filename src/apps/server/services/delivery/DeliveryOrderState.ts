import { STATUS } from '@attestkern/app-contracts';
import { AppText } from '../../../i18n/AppText.ts';
import { AppError } from '../../runtime/AppError.ts';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import type { DeliveryTask } from '../../../../types/delivery/DeliveryTask.ts';
import type { DeliveryAttempt } from '../../../../types/delivery/DeliveryAttempt.ts';

/** Shared delivery invariants. No UI state or I/O is owned here. */
export class DeliveryOrderState {
  private constructor() {}
  public static assertMutable(order: DeliveryOrder): void {
    if (order.status === STATUS.accepted || order.status === STATUS.archived) throw AppError.conflict(AppText.t('已验收或归档的交付单不可修改'));
  }
  public static task(order: DeliveryOrder, id: string): DeliveryTask {
    const task = order.tasks.find((row) => row.id === id);
    if (task === undefined) throw AppError.notFound(AppText.t('任务不存在'));
    return task;
  }
  public static attempt(order: DeliveryOrder, taskId: string, attemptId: string): DeliveryAttempt {
    const attempt = this.task(order, taskId).attempts.find((row) => row.id === attemptId);
    if (attempt === undefined) throw AppError.notFound(AppText.t('执行记录不存在'));
    return attempt;
  }
  public static inputsMatch(order: DeliveryOrder, task: DeliveryTask): boolean {
    const attempt = task.attempts.at(-1);
    return task.dependsOn.every((id) => {
      const upstream = this.task(order, id);
      const artifact = upstream.attempts.at(-1)?.artifact;
      return ([STATUS.ready, STATUS.integrated] as readonly string[]).includes(upstream.status) && artifact !== undefined && attempt?.inputs[id] === artifact;
    });
  }
  public static invalidate(order: DeliveryOrder, id: string, reason: string, includeSelf = true): void {
    const affected = new Set(includeSelf ? [id] : []);
    const upstream = new Set([id]);
    for (let changed = true; changed;) {
      changed = false;
      for (const task of order.tasks) if (!upstream.has(task.id) && task.dependsOn.some((dependency) => upstream.has(dependency))) { upstream.add(task.id); affected.add(task.id); changed = true; }
    }
    for (const task of order.tasks) if (affected.has(task.id)) {
      task.status = STATUS.interrupted; task.reason = reason;
      const attempt = task.attempts.at(-1);
      if (attempt !== undefined) attempt.evidence = attempt.evidence.map((item) => ({ ...item, status: STATUS.stale }));
    }
    if (affected.size > 0) { this.archiveCandidate(order); if (order.status !== STATUS.running && order.status !== STATUS.paused) order.status = STATUS.needsAttention; }
  }
  public static archiveCandidate(order: DeliveryOrder): void {
    if (order.candidate === undefined) return;
    order.candidateHistory ??= [];
    order.candidateHistory.push(structuredClone(order.candidate));
    delete order.candidate;
  }
  public static verified(attempt: DeliveryAttempt, revision: string, requiredChecks: number): boolean {
    return attempt.reviewRevision === revision &&
      attempt.findings.every((finding) => finding.status !== STATUS.open) &&
      attempt.evidence.filter((item) => item.status !== STATUS.skipped).length === requiredChecks &&
      attempt.evidence.every((item) => item.status === STATUS.skipped || (item.status === STATUS.passed && item.revision === revision));
  }
}

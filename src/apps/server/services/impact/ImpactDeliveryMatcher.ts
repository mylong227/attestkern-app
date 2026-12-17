import { IMPACT_AFFECTED_MATCH, IMPACT_AFFECTED_SOURCE } from '@attestkern/app-contracts';
import type { ImpactAffected } from '@attestkern/app-contracts';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import { ImpactPathOverlap } from './ImpactPathOverlap.ts';

/** 提交范围判定依赖（由 analyzer 注入只读 Git 判定）。 */
export interface ImpactCommitRange {
  readonly inRange: (commit: string) => Promise<boolean>;
}

/** 同仓库交付任务：outputs 重叠变更路径，或任务/候选提交落在 base..head 范围内的受影响任务（只读）。 */
export class ImpactDeliveryMatcher {
  /**
   * 同一次分析内按 commit 去重查询：多个任务/订单常指向同一 artifact 或候选提交，
   * 范围判定复用第一次结果，避免为每个任务重复 spawn Git（缓存只活于一次 analyze）。
   * 候选提交按需回退：任务已由 outputs 命中时不再做范围判定。
   */
  public static async match(
    orders: readonly DeliveryOrder[],
    changedPaths: readonly string[],
    range?: ImpactCommitRange,
  ): Promise<ImpactAffected[]> {
    const out: ImpactAffected[] = [];
    const seen = new Set<string>();
    const checked = new Map<string, Promise<boolean>>();
    const inRange = range === undefined ? undefined : (commit: string): Promise<boolean> => {
      const hit = checked.get(commit);
      if (hit !== undefined) return hit;
      const pending = range.inRange(commit);
      checked.set(commit, pending);
      return pending;
    };
    for (const order of orders) {
      const candidateCommit = order.candidate?.commit ?? '';
      for (const task of order.tasks) {
        const outputs = task.outputs ?? [];
        const matched = outputs.filter((output) => ImpactPathOverlap.overlaps(changedPaths, [output]));
        if (matched.length > 0) {
          this.push(out, seen, order.id, task, {
            source: IMPACT_AFFECTED_SOURCE.delivery,
            orderId: order.id,
            taskId: task.id,
            status: task.status,
            match: IMPACT_AFFECTED_MATCH.changedFile,
            paths: matched,
          });
          continue;
        }
        if (inRange === undefined) continue;
        const taskCommit = await this.taskCommitInRange(task, inRange);
        if (taskCommit !== undefined) {
          this.push(out, seen, order.id, task, {
            source: IMPACT_AFFECTED_SOURCE.delivery,
            orderId: order.id,
            taskId: task.id,
            status: task.status,
            match: IMPACT_AFFECTED_MATCH.commitRange,
            commit: taskCommit,
          });
          continue;
        }
        if (candidateCommit !== '' && await inRange(candidateCommit)) {
          this.push(out, seen, order.id, task, {
            source: IMPACT_AFFECTED_SOURCE.delivery,
            orderId: order.id,
            taskId: task.id,
            status: task.status,
            match: IMPACT_AFFECTED_MATCH.commitRange,
            commit: candidateCommit,
          });
        }
      }
    }
    return out;
  }

  private static async taskCommitInRange(
    task: DeliveryOrder['tasks'][number],
    inRange: (commit: string) => Promise<boolean>,
  ): Promise<string | undefined> {
    const commits = new Set<string>();
    for (const attempt of task.attempts) {
      if (typeof attempt.artifact === 'string' && /^[a-f0-9]{40,64}$/u.test(attempt.artifact)) {
        commits.add(attempt.artifact);
      }
    }
    for (const commit of commits) {
      if (await inRange(commit)) return commit;
    }
    return undefined;
  }

  private static push(
    out: ImpactAffected[],
    seen: Set<string>,
    orderId: string,
    task: DeliveryOrder['tasks'][number],
    row: ImpactAffected,
  ): void {
    const key = orderId + ':' + task.id;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(row);
  }
}

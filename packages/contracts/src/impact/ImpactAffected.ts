import type { ImpactAffectedMatch, ImpactAffectedSource, TaskDependencyKind } from '../Vocabulary.ts';
import type { CollaborationTaskStatus, TaskStatus } from '../Statuses.ts';

/** 受影响对象（交付任务或协作任务/订单）。 */
export interface ImpactAffected {
  readonly source: ImpactAffectedSource;
  readonly orderId: string;
  readonly taskId: string;
  readonly repositoryId?: string;
  readonly repositoryName?: string;
  readonly dependencyKind?: TaskDependencyKind;
  readonly status: TaskStatus | CollaborationTaskStatus;
  readonly match: ImpactAffectedMatch;
  /** 命中的源路径（用于回查为什么受影响）。 */
  readonly paths?: string[];
  /** 命中提交范围的任务或候选提交哈希。 */
  readonly commit?: string;
}

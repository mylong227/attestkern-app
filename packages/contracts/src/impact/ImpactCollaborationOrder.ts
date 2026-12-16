import type { ImpactCollaborationTask } from './ImpactCollaborationTask.ts';

/** 影响分析读取的只读协作订单视图。 */
export interface ImpactCollaborationOrder {
  readonly id: string;
  readonly status: string;
  readonly tasks: readonly ImpactCollaborationTask[];
}

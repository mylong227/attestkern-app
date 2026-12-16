import type { ImpactCollaborationRepository } from './ImpactCollaborationRepository.ts';
import type { ImpactCollaborationOrder } from './ImpactCollaborationOrder.ts';

/** 影响分析读取的只读协作依赖视图（不触发网络或写账本）。 */
export interface ImpactCollaborationView {
  readonly projectId: string;
  readonly organizationId: string;
  readonly repositories: readonly ImpactCollaborationRepository[];
  readonly orders: readonly ImpactCollaborationOrder[];
}

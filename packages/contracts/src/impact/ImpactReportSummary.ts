import type { ImpactReportStatus } from '../Statuses.ts';
import type { ImpactStaleReason, RiskLevel } from '../Vocabulary.ts';

/** 影响报告列表摘要。 */
export interface ImpactReportSummary {
  readonly id: string;
  readonly repo: string;
  readonly base: string;
  readonly head: string;
  readonly orderId?: string;
  readonly planVersion?: number;
  readonly policyVersion: number;
  readonly status: ImpactReportStatus;
  readonly riskLevel: RiskLevel;
  readonly createdAt: string;
  readonly changedFiles: number;
  readonly affectedOrders: number;
  readonly affectedTasks: number;
  readonly stale?: boolean;
  readonly staleReason?: ImpactStaleReason;
}

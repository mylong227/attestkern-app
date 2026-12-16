import type { ImpactReport } from './ImpactReport.ts';
import type { ImpactDismissal } from './ImpactDismissal.ts';
import type { ImpactStaleReason } from '../Vocabulary.ts';

/** 报告读取视图：附带读取时计算的过期状态与豁免记录（不改写磁盘报告）。 */
export interface ImpactReportView {
  readonly report: ImpactReport;
  readonly stale: boolean;
  readonly staleReason?: ImpactStaleReason;
  readonly currentHead?: string;
  readonly dismissals: ImpactDismissal[];
}

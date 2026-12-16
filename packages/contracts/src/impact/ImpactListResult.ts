import type { ImpactReportSummary } from './ImpactReportSummary.ts';
import type { ImpactWarning } from './ImpactWarning.ts';

/** 报告列表结果。 */
export interface ImpactListResult {
  readonly reports: ImpactReportSummary[];
  readonly warnings: ImpactWarning[];
}

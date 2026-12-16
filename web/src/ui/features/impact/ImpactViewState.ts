import type { ImpactReportSummary, ImpactReportView, ImpactWarning } from '@attestkern/app-contracts';

/** 影响面板视图状态（控制器唯一可写）。 */
export interface ImpactViewState {
  readonly reports: readonly ImpactReportSummary[];
  readonly selectedId: string | null;
  readonly view: ImpactReportView | null;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly warnings: readonly ImpactWarning[];
}

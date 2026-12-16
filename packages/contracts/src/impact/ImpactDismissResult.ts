import type { ImpactDismissal } from './ImpactDismissal.ts';

/** 豁免操作结果。 */
export interface ImpactDismissResult {
  readonly dismissal: ImpactDismissal;
  readonly dismissals: ImpactDismissal[];
}

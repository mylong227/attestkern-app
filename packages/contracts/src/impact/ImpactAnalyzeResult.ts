import type { ImpactReport } from './ImpactReport.ts';

/** 分析结果：新报告或幂等/语义去重返回的既有报告。 */
export interface ImpactAnalyzeResult {
  readonly report: ImpactReport;
  readonly deduplicated: boolean;
}

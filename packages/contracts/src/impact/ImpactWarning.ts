import type { ImpactWarningCode } from '../Vocabulary.ts';

/** 分析过程中的非阻断告警。 */
export interface ImpactWarning {
  readonly code: ImpactWarningCode;
  readonly value?: string;
  readonly count?: number;
}

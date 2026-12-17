import type { ImpactCollaborationView } from '@attestkern/app-contracts';

/** 只读协作视图读取结果：区分缺失、损坏与可用（分析据状态发告警）。 */
export interface ImpactCollaborationRead {
  readonly kind: 'ok' | 'missing' | 'corrupt';
  readonly view?: ImpactCollaborationView;
}

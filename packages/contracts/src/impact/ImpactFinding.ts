import type { ImpactCategory, ImpactFindingCode, RiskLevel } from '../Vocabulary.ts';

/** 发现项（由确定性规则产生，绑定证据路径）。 */
export interface ImpactFinding {
  readonly id: string;
  readonly code: ImpactFindingCode;
  readonly category: ImpactCategory;
  readonly riskLevel: RiskLevel;
  readonly paths: string[];
  /** 跨仓库依赖影响涉及的协作仓库 id。 */
  readonly repositoryIds?: string[];
  /** 跨仓库依赖影响涉及的任务 id。 */
  readonly taskIds?: string[];
  /** 跨仓库依赖影响涉及的订单 id。 */
  readonly orderIds?: string[];
  /** 大改动等计数。 */
  readonly count?: number;
}

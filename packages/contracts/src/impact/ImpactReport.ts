import type { ImpactCategory } from '../Vocabulary.ts';
import type { ImpactReportStatus } from '../Statuses.ts';
import type { RiskLevel } from '../Vocabulary.ts';
import type { ImpactFile } from './ImpactFile.ts';
import type { ImpactFinding } from './ImpactFinding.ts';
import type { ImpactAffected } from './ImpactAffected.ts';
import type { ImpactWarning } from './ImpactWarning.ts';

/** 绑定提交与策略版本的不可变影响报告。 */
export interface ImpactReport {
  readonly schema: 1;
  readonly id: string;
  readonly repo: string;
  readonly base: string;
  readonly head: string;
  readonly orderId?: string;
  readonly planVersion?: number;
  readonly policyVersion: number;
  readonly requestId: string;
  readonly status: ImpactReportStatus;
  readonly riskLevel: RiskLevel;
  readonly createdAt: string;
  readonly durationMs: number;
  readonly summary: {
    readonly changedFiles: number;
    readonly filesByCategory: Partial<Record<ImpactCategory, number>>;
    readonly affectedOrders: number;
    readonly affectedTasks: number;
    readonly findings: number;
  };
  readonly files: ImpactFile[];
  readonly findings: ImpactFinding[];
  readonly affected: ImpactAffected[];
  /** 生成时观察到的告警（结构快照，内容由生成规则决定）。 */
  readonly warnings: ImpactWarning[];
  readonly contentHash: string;
}

import { IMPACT_CATEGORY } from '@attestkern/app-contracts';
import type { ImpactCategory } from '@attestkern/app-contracts';
import { RuntimeConfig } from '../../../config/RuntimeConfig.ts';
import { IMPACT_POLICY_VERSION } from '@attestkern/app-contracts';

/**
 * 影响分析策略常量（策略表变更时递增 `IMPACT_POLICY_VERSION`）。
 * 可调参数全部来自 `RuntimeConfig.server`（app.json 单源）。
 */
export class ImpactPolicy {
  public static readonly VERSION = IMPACT_POLICY_VERSION;
  public static readonly MAX_CHANGED_FILES = RuntimeConfig.server.impactMaxChangedFiles;
  public static readonly LARGE_CHANGE_THRESHOLD = RuntimeConfig.server.impactLargeChangeThreshold;
  public static readonly DEFAULT_LIST_LIMIT = RuntimeConfig.server.impactDefaultListLimit;
  public static readonly MAX_LIST_LIMIT = RuntimeConfig.server.impactListMaxLimit;
  public static readonly MAX_AFFECTED = RuntimeConfig.server.impactMaxAffected;
  /** 报告存储写锁竞争的异步等待上限（毫秒）：并发请求有界排队，超时如实报占用。 */
  public static readonly LOCK_WAIT_MS = RuntimeConfig.server.impactLockWaitMs;

  /** 生产代码分类（用于中等风险兜底）。 */
  public static readonly PRODUCTION_CATEGORIES: readonly ImpactCategory[] = [
    IMPACT_CATEGORY.server,
    IMPACT_CATEGORY.web,
    IMPACT_CATEGORY.desktop,
  ];
}

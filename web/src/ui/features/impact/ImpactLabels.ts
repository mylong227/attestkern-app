import {
  IMPACT_AFFECTED_MATCH,
  IMPACT_AFFECTED_SOURCE,
  IMPACT_CATEGORY,
  IMPACT_FINDING_CODE,
  IMPACT_FILE_CHANGE,
  IMPACT_REPORT_STATUS,
  IMPACT_STALE_REASON,
  IMPACT_WARNING_CODE,
  RISK_LEVEL,
  TASK_DEPENDENCY_KIND,
} from '@attestkern/app-contracts';
import { t } from '../../i18n/I18n.ts';

/** 影响面板展示标签（中文原文走 t()）。 */
export class ImpactLabels {
  private constructor() {}

  public static category(value: string): string {
    const labels: Record<string, string> = {
      [IMPACT_CATEGORY.contract]: t('契约'),
      [IMPACT_CATEGORY.api]: t('RPC/传输'),
      [IMPACT_CATEGORY.server]: t('服务端'),
      [IMPACT_CATEGORY.web]: t('前端'),
      [IMPACT_CATEGORY.desktop]: t('桌面壳'),
      [IMPACT_CATEGORY.test]: t('测试'),
      [IMPACT_CATEGORY.docs]: t('文档'),
      [IMPACT_CATEGORY.config]: t('配置'),
      [IMPACT_CATEGORY.other]: t('其它'),
    };
    return labels[value] ?? value;
  }

  public static change(value: string): string {
    const labels: Record<string, string> = {
      [IMPACT_FILE_CHANGE.added]: t('新增'),
      [IMPACT_FILE_CHANGE.modified]: t('修改'),
      [IMPACT_FILE_CHANGE.deleted]: t('删除变更'),
      [IMPACT_FILE_CHANGE.renamed]: t('重命名变更'),
    };
    return labels[value] ?? value;
  }

  public static risk(value: string): string {
    const labels: Record<string, string> = {
      [RISK_LEVEL.low]: t('低风险'),
      [RISK_LEVEL.medium]: t('中风险'),
      [RISK_LEVEL.high]: t('高风险'),
    };
    return labels[value] ?? value;
  }

  public static finding(value: string): string {
    const labels: Record<string, string> = {
      [IMPACT_FINDING_CODE.contractChange]: t('契约核心变更'),
      [IMPACT_FINDING_CODE.publicRpcChange]: t('RPC/传输面变更'),
      [IMPACT_FINDING_CODE.crossRepoDependency]: t('跨仓库依赖影响'),
      [IMPACT_FINDING_CODE.sensitivePath]: t('敏感路径变更'),
      [IMPACT_FINDING_CODE.largeChange]: t('大范围改动'),
    };
    return labels[value] ?? value;
  }

  public static status(value: string): string {
    const labels: Record<string, string> = {
      [IMPACT_REPORT_STATUS.complete]: t('完整'),
      [IMPACT_REPORT_STATUS.partial]: t('部分完成'),
    };
    return labels[value] ?? value;
  }

  public static warning(value: string): string {
    const labels: Record<string, string> = {
      [IMPACT_WARNING_CODE.uncommittedChanges]: t('工作区存在未提交改动'),
      [IMPACT_WARNING_CODE.nonAncestor]: t('提交范围不是祖先链'),
      [IMPACT_WARNING_CODE.missingRepository]: t('协作仓库未登记'),
      [IMPACT_WARNING_CODE.missingOrder]: t('绑定交付单缺失'),
      [IMPACT_WARNING_CODE.corruptReport]: t('报告文件损坏'),
      [IMPACT_WARNING_CODE.missingDelivery]: t('交付订单数据缺失'),
      [IMPACT_WARNING_CODE.corruptDelivery]: t('交付订单数据损坏'),
      [IMPACT_WARNING_CODE.missingCollaboration]: t('协作数据缺失'),
      [IMPACT_WARNING_CODE.corruptCollaboration]: t('协作数据损坏'),
    };
    return labels[value] ?? value;
  }

  public static staleReason(value: string): string {
    const labels: Record<string, string> = {
      [IMPACT_STALE_REASON.headMoved]: t('HEAD 已移动'),
      [IMPACT_STALE_REASON.orderChanged]: t('绑定订单计划已变化'),
      [IMPACT_STALE_REASON.orderMissing]: t('绑定订单已缺失'),
      [IMPACT_STALE_REASON.repositoryMissing]: t('仓库已缺失'),
    };
    return labels[value] ?? value;
  }

  public static source(value: string): string {
    const labels: Record<string, string> = {
      [IMPACT_AFFECTED_SOURCE.delivery]: t('交付单'),
      [IMPACT_AFFECTED_SOURCE.collaboration]: t('协作'),
    };
    return labels[value] ?? value;
  }

  public static match(value: string): string {
    const labels: Record<string, string> = {
      [IMPACT_AFFECTED_MATCH.changedFile]: t('文件命中'),
      [IMPACT_AFFECTED_MATCH.commitRange]: t('提交范围命中'),
      [IMPACT_AFFECTED_MATCH.upstreamDependency]: t('上游依赖'),
    };
    return labels[value] ?? value;
  }

  public static dependencyKind(value: string): string {
    const labels: Record<string, string> = {
      [TASK_DEPENDENCY_KIND.commit]: t('提交依赖'),
      [TASK_DEPENDENCY_KIND.contract]: t('契约依赖'),
      [TASK_DEPENDENCY_KIND.order]: t('订单依赖'),
    };
    return labels[value] ?? value;
  }
}

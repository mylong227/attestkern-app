import { IMPACT_REPORT_STATUS, IMPACT_WARNING_CODE } from '@attestkern/app-contracts';
import type {
  ImpactAffected,
  ImpactFile,
  ImpactFinding,
  ImpactReport,
  ImpactWarning,
} from '@attestkern/app-contracts';
import { AppText } from '../../../i18n/AppText.ts';
import { AppError } from '../../runtime/AppError.ts';
import { ImpactClassifier } from './ImpactClassifier.ts';
import { ImpactCollaborationMatcher } from './ImpactCollaborationMatcher.ts';
import { ImpactDeliveryMatcher } from './ImpactDeliveryMatcher.ts';
import { ImpactFindings } from './ImpactFindings.ts';
import { ImpactGitReader } from './ImpactGitReader.ts';
import { ImpactPolicy } from './ImpactPolicy.ts';
import { ImpactReportStore } from './ImpactReportStore.ts';
import type { ImpactDeliveryRead } from './ImpactDeliveryRead.ts';
import type { ImpactCollaborationRead } from './ImpactCollaborationRead.ts';

export interface ImpactAnalyzeRequest {
  readonly repo: string;
  readonly delivery: ImpactDeliveryRead;
  readonly requestId: string;
  readonly base: string;
  readonly head?: string;
  readonly orderId?: string;
  readonly planVersion?: number;
}

export interface ImpactAnalyzeDeps {
  readonly git: ImpactGitReader;
  readonly collaborationReadOf: (repoRoot: string) => ImpactCollaborationRead;
}

/**
 * 影响分析编排器：只读 Git 差异 + 路径分类 + 规则发现 + 同仓库/跨仓库依赖匹配 → 不可变报告。
 * 不写用户工作区、不触发任务或 PR 操作、不读取文件正文；依赖源缺失/损坏时继续并告警。
 */
export class ImpactAnalyzer {
  public constructor(private readonly deps: ImpactAnalyzeDeps) {}

  public async analyze(request: ImpactAnalyzeRequest): Promise<ImpactReport> {
    const started = Date.now();
    const root = request.repo;
    const headInput = request.head ?? 'HEAD';
    const diff = await this.deps.git.diff(root, request.base, headInput);
    if (diff.entries.length > ImpactPolicy.MAX_CHANGED_FILES) {
      throw AppError.validation(AppText.t('变更文件数 {count} 超过影响分析上限 {limit}', {
        count: String(diff.entries.length),
        limit: String(ImpactPolicy.MAX_CHANGED_FILES),
      }));
    }
    const files: ImpactFile[] = diff.entries.map((entry) => ({
      path: entry.path,
      change: ImpactClassifier.changeOf(entry.status),
      category: ImpactClassifier.categoryOf(entry.path),
      ...(entry.oldPath === undefined ? {} : { oldPath: entry.oldPath }),
    }));
    const changedPaths = [...new Set(files.flatMap((file) => file.oldPath === undefined ? [file.path] : [file.path, file.oldPath]))];
    const findings: ImpactFinding[] = ImpactFindings.of(files, ImpactPolicy.LARGE_CHANGE_THRESHOLD, changedPaths);
    const warnings: ImpactWarning[] = [...diff.warnings];
    const deliveryRead = request.delivery;
    if (deliveryRead.kind === 'missing') warnings.push({ code: IMPACT_WARNING_CODE.missingDelivery });
    if (deliveryRead.kind === 'corrupt') warnings.push({ code: IMPACT_WARNING_CODE.corruptDelivery });
    const orders = deliveryRead.orders;
    const deliveryAffected = await ImpactDeliveryMatcher.match(
      orders,
      changedPaths,
      {
        inRange: (commit) => this.deps.git.isCommitInRange(root, diff.base, diff.head, commit),
      },
    );
    const collabAffected = this.collaborationAffected(root, changedPaths, findings, warnings);
    if (request.orderId !== undefined && !orders.some((order) => order.id === request.orderId)) {
      warnings.push({ code: IMPACT_WARNING_CODE.missingOrder, value: request.orderId });
    }
    const affected: ImpactAffected[] = [...deliveryAffected, ...collabAffected];
    if (affected.length > ImpactPolicy.MAX_AFFECTED) {
      throw AppError.validation(AppText.t('受影响对象数 {count} 超过上限 {limit}', {
        count: String(affected.length),
        limit: String(ImpactPolicy.MAX_AFFECTED),
      }));
    }
    const riskLevel = ImpactFindings.riskOf(files, findings, ImpactPolicy.PRODUCTION_CATEGORIES);
    const filesByCategory: Partial<Record<ImpactFile['category'], number>> = {};
    for (const file of files) filesByCategory[file.category] = (filesByCategory[file.category] ?? 0) + 1;
    const affectedOrders = new Set(affected.map((item) => item.orderId));
    const affectedTasks = new Set(affected.map((item) => item.orderId + ':' + item.taskId));
    const status: ImpactReport['status'] = warnings.some((warning) => warning.code === IMPACT_WARNING_CODE.nonAncestor) ? IMPACT_REPORT_STATUS.partial : IMPACT_REPORT_STATUS.complete;
    const reportBase: Omit<ImpactReport, 'contentHash'> = {
      schema: 1,
      id: ImpactReportStore.nextId(),
      repo: root,
      base: diff.base,
      head: diff.head,
      ...(request.orderId === undefined ? {} : { orderId: request.orderId }),
      ...(request.planVersion === undefined ? {} : { planVersion: request.planVersion }),
      policyVersion: ImpactPolicy.VERSION,
      requestId: request.requestId,
      status,
      riskLevel,
      createdAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      summary: {
        changedFiles: files.length,
        filesByCategory,
        affectedOrders: affectedOrders.size,
        affectedTasks: affectedTasks.size,
        findings: findings.length,
      },
      files,
      findings,
      affected,
      warnings,
    };
    const withHash: ImpactReport = { ...reportBase, contentHash: '' };
    return { ...withHash, contentHash: ImpactReportStore.hashOf(withHash) };
  }

  /** 跨仓库协作依赖：缺失/损坏源不阻断基础分析，分别记告警。 */
  private collaborationAffected(
    root: string,
    changedPaths: readonly string[],
    findings: ImpactFinding[],
    warnings: ImpactWarning[],
  ): ImpactAffected[] {
    const read = this.deps.collaborationReadOf(root);
    if (read.kind === 'missing') {
      warnings.push({ code: IMPACT_WARNING_CODE.missingCollaboration });
      return [];
    }
    if (read.kind === 'corrupt' || read.view === undefined) {
      warnings.push({ code: IMPACT_WARNING_CODE.corruptCollaboration });
      return [];
    }
    const matched = ImpactCollaborationMatcher.match(read.view, root, changedPaths);
    if (matched.missingRepository) warnings.push({ code: IMPACT_WARNING_CODE.missingRepository });
    const finding = ImpactCollaborationMatcher.finding(matched);
    if (finding !== undefined) findings.push(finding);
    return matched.affected;
  }
}

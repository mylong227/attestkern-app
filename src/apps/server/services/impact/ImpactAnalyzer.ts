import { IMPACT_REPORT_STATUS, IMPACT_WARNING_CODE } from '@attestkern/app-contracts';
import type {
  ImpactAffected,
  ImpactFile,
  ImpactFinding,
  ImpactReport,
  ImpactWarning,
  ImpactCollaborationView,
} from '@attestkern/app-contracts';
import { AppText } from '../../../i18n/AppText.ts';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import { ImpactClassifier } from './ImpactClassifier.ts';
import { ImpactCollaborationMatcher } from './ImpactCollaborationMatcher.ts';
import { ImpactDeliveryMatcher } from './ImpactDeliveryMatcher.ts';
import { ImpactFindings } from './ImpactFindings.ts';
import { ImpactGitReader } from './ImpactGitReader.ts';
import { ImpactPathOverlap } from './ImpactPathOverlap.ts';
import { ImpactPolicy } from './ImpactPolicy.ts';
import { ImpactReportStore } from './ImpactReportStore.ts';

export interface ImpactAnalyzeRequest {
  readonly repo?: string;
  readonly requestId: string;
  readonly base: string;
  readonly head?: string;
  readonly orderId?: string;
  readonly planVersion?: number;
}

export interface ImpactAnalyzeDeps {
  readonly workspaceRoot: string;
  readonly git: ImpactGitReader;
  readonly ordersOf: (repoRoot: string) => Promise<readonly DeliveryOrder[]>;
  readonly collaborationViewOf: (repoRoot: string, dbPath: string) => ImpactCollaborationView | undefined;
  readonly collaborationDbPath: string;
}

/**
 * 影响分析编排器：只读 Git 差异 + 路径分类 + 规则发现 + 同仓库/跨仓库依赖匹配 → 不可变报告。
 * 不写用户工作区、不触发任务或 PR 操作、不读取文件正文。
 */
export class ImpactAnalyzer {
  public constructor(private readonly deps: ImpactAnalyzeDeps) {}

  public async analyze(request: ImpactAnalyzeRequest): Promise<ImpactReport> {
    const started = Date.now();
    const root = await this.deps.git.root(this.deps.workspaceRoot, request.repo);
    const headInput = request.head ?? 'HEAD';
    const diff = await this.deps.git.diff(root, request.base, headInput);
    if (diff.entries.length > ImpactPolicy.MAX_CHANGED_FILES) {
      throw new Error(AppText.t('变更文件数 {count} 超过影响分析上限 {limit}', {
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
    const findingsInput = files.map((file) => ({ path: file.path, change: file.change, category: file.category }));
    const findings: ImpactFinding[] = ImpactFindings.of(findingsInput, ImpactPolicy.LARGE_CHANGE_THRESHOLD);
    const warnings: ImpactWarning[] = [...diff.warnings];
    const storedOrders = await this.deps.ordersOf(root);
    const orders = storedOrders.filter((order) => typeof order.repo !== 'string' || order.repo === '' || ImpactPathOverlap.same(order.repo, root));
    const deliveryAffected = await ImpactDeliveryMatcher.match(
      orders,
      files.map((file) => file.path),
      {
        inRange: (commit) => this.deps.git.isCommitInRange(root, diff.base, diff.head, commit),
      },
    );
    let collabAffected: ImpactAffected[] = [];
    try {
      const view = this.deps.collaborationViewOf(root, this.deps.collaborationDbPath);
      const matched = ImpactCollaborationMatcher.match(view, root, files.map((file) => file.path));
      if (matched.missingRepository) warnings.push({ code: IMPACT_WARNING_CODE.missingRepository });
      collabAffected = matched.affected;
      const finding = ImpactCollaborationMatcher.finding(matched);
      if (finding !== undefined) findings.push(finding);
    } catch {
      warnings.push({ code: IMPACT_WARNING_CODE.missingRepository });
    }
    if (request.orderId !== undefined) {
      const order = orders.find((item) => item.id === request.orderId);
      if (order === undefined) {
        if (storedOrders.some((item) => item.id === request.orderId)) {
          throw new Error(AppText.t('绑定交付单不属于当前项目'));
        }
        warnings.push({ code: IMPACT_WARNING_CODE.missingOrder, value: request.orderId });
      } else if (request.planVersion !== undefined && order.planVersion !== request.planVersion) {
        throw new Error(AppText.t('计划版本已变化，请刷新后重试'));
      }
    }
    const affected: ImpactAffected[] = [...deliveryAffected, ...collabAffected];
    if (affected.length > ImpactPolicy.MAX_AFFECTED) {
      throw new Error(AppText.t('受影响对象数 {count} 超过上限 {limit}', {
        count: String(affected.length),
        limit: String(ImpactPolicy.MAX_AFFECTED),
      }));
    }
    const riskLevel = ImpactFindings.riskOf(findingsInput, findings, ImpactPolicy.PRODUCTION_CATEGORIES);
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
}

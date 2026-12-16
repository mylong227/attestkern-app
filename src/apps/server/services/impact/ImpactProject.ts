import { AppText } from '../../../i18n/AppText.ts';
import { IMPACT_STALE_REASON } from '@attestkern/app-contracts';
import type {
  ImpactAnalyzeResult,
  ImpactCollaborationView,
  ImpactDismissResult,
  ImpactListResult,
  ImpactReport,
  ImpactReportSummary,
  ImpactReportView,
} from '@attestkern/app-contracts';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import { ImpactAnalyzer } from './ImpactAnalyzer.ts';
import { ImpactGitReader } from './ImpactGitReader.ts';
import { ImpactInput } from './ImpactInput.ts';
import { ImpactPolicy } from './ImpactPolicy.ts';
import { ImpactReportStore } from './ImpactReportStore.ts';

export interface ImpactProjectDeps {
  readonly repoRoot: () => Promise<string>;
  readonly workspaceRoot: () => string;
  readonly directory: string;
  readonly git: ImpactGitReader;
  readonly ordersOf: (repoRoot: string) => Promise<readonly DeliveryOrder[]>;
  readonly collaborationViewOf: (repoRoot: string, dbPath: string) => ImpactCollaborationView | undefined;
  readonly collaborationDbPath: string;
}

/** 项目级影响分析门面：校验入参、幂等/语义去重、stale 计算与豁免校验。 */
export class ImpactProject {
  private readonly store: ImpactReportStore;
  private readonly analyzer: ImpactAnalyzer;

  public constructor(private readonly deps: ImpactProjectDeps) {
    this.store = new ImpactReportStore(deps.directory);
    this.analyzer = new ImpactAnalyzer({
      workspaceRoot: deps.workspaceRoot(),
      git: deps.git,
      ordersOf: deps.ordersOf,
      collaborationViewOf: deps.collaborationViewOf,
      collaborationDbPath: deps.collaborationDbPath,
    });
  }

  public async analyze(params: Record<string, unknown>): Promise<ImpactAnalyzeResult> {
    const requestId = ImpactInput.text(params['requestId'], AppText.t('分析请求标识'), 100);
    const existingByRequest = this.store.findByRequestId(requestId);
    if (existingByRequest !== undefined) return { report: existingByRequest, deduplicated: true };
    const repoOverride = params['repo'] === undefined ? undefined : ImpactInput.text(params['repo'], AppText.t('仓库路径'), 4096);
    const base = ImpactInput.ref(params['base'], AppText.t('基准提交'));
    const headInput = params['head'] === undefined ? undefined : ImpactInput.ref(params['head'], AppText.t('目标提交'));
    const orderId = params['orderId'] === undefined ? undefined : ImpactInput.text(params['orderId'], AppText.t('交付单 id'), 100);
    const planVersion = params['planVersion'] === undefined ? undefined : ImpactInput.integer(params['planVersion'], AppText.t('计划版本'), 1, Number.MAX_SAFE_INTEGER);
    const report = await this.analyzer.analyze({
      ...(repoOverride === undefined ? {} : { repo: repoOverride }),
      requestId,
      base,
      ...(headInput === undefined ? {} : { head: headInput }),
      ...(orderId === undefined ? {} : { orderId }),
      ...(planVersion === undefined ? {} : { planVersion }),
    });
    const semanticKey = ImpactReportStore.semanticKey(report);
    const existingBySemantic = this.store.findBySemanticKey(semanticKey);
    if (existingBySemantic !== undefined) return { report: existingBySemantic, deduplicated: true };
    return { report: this.store.create(report), deduplicated: false };
  }

  public async get(params: Record<string, unknown>): Promise<ImpactReportView> {
    await this.ensureRepo(params['repo']);
    const id = ImpactInput.text(params['id'], AppText.t('影响报告 id'), 100);
    const root = await this.deps.repoRoot();
    const repositoryAvailable = this.deps.git.exists(root);
    const currentHead = repositoryAvailable ? await this.deps.git.head(root) : undefined;
    const orders = await this.deps.ordersOf(root);
    return this.store.view(id, (report) => this.staleOf(report, currentHead, orders, repositoryAvailable));
  }

  public async list(params: Record<string, unknown>): Promise<ImpactListResult> {
    await this.ensureRepo(params['repo']);
    const limit = params['limit'] === undefined
      ? ImpactPolicy.DEFAULT_LIST_LIMIT
      : ImpactInput.integer(params['limit'], AppText.t('列表条数'), 1, ImpactPolicy.MAX_LIST_LIMIT);
    const root = await this.deps.repoRoot();
    const repositoryAvailable = this.deps.git.exists(root);
    const currentHead = repositoryAvailable ? await this.deps.git.head(root) : undefined;
    const orders = await this.deps.ordersOf(root);
    const listed = this.store.list();
    const reports: ImpactReportSummary[] = listed.reports
      .slice()
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, limit)
      .map((report) => {
        const stale = this.staleOf(report, currentHead, orders, repositoryAvailable);
        return {
          id: report.id,
          repo: report.repo,
          base: report.base,
          head: report.head,
          ...(report.orderId === undefined ? {} : { orderId: report.orderId }),
          ...(report.planVersion === undefined ? {} : { planVersion: report.planVersion }),
          policyVersion: report.policyVersion,
          status: report.status,
          riskLevel: report.riskLevel,
          createdAt: report.createdAt,
          changedFiles: report.summary.changedFiles,
          affectedOrders: report.summary.affectedOrders,
          affectedTasks: report.summary.affectedTasks,
          stale: stale.stale,
          ...(stale.staleReason === undefined ? {} : { staleReason: stale.staleReason }),
        };
      });
    return { reports, warnings: listed.warnings };
  }

  public async dismiss(params: Record<string, unknown>): Promise<ImpactDismissResult> {
    await this.ensureRepo(params['repo']);
    const id = ImpactInput.text(params['id'], AppText.t('影响报告 id'), 100);
    const findingId = ImpactInput.text(params['findingId'], AppText.t('发现项 id'), 100);
    const reason = ImpactInput.text(params['reason'], AppText.t('处理依据'), 4000);
    const reportHash = ImpactInput.text(params['reportHash'], AppText.t('报告哈希'), 128);
    const view = this.store.view(id, () => ({ stale: false }));
    if (view.report.contentHash !== reportHash) {
      throw new Error(AppText.t('报告哈希不匹配，请刷新后重试'));
    }
    if (!view.report.findings.some((finding) => finding.id === findingId)) {
      throw new Error(AppText.t('发现项不存在'));
    }
    return this.store.dismiss({ report: view.report, findingId, reason, actorId: 'local-owner' });
  }

  public close(): void {
    this.store.close();
  }

  private async ensureRepo(repo: unknown): Promise<void> {
    if (repo === undefined) return;
    const requested = ImpactInput.text(repo, AppText.t('仓库路径'), 4096);
    const root = await this.deps.repoRoot();
    const left = process.platform === 'win32' ? root.toLowerCase() : root;
    const right = process.platform === 'win32' ? requested.toLowerCase() : requested;
    if (left !== right) throw new Error(AppText.t('当前项目已变化，请刷新影响分析'));
  }

  private staleOf(
    report: ImpactReport,
    currentHead: string | undefined,
    orders: readonly DeliveryOrder[],
    repositoryAvailable: boolean,
  ): Pick<ImpactReportView, 'stale' | 'staleReason' | 'currentHead'> {
    const base = currentHead === undefined ? {} : { currentHead };
    if (!repositoryAvailable) {
      return { ...base, stale: true, staleReason: IMPACT_STALE_REASON.repositoryMissing };
    }
    if (report.orderId !== undefined) {
      const order = orders.find((item) => item.id === report.orderId);
      if (order === undefined) return { ...base, stale: true, staleReason: IMPACT_STALE_REASON.orderMissing };
      if (report.planVersion !== undefined && order.planVersion !== report.planVersion) {
        return { ...base, stale: true, staleReason: IMPACT_STALE_REASON.orderChanged };
      }
    }
    if (currentHead !== undefined && currentHead !== report.head) {
      return { ...base, stale: true, staleReason: IMPACT_STALE_REASON.headMoved };
    }
    return { ...base, stale: false };
  }
}

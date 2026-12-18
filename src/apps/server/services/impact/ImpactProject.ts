import { AppText } from '../../../i18n/AppText.ts';
import { IMPACT_STALE_REASON } from '@attestkern/app-contracts';
import type {
  ImpactAnalyzeResult,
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
import { ImpactPathOverlap } from './ImpactPathOverlap.ts';
import { ImpactPolicy } from './ImpactPolicy.ts';
import { ImpactReportStore } from './ImpactReportStore.ts';
import type { ImpactDeliveryRead } from './ImpactDeliveryRead.ts';
import type { ImpactCollaborationRead } from './ImpactCollaborationRead.ts';
import { AppError } from '../../runtime/AppError.ts';

export interface ImpactProjectDeps {
  readonly repoRoot: () => Promise<string>;
  readonly directory: string;
  readonly legacyDirectory?: string;
  readonly git: ImpactGitReader;
  readonly deliveryReadOf: (repoRoot: string) => Promise<ImpactDeliveryRead>;
  readonly collaborationReadOf: (repoRoot: string) => ImpactCollaborationRead;
  readonly foreignOrderExists: (repoRoot: string, orderId: string) => boolean;
}

/** 项目级影响分析门面：校验入参、幂等/语义去重、stale 计算与豁免校验。 */
export class ImpactProject {
  private readonly store: ImpactReportStore;
  private readonly analyzer: ImpactAnalyzer;

  public constructor(private readonly deps: ImpactProjectDeps) {
    this.store = new ImpactReportStore(deps.directory, deps.legacyDirectory);
    this.analyzer = new ImpactAnalyzer({
      git: deps.git,
      collaborationReadOf: deps.collaborationReadOf,
    });
  }

  public async analyze(params: Record<string, unknown>): Promise<ImpactAnalyzeResult> {
    const requestId = ImpactInput.text(params['requestId'], AppText.t('分析请求标识'), 100);
    const base = ImpactInput.ref(params['base'], AppText.t('基准提交'));
    const headInput = params['head'] === undefined ? undefined : ImpactInput.ref(params['head'], AppText.t('目标提交'));
    const orderId = params['orderId'] === undefined ? undefined : ImpactInput.text(params['orderId'], AppText.t('交付单 id'), 100);
    const planVersion = params['planVersion'] === undefined ? undefined : ImpactInput.integer(params['planVersion'], AppText.t('计划版本'), 1, Number.MAX_SAFE_INTEGER);
    const root = await this.ensureRepo(params['repo']);
    const delivery = await this.deliveryFor(root, orderId, planVersion);
    const existingByRequest = this.store.findByRequestId(requestId, root, orderId, planVersion);
    if (existingByRequest !== undefined) return { report: existingByRequest, deduplicated: true };
    const report = await this.analyzer.analyze({
      repo: root,
      delivery,
      requestId,
      base,
      ...(headInput === undefined ? {} : { head: headInput }),
      ...(orderId === undefined ? {} : { orderId }),
      ...(planVersion === undefined ? {} : { planVersion }),
    });
    const saved = await this.store.createOrGet(report);
    return { report: saved.report, deduplicated: saved.deduplicated };
  }

  public async get(params: Record<string, unknown>): Promise<ImpactReportView> {
    const root = await this.ensureRepo(params['repo']);
    const id = ImpactInput.text(params['id'], AppText.t('影响报告 id'), 100);
    const repositoryAvailable = this.deps.git.exists(root);
    const currentHead = repositoryAvailable ? await this.deps.git.head(root) : undefined;
    const orders = repositoryAvailable ? (await this.deliveryFor(root)).orders : [];
    return this.store.view(id, root, (report) => this.staleOf(report, currentHead, orders, repositoryAvailable));
  }

  public async list(params: Record<string, unknown>): Promise<ImpactListResult> {
    const root = await this.ensureRepo(params['repo']);
    const limit = params['limit'] === undefined
      ? ImpactPolicy.DEFAULT_LIST_LIMIT
      : ImpactInput.integer(params['limit'], AppText.t('列表条数'), 1, ImpactPolicy.MAX_LIST_LIMIT);
    const repositoryAvailable = this.deps.git.exists(root);
    const currentHead = repositoryAvailable ? await this.deps.git.head(root) : undefined;
    const orders = repositoryAvailable ? (await this.deliveryFor(root)).orders : [];
    const listed = this.store.list(root);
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
    const root = await this.ensureRepo(params['repo']);
    const id = ImpactInput.text(params['id'], AppText.t('影响报告 id'), 100);
    const findingId = ImpactInput.text(params['findingId'], AppText.t('发现项 id'), 100);
    const reason = ImpactInput.text(params['reason'], AppText.t('处理依据'), 4000);
    const reportHash = ImpactInput.text(params['reportHash'], AppText.t('报告哈希'), 128);
    const view = this.store.view(id, root, () => ({ stale: false }));
    if (view.report.contentHash !== reportHash) {
      throw AppError.conflict(AppText.t('报告哈希不匹配，请刷新后重试'));
    }
    if (!view.report.findings.some((finding) => finding.id === findingId)) {
      throw AppError.notFound(AppText.t('发现项不存在'));
    }
    return await this.store.dismiss({ report: view.report, findingId, reason, actorId: 'local-owner' });
  }

  public close(): void {
    this.store.close();
  }

  private async ensureRepo(repo: unknown): Promise<string> {
    const root = await this.deps.repoRoot();
    if (repo === undefined) return root;
    const requested = ImpactInput.text(repo, AppText.t('仓库路径'), 4096);
    if (!ImpactPathOverlap.same(requested, root)) {
      throw AppError.conflict(AppText.t('当前项目已变化，请刷新影响分析'));
    }
    return root;
  }

  /** 列表、详情和分析使用相同的仓库范围。分析时在重放请求前核对绑定。 */
  private async deliveryFor(root: string, orderId?: string, planVersion?: number): Promise<ImpactDeliveryRead> {
    const read = await this.deps.deliveryReadOf(root);
    const orders = read.orders.filter((order) => ImpactPathOverlap.same(order.repo, root));
    if (orderId !== undefined) {
      const order = orders.find((item) => item.id === orderId);
      if (order === undefined) {
        if (read.orders.some((item) => item.id === orderId) || this.deps.foreignOrderExists(root, orderId)) {
          throw AppError.conflict(AppText.t('绑定交付单不属于当前项目'));
        }
      } else if (planVersion !== undefined && order.planVersion !== planVersion) {
        throw AppError.conflict(AppText.t('计划版本已变化，请刷新后重试'));
      }
    }
    return { kind: read.kind, orders };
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

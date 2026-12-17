// observability 域 API（W4 域拆分，2026-11-21）：方法自 ApiClient 原样迁移，宿主从 ApiClient 换成 transport 注入。
// this.rpc 字面量形态保留（apiClientParity 判据按字面量提取，提取源已同步改为 core/api/ 目录）。
import { RPC } from '@attestkern/app-contracts';
import type { ApiTransport } from './RpcTransport.ts';

/** observability 域的 RPC 面。 */
export class ObservabilityApi {
  /** 共享传输（ApiClient 本体：统一 JSON-RPC 入口 + 错误分类 + 鉴权头）。 */
  private readonly rpc: ApiTransport;

  /** @param rpc 共享传输。 */
  public constructor(rpc: ApiTransport) {
    this.rpc = rpc;
  }

  /** Token 消耗统计：按模型 / 按会话聚合调用次数与 token 用量。 */
  public usageStats(): Promise<{
    source: 'disk' | 'live';
    dir: string;
    byModel: Record<string, { calls: number; prompt: number; completion: number; total: number }>;
    total: { calls: number; prompt: number; completion: number; total: number };
    sessions: { sessionId: string; calls: number; total: number }[];
  }> {
    return this.rpc(RPC.usage.stats, {});
  }
  /**
   * daemon 运行态（只读，2026-10-11 Web 交付）：与 `attestkern daemon status` **同一事实源**
   * （服务端用同一个 `DaemonController`、同一默认 pid 文件 `~/.attestkern/daemon.pid`）。
   * @returns `{running, pid?}`；未运行时 `running:false` 且无 pid。
   */
  public daemonStatus(): Promise<{ running: boolean; pid?: number }> {
    return this.rpc(RPC.daemon.status, {});
  }
  /**
   * 环境诊断报告（只读，2026-10-11 Web 交付）。
   *
   * 注意返回体是**判别联合**：`ok:false` 表示服务端**未接线**（serve 未注入实现），
   * 面板必须如实显示"未接线"，**不得**把它渲染成"一切正常"。
   * @param workspaceRoot 可选工作区（缺省由服务端取自身工作区）。
   * @returns `{ok:true, report}` 或 `{ok:false, reason}`。
   */
  public doctorReport(workspaceRoot?: string): Promise<
    | { ok: true; report: import('../../types/Models.ts').DoctorReportLike }
    | { ok: false; reason: string }
  > {
    return this.rpc(RPC.doctor.report, workspaceRoot === undefined ? undefined : { workspaceRoot });
  }

  /**
   * 内核健康快照（只读，2026-11-15 alpha.19 哨兵桥）。
   *
   * 服务端聚合**本进程实际可观测**的分区；未装配的分区如实报 `absent`（不是故障）。
   * @returns 七分区健康报告（含人读 summary）
   */
  public kernelHealth(): Promise<import('../../types/Models.ts').KernelHealthSnapshotLike> {
    return this.rpc(RPC.kernel.health, {});
  }

  /**
   * 审计事件查询（只读，2026-10-11 Web 交付）。
   *
   * 返回体是**判别联合**：`ok:false` 表示服务端**未接线 audit sink**，面板必须如实显示"未接线"，
   * **不得**把空数组渲染成"审计无记录"。
   * @param params 过滤条件（时间窗 / 类型 / 会话 / actor / 条数上限）
   * @returns `{ok:true, events}` 或 `{ok:false, reason}`
   */
  public auditQuery(params: {
    since?: string;
    until?: string;
    type?: string;
    session?: string;
    actor?: string;
    limit?: number;
  }): Promise<import('../../types/Models.ts').AuditQueryResult> {
    return this.rpc(RPC.audit.query, params);
  }

  /**
   * 只读 trace 自省（T4.5，2026-10-11 Web 交付）：取某会话的冻结条目快照。
   * @param params 会话 id + 可选条数上限 / 类别过滤
   * @returns `{session, entries, count, error?}`
   */
  public traceRead(params: {
    session: string;
    limit?: number;
    kind?: string;
  }): Promise<import('../../types/Models.ts').TraceReadResultLike> {
    return this.rpc(RPC.trace.read, { sessionId: params.session, ...(params.kind === undefined ? {} : { kind: params.kind }), ...(params.limit === undefined ? {} : { limit: params.limit }) });
  }
  /** 今日余额（本地日内预算）× 各模型配额。 */
  public quotaGet(): Promise<import('../../types/Models.ts').QuotaStatus> {
    return this.rpc(RPC.quota.get, {});
  }
  /** 调整配额档位与基础日预算。 */
  public quotaSet(patch: {
    plan?: string;
    dailyTokens?: number;
  }): Promise<import('../../types/Models.ts').QuotaStatus> {
    return this.rpc(RPC.quota.set, patch);
  }
}

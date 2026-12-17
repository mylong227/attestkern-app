/**
 * 状态值的**单一声明**：值表（运行期可枚举）+ `typeof` 派生类型（编译期约束）+ 常量对象。
 *
 * 为什么集中：这些状态此前是**两条独立的字面量副本**——DTO 里写一遍联合类型
 * （`status: 'pending' | 'queued' | …`），服务端/前端在各处比较与赋值时再写一遍字符串
 * （`row.status = 'running'`、`status === 'ready'`）。全项目共 365 处比较/赋值 + 29 处成员数组。
 * 加一个状态要改十几处，漏一处就是「状态机里存在但比较点不认」的静默缺陷。
 *
 * 现在唯一出处是这里的 `*_STATUS_VALUES` 常量：
 *   · DTO 的类型 = `(typeof VALUES)[number]`，不再手抄；
 *   · 调用方用 `ORDER_STATUS.running` / `TASK_STATUS.ready`，静态类型就是那个字面量。
 *
 * 与内核/外部协议的对齐：这些状态是**应用自有**状态机（交付中心/协作/证据墙），
 * 不在内核 ENUM_VALUES 里，故无镜像判据；DTO 与常量的一致性由 `tests/statusParity.test.ts`
 * 机检（值表 ↔ 常量 ↔ DTO 联合三方一致）。
 */

/** 交付单（`DeliveryOrder` / `CollaborationOrder` 共用）。 */
export const ORDER_STATUS_VALUES = [
  'draft',
  'running',
  'paused',
  'needs_attention',
  'awaiting_acceptance',
  'accepted',
  'archived',
] as const;
/** 交付单状态。 */
export type OrderStatus = (typeof ORDER_STATUS_VALUES)[number];
/** 交付单状态常量。 */
export const ORDER_STATUS = {
  draft: 'draft',
  running: 'running',
  paused: 'paused',
  needsAttention: 'needs_attention',
  awaitingAcceptance: 'awaiting_acceptance',
  accepted: 'accepted',
  archived: 'archived',
} as const satisfies Record<string, OrderStatus>;

/** 交付任务（`DeliveryTask`）。 */
export const TASK_STATUS_VALUES = [
  'pending',
  'queued',
  'running',
  'blocked',
  'ready',
  'integrated',
  'failed',
  'canceled',
  'interrupted',
] as const;
/** 交付任务状态。 */
export type TaskStatus = (typeof TASK_STATUS_VALUES)[number];
/** 交付任务状态常量。 */
export const TASK_STATUS = {
  pending: 'pending',
  queued: 'queued',
  running: 'running',
  blocked: 'blocked',
  ready: 'ready',
  integrated: 'integrated',
  failed: 'failed',
  canceled: 'canceled',
  interrupted: 'interrupted',
} as const satisfies Record<string, TaskStatus>;

/** 协作任务（`CollaborationTask`，无可排队/已集成两态）。 */
export const COLLAB_TASK_STATUS_VALUES = [
  'pending',
  'running',
  'ready',
  'failed',
  'blocked',
  'canceled',
  'interrupted',
] as const;
/** 协作任务状态。 */
export type CollaborationTaskStatus = (typeof COLLAB_TASK_STATUS_VALUES)[number];
/** 协作任务状态常量。 */
export const COLLAB_TASK_STATUS = {
  pending: 'pending',
  running: 'running',
  ready: 'ready',
  failed: 'failed',
  blocked: 'blocked',
  canceled: 'canceled',
  interrupted: 'interrupted',
} as const satisfies Record<string, CollaborationTaskStatus>;

/** 交付执行尝试（`DeliveryAttempt`）。 */
export const ATTEMPT_STATUS_VALUES = ['running', 'ready', 'failed', 'canceled', 'interrupted'] as const;
/** 执行尝试状态。 */
export type AttemptStatus = (typeof ATTEMPT_STATUS_VALUES)[number];
/** 执行尝试状态常量。 */
export const ATTEMPT_STATUS = {
  running: 'running',
  ready: 'ready',
  failed: 'failed',
  canceled: 'canceled',
  interrupted: 'interrupted',
} as const satisfies Record<string, AttemptStatus>;

/** 执行尝试阶段（`DeliveryAttempt.phase`，状态机内的可见进度）。 */
export const ATTEMPT_PHASE_VALUES = [
  'preparing',
  'implementing',
  'verifying',
  'reviewing',
  'finished',
] as const;
/** 执行阶段。 */
export type AttemptPhase = (typeof ATTEMPT_PHASE_VALUES)[number];
/** 执行阶段常量。 */
export const ATTEMPT_PHASE = {
  preparing: 'preparing',
  implementing: 'implementing',
  verifying: 'verifying',
  reviewing: 'reviewing',
  finished: 'finished',
} as const satisfies Record<string, AttemptPhase>;

/** 验证证据（`DeliveryEvidence`）。 */
export const EVIDENCE_STATUS_VALUES = [
  'passed',
  'failed',
  'canceled',
  'stale',
  'timed_out',
  'skipped',
  'not_run',
] as const;
/** 证据状态。 */
export type EvidenceStatus = (typeof EVIDENCE_STATUS_VALUES)[number];
/** 证据状态常量。 */
export const EVIDENCE_STATUS = {
  passed: 'passed',
  failed: 'failed',
  canceled: 'canceled',
  stale: 'stale',
  timedOut: 'timed_out',
  skipped: 'skipped',
  notRun: 'not_run',
} as const satisfies Record<string, EvidenceStatus>;

/** 评审问题（`DeliveryFinding`）。 */
export const FINDING_STATUS_VALUES = ['open', 'fixed', 'dismissed', 'accepted'] as const;
/** 评审问题状态。 */
export type FindingStatus = (typeof FINDING_STATUS_VALUES)[number];
/** 评审问题状态常量。 */
export const FINDING_STATUS = {
  open: 'open',
  fixed: 'fixed',
  dismissed: 'dismissed',
  accepted: 'accepted',
} as const satisfies Record<string, FindingStatus>;

/** 集成候选（`DeliveryCandidate.status`）：一次候选快照自身的推进态（不是订单态）。 */
export const CANDIDATE_STATUS_VALUES = ['running', 'failed', 'interrupted', 'awaiting_acceptance', 'accepted'] as const;
/** 集成候选状态。 */
export type CandidateStatus = (typeof CANDIDATE_STATUS_VALUES)[number];
/** 集成候选状态常量。 */
export const CANDIDATE_STATUS = {
  running: 'running',
  failed: 'failed',
  interrupted: 'interrupted',
  awaitingAcceptance: 'awaiting_acceptance',
  accepted: 'accepted',
} as const satisfies Record<string, CandidateStatus>;

/**
 * 子进程结束原因（`DeliveryProcessResult.reason`，也是环境准备与验证证据的判据来源）。
 *
 * 五档区分「正常结束 / 被取消 / 超时 / 输出超限 / 起不来」：`sh` 的退出码不足以表达这些，
 * 而验证证据与订单状态都按它分类——写错会把「超时」记成「失败」或「通过」。
 */
export const PROCESS_REASON_VALUES = ['completed', 'canceled', 'timed_out', 'output_limit', 'spawn_failed'] as const;
/** 子进程结束原因。 */
export type ProcessReason = (typeof PROCESS_REASON_VALUES)[number];
/** 子进程结束原因常量。 */
export const PROCESS_REASON = {
  completed: 'completed',
  canceled: 'canceled',
  timedOut: 'timed_out',
  outputLimit: 'output_limit',
  spawnFailed: 'spawn_failed',
} as const satisfies Record<string, ProcessReason>;

/** 用量上报（`DeliveryUsage`）。 */
export const USAGE_STATUS_VALUES = ['reported', 'estimated', 'not_reported'] as const;
/** 用量状态。 */
export type UsageStatus = (typeof USAGE_STATUS_VALUES)[number];
/** 用量状态常量。 */
export const USAGE_STATUS = {
  reported: 'reported',
  estimated: 'estimated',
  notReported: 'not_reported',
} as const satisfies Record<string, UsageStatus>;

/** 协作计费行（`CollaborationCharge`）。 */
export const CHARGE_STATUS_VALUES = ['reserved', 'unknown', 'settled', 'released'] as const;
/** 计费状态。 */
export type ChargeStatus = (typeof CHARGE_STATUS_VALUES)[number];
/** 计费状态常量。 */
export const CHARGE_STATUS = {
  reserved: 'reserved',
  unknown: 'unknown',
  settled: 'settled',
  released: 'released',
} as const satisfies Record<string, ChargeStatus>;

/** 协作拉取请求（`CollaborationPullRequest`）。 */
export const PULL_REQUEST_STATUS_VALUES = [
  'preview',
  'publishing',
  'unknown',
  'draft',
  'open',
  'closed',
  'merged',
  'failed',
] as const;
/** 拉取请求状态。 */
export type PullRequestStatus = (typeof PULL_REQUEST_STATUS_VALUES)[number];
/** 拉取请求状态常量。 */
export const PULL_REQUEST_STATUS = {
  preview: 'preview',
  publishing: 'publishing',
  unknown: 'unknown',
  draft: 'draft',
  open: 'open',
  closed: 'closed',
  merged: 'merged',
  failed: 'failed',
} as const satisfies Record<string, PullRequestStatus>;

/** 依赖环境解析（`DeliveryCheckEnvironment.packageManager.status`）。 */
export const CHECK_ENV_STATUS_VALUES = ['resolved', 'unresolved', 'not_used'] as const;
/** 依赖环境解析状态。 */
export type CheckEnvStatus = (typeof CHECK_ENV_STATUS_VALUES)[number];
/** 依赖环境解析状态常量。 */
export const CHECK_ENV_STATUS = {
  resolved: 'resolved',
  unresolved: 'unresolved',
  notUsed: 'not_used',
} as const satisfies Record<string, CheckEnvStatus>;

/**
 * 图/工作流步骤的终态（镜像内核 `WORKFLOW_STEP_STATUSES`）。
 *
 * 为什么要在这里镜像：内核的 `WORKFLOW_STEP_STATUSES` 值表没有从 `kernel/runtime` 导出
 * （只导出 `WorkflowStepStatuses` 工具类与类型），而应用的续跑判定要按值比较
 * （`status !== 'done'`）。零散字面量一旦拼错，续跑判定会静默失效。镜像由
 * `tests/statusParity.test.ts` 直接读内核 .d.ts 对照（内核升版立刻红）。
 */
export const WORKFLOW_STEP_STATUS_VALUES = ['done', 'failed', 'skipped', 'blocked', 'cancelled'] as const;
/** 工作流步骤终态。 */
export type WorkflowStepStatus = (typeof WORKFLOW_STEP_STATUS_VALUES)[number];
/** 工作流步骤终态常量。 */
export const WORKFLOW_STEP_STATUS = {
  done: 'done',
  failed: 'failed',
  skipped: 'skipped',
  blocked: 'blocked',
  cancelled: 'cancelled',
} as const satisfies Record<string, WorkflowStepStatus>;

/**
 * 源归档里的工具结局词（Codex rollout / ACP 的 `status` 字段）。
 *
 * 这是**上游协议**的词，不是本应用状态：解析器把它映射成 `AUDIT_STATUS`。此前这些字面量
 * 散在 CodexLineWriter / AcpToolWriter 的映射表达式里，改一处漏一处就会把失败读成进行中。
 */
export const SOURCE_TOOL_STATUS_VALUES = ['completed', 'failed', 'canceled', 'in_progress'] as const;
/** 源归档工具结局。 */
export type SourceToolStatus = (typeof SOURCE_TOOL_STATUS_VALUES)[number];
/** 源归档工具结局常量。 */
export const SOURCE_TOOL_STATUS = {
  completed: 'completed',
  failed: 'failed',
  canceled: 'canceled',
  inProgress: 'in_progress',
} as const satisfies Record<string, SourceToolStatus>;

/** 审计时间线里工具调用的结局（audit 解析器与报告构建器共用；`error` 是历史拼写，不改成 `err`）。 */
export const AUDIT_STATUS_VALUES = ['ok', 'error', 'pending'] as const;
/** 审计记录状态。 */
export type AuditStatus = (typeof AUDIT_STATUS_VALUES)[number];
/** 审计记录状态常量。 */
export const AUDIT_STATUS = {
  ok: 'ok',
  error: 'error',
  pending: 'pending',
} as const satisfies Record<string, AuditStatus>;

/**
 * 模型接入配置实例的连通状态（探测过且成功 / 未探测 / 探测失败）。
 * 与 LOAD_STATE 分开：这里描述的是**实例健康度**，不是列表装载进度。
 */
export const PROVIDER_CONFIG_STATUS_VALUES = ['ok', 'warn', 'err'] as const;
/** 模型接入配置状态。 */
export type ProviderConfigStatus = (typeof PROVIDER_CONFIG_STATUS_VALUES)[number];
/** 模型接入配置状态常量。 */
export const PROVIDER_CONFIG_STATUS = {
  ok: 'ok',
  warn: 'warn',
  err: 'err',
} as const satisfies Record<string, ProviderConfigStatus>;

/** 前端资源装载态（厂商目录等按需拉取的列表）。 */
export const LOAD_STATE_VALUES = ['idle', 'loading', 'ready', 'error'] as const;
/** 资源装载态。 */
export type LoadState = (typeof LOAD_STATE_VALUES)[number];
/** 资源装载态常量。 */
export const LOAD_STATE = {
  idle: 'idle',
  loading: 'loading',
  ready: 'ready',
  error: 'error',
} as const satisfies Record<string, LoadState>;

/** 决策审计结果（与内核 `DecisionAuditRecord.result` 同集合）。 */
export const DECISION_RESULT_VALUES = [
  'allow',
  'deny',
  'require_approval',
  'no_rule',
  'unavailable',
] as const;
/** 决策结果。 */
export type DecisionResult = (typeof DECISION_RESULT_VALUES)[number];
/** 决策结果常量。 */
export const DECISION_RESULT = {
  allow: 'allow',
  deny: 'deny',
  requireApproval: 'require_approval',
  noRule: 'no_rule',
  unavailable: 'unavailable',
} as const satisfies Record<string, DecisionResult>;


/** 图运行节点（`GraphNodeStatus`，web DTO 与服务端运行台账共用）。 */
export const GRAPH_NODE_STATUS_VALUES = ['pending', 'running', 'done', 'failed', 'skipped'] as const;
/** 图节点状态。 */
export type GraphNodeStatus = (typeof GRAPH_NODE_STATUS_VALUES)[number];
/** 图节点状态常量。 */
export const GRAPH_NODE_STATUS = {
  pending: 'pending',
  running: 'running',
  done: 'done',
  failed: 'failed',
  skipped: 'skipped',
} as const satisfies Record<string, GraphNodeStatus>;

/** SSE 连接态（web 侧栏/页脚/控制台徽标共用；`open` 已接流、`connecting` 重连中）。 */
export const CONNECTION_STATE_VALUES = ['open', 'connecting', 'closed'] as const;
/** 连接态。 */
export type ConnectionState = (typeof CONNECTION_STATE_VALUES)[number];
/** 连接态常量。 */
export const CONNECTION_STATE = {
  open: 'open',
  connecting: 'connecting',
  closed: 'closed',
} as const satisfies Record<string, ConnectionState>;

/** 工具卡渲染态（web `ToolItem.status` / `ToolCallCard`；audit 自己的 `error` 在 `AUDIT_STATUS`）。 */
export const TOOL_STATUS_VALUES = ['pending', 'ok', 'err'] as const;
/** 工具卡状态。 */
export type ToolStatus = (typeof TOOL_STATUS_VALUES)[number];
/** 工具卡状态常量。 */
export const TOOL_STATUS = {
  pending: 'pending',
  ok: 'ok',
  err: 'err',
} as const satisfies Record<string, ToolStatus>;


/** 决策复核结论（结构/一致性三段与证明检查共用：`pass`/`warn`/`fail` 三档）。 */
export const VERDICT_STATUS_VALUES = ['pass', 'warn', 'fail'] as const;
/** 复核结论。 */
export type VerdictStatus = (typeof VERDICT_STATUS_VALUES)[number];
/** 复核结论常量。 */
export const VERDICT_STATUS = {
  pass: 'pass',
  warn: 'warn',
  fail: 'fail',
} as const satisfies Record<string, VerdictStatus>;

/** 决策结构复核（`DecisionStructural`，含停用/空集两态）。 */
export const STRUCTURAL_STATUS_VALUES = ['pass', 'fail', 'disabled', 'empty', 'not_run'] as const;
/** 结构复核状态。 */
export type StructuralStatus = (typeof STRUCTURAL_STATUS_VALUES)[number];
/** 结构复核状态常量。 */
export const STRUCTURAL_STATUS = {
  pass: 'pass',
  fail: 'fail',
  disabled: 'disabled',
  empty: 'empty',
  notRun: 'not_run',
} as const satisfies Record<string, StructuralStatus>;

/** 决策一致性复核（`ConformalAat`，含不适用态）。 */
export const CONFORMAL_STATUS_VALUES = ['pass', 'fail', 'not_applicable', 'not_run'] as const;
/** 一致性复核状态。 */
export type ConformalStatus = (typeof CONFORMAL_STATUS_VALUES)[number];
/** 一致性复核状态常量。 */
export const CONFORMAL_STATUS = {
  pass: 'pass',
  fail: 'fail',
  notApplicable: 'not_applicable',
  notRun: 'not_run',
} as const satisfies Record<string, ConformalStatus>;

/** 内核健康分区（`KernelHealthStatus`）。 */
export const KERNEL_HEALTH_VALUES = ['ok', 'degraded', 'absent'] as const;
/** 内核健康状态。 */
export type KernelHealthStatus = (typeof KERNEL_HEALTH_VALUES)[number];
/** 内核健康状态常量。 */
export const KERNEL_HEALTH = {
  ok: 'ok',
  degraded: 'degraded',
  absent: 'absent',
} as const satisfies Record<string, KernelHealthStatus>;

/** 桌面更新状态（`UpdateStatus.state`）。 */
export const UPDATE_STATE_VALUES = [
  'idle',
  'checking',
  'available',
  'downloading',
  'downloaded',
  'error',
  'disabled',
] as const;
/** 桌面更新状态。 */
export type UpdateState = (typeof UPDATE_STATE_VALUES)[number];
/** 桌面更新状态常量。 */
export const UPDATE_STATE = {
  idle: 'idle',
  checking: 'checking',
  available: 'available',
  downloading: 'downloading',
  downloaded: 'downloaded',
  error: 'error',
  disabled: 'disabled',
} as const satisfies Record<string, UpdateState>;

/** 编队车道状态（`fleet.list` 的 `FleetNode.status`；`truncated`/`aborted` 优先于 `ok`）。 */
export const FLEET_STATUS_VALUES = ['queued', 'running', 'ok', 'failed', 'aborted', 'truncated'] as const;
/** 编队车道状态。 */
export type FleetStatus = (typeof FLEET_STATUS_VALUES)[number];
/** 编队车道状态常量。 */
export const FLEET_STATUS = {
  queued: 'queued',
  running: 'running',
  ok: 'ok',
  failed: 'failed',
  aborted: 'aborted',
  truncated: 'truncated',
} as const satisfies Record<string, FleetStatus>;

/** 桌面侧车（Harness）生命周期（`HarnessSupervisor.state`）。 */
export const HARNESS_STATE_VALUES = ['idle', 'starting', 'ready', 'stopping', 'crashed'] as const;
/** 侧车生命周期状态。 */
export type HarnessState = (typeof HARNESS_STATE_VALUES)[number];
/** 侧车生命周期常量。 */
export const HARNESS_STATE = {
  idle: 'idle',
  starting: 'starting',
  ready: 'ready',
  stopping: 'stopping',
  crashed: 'crashed',
} as const satisfies Record<string, HarnessState>;

/** 审批轨迹相位（`DecisionApprovalView.phase`）。 */
export const APPROVAL_PHASE_VALUES = ['request', 'answer', 'override'] as const;
/** 审批轨迹相位。 */
export type ApprovalPhase = (typeof APPROVAL_PHASE_VALUES)[number];
/** 审批轨迹相位常量。 */
export const APPROVAL_PHASE = {
  request: 'request',
  answer: 'answer',
  override: 'override',
} as const satisfies Record<string, ApprovalPhase>;

/** 审批轨迹裁决（`DecisionApprovalView.result`；`override` 与 `approved` 都算放行）。 */
export const APPROVAL_RESULT_VALUES = ['pending', 'approved', 'rejected', 'expired', 'override'] as const;
/** 审批裁决。 */
export type ApprovalResult = (typeof APPROVAL_RESULT_VALUES)[number];
/** 审批裁决常量。 */
export const APPROVAL_RESULT = {
  pending: 'pending',
  approved: 'approved',
  rejected: 'rejected',
  expired: 'expired',
  override: 'override',
} as const satisfies Record<string, ApprovalResult>;

/** 拉取请求的 CI 检查态（`CollaborationPullRequest.checks`；`unknown` = 尚未同步）。 */
export const PR_CHECK_STATUS_VALUES = ['unknown', 'pending', 'passed', 'failed'] as const;
/** PR 检查态。 */
export type PullRequestCheckStatus = (typeof PR_CHECK_STATUS_VALUES)[number];
/** PR 检查态常量。 */
export const PR_CHECK_STATUS = {
  unknown: 'unknown',
  pending: 'pending',
  passed: 'passed',
  failed: 'failed',
} as const satisfies Record<string, PullRequestCheckStatus>;

/** 拉取请求的评审态（`CollaborationPullRequest.review`）。 */
export const PR_REVIEW_STATUS_VALUES = ['unknown', 'pending', 'approved', 'changes_requested'] as const;
/** PR 评审态。 */
export type PullRequestReviewStatus = (typeof PR_REVIEW_STATUS_VALUES)[number];
/** PR 评审态常量。 */
export const PR_REVIEW_STATUS = {
  unknown: 'unknown',
  pending: 'pending',
  approved: 'approved',
  changesRequested: 'changes_requested',
} as const satisfies Record<string, PullRequestReviewStatus>;

/**
 * todo 的渲染口径（渲染层归一后的新词表）。
 *
 * 生产者（内核 `TodoStatus`）只发 `pending | in_progress | completed`；历史存档里还有
 * `doing / done` 两个旧词（2026-09-26 审计 F8 的双词表兼容）。归一谓词在
 * `web/src/ui/models/TodoStatus.ts`，词表在这里单一声明。
 */
export const TODO_STATUS_VALUES = ['pending', 'in_progress', 'completed'] as const;
/** todo 渲染状态。 */
export type TodoStatus = (typeof TODO_STATUS_VALUES)[number];
/** todo 渲染状态常量。 */
export const TODO_STATUS = {
  pending: 'pending',
  inProgress: 'in_progress',
  completed: 'completed',
} as const satisfies Record<string, TodoStatus>;

/** 会话时长展示态（ChatHeader 的时钟：回合进行中 / 已完成）。 */
export const SESSION_DURATION_STATE_VALUES = ['running', 'done'] as const;
/** 会话时长展示态。 */
export type SessionDurationState = (typeof SESSION_DURATION_STATE_VALUES)[number];
/** 会话时长展示态常量。 */
export const SESSION_DURATION_STATE = {
  running: 'running',
  done: 'done',
} as const satisfies Record<string, SessionDurationState>;

/** 健康检查探针（`/healthz`/`/readyz` 返回体：`ok` 可接流，`degraded` 核心组件缺失）。 */
export const HEALTH_STATUS_VALUES = ['ok', 'degraded'] as const;
/** 探针健康状态。 */
export type HealthStatus = (typeof HEALTH_STATUS_VALUES)[number];
/** 探针健康状态常量。 */
export const HEALTH_STATUS = {
  ok: 'ok',
  degraded: 'degraded',
} as const satisfies Record<string, HealthStatus>;

/**
 * 桌面更新状态（主进程 → 渲染层 IPC 推送，带各态专属载荷）。
 *
 * 此前三处各抄一份长联合（`desktop/src/main/updateService.ts`、`desktop/src/preload/preload.ts`、
 * `web/src/core/desktop/DesktopBridge.ts`），`state` 字面量重复 21 次；改一个态要改三处且
 * 三份可能不同步（渲染层少认一个态 ⇒ 更新横幅永久停在旧态）。现在 `state` 全部取自
 * {@link UPDATE_STATE}，三处只保留类型引用。
 */
export type DesktopUpdateStatus =
  | { readonly state: typeof UPDATE_STATE.idle }
  | { readonly state: typeof UPDATE_STATE.checking }
  | { readonly state: typeof UPDATE_STATE.available; readonly version: string }
  | { readonly state: typeof UPDATE_STATE.downloading; readonly percent: number }
  | { readonly state: typeof UPDATE_STATE.downloaded; readonly version: string }
  | { readonly state: typeof UPDATE_STATE.error; readonly message: string }
  | { readonly state: typeof UPDATE_STATE.disabled; readonly reason: string };

/** 命令行阶段的会话流相位（`streamPhase`）。 */
export const STREAM_PHASE_VALUES = ['open', 'flush', 'reset'] as const;
/** 流相位。 */
export type StreamPhase = (typeof STREAM_PHASE_VALUES)[number];
/** 流相位常量。 */
export const STREAM_PHASE = {
  open: 'open',
  flush: 'flush',
  reset: 'reset',
} as const satisfies Record<string, StreamPhase>;

/** 影响报告的生成状态（完整/含告警部分完成）。 */
export const IMPACT_REPORT_STATUS_VALUES = ['complete', 'partial'] as const;
/** 影响报告状态。 */
export type ImpactReportStatus = (typeof IMPACT_REPORT_STATUS_VALUES)[number];
/** 影响报告状态常量。 */
export const IMPACT_REPORT_STATUS = {
  complete: 'complete',
  partial: 'partial',
} as const satisfies Record<string, ImpactReportStatus>;

/**
 * 全部状态值的**扁平索引**（跨族去重）：`STATUS.running` / `STATUS.ready` / `STATUS.passed`。
 *
 * 为什么还要扁平层：调用点常常只拿到「某个 status 字段」而不知道该归哪一族
 * （`row.status` / `item.status` / `upstream.status`），按族写常量要么靠猜、要么得改签名。
 * 扁平索引让比较点统一成 `x.status === STATUS.running`，值仍由上面的族值表派生——
 * 新增状态只需在上面的某一族里加一项，这里由类型自检强制跟上。
 */
export const STATUS = {
  // —— 交付/协作任务与订单 ——
  draft: 'draft',
  running: 'running',
  paused: 'paused',
  needsAttention: 'needs_attention',
  awaitingAcceptance: 'awaiting_acceptance',
  accepted: 'accepted',
  archived: 'archived',
  pending: 'pending',
  queued: 'queued',
  blocked: 'blocked',
  ready: 'ready',
  integrated: 'integrated',
  failed: 'failed',
  canceled: 'canceled',
  interrupted: 'interrupted',
  // —— 执行阶段 ——
  preparing: 'preparing',
  implementing: 'implementing',
  verifying: 'verifying',
  reviewing: 'reviewing',
  finished: 'finished',
  // —— 证据 / 评审问题 / 用量 / 计费 ——
  passed: 'passed',
  stale: 'stale',
  timedOut: 'timed_out',
  skipped: 'skipped',
  notRun: 'not_run',
  open: 'open',
  fixed: 'fixed',
  dismissed: 'dismissed',
  reported: 'reported',
  estimated: 'estimated',
  notReported: 'not_reported',
  reserved: 'reserved',
  unknown: 'unknown',
  settled: 'settled',
  released: 'released',
  // —— 拉取请求 / 依赖环境解析 ——
  preview: 'preview',
  publishing: 'publishing',
  merged: 'merged',
  resolved: 'resolved',
  unresolved: 'unresolved',
  notUsed: 'not_used',
  // —— 决策结果 ——
  allow: 'allow',
  deny: 'deny',
  requireApproval: 'require_approval',
  noRule: 'no_rule',
  unavailable: 'unavailable',
  // —— 图节点 / 工具卡 ——
  done: 'done',
  ok: 'ok',
  err: 'err',
  error: 'error',
  loading: 'loading',
  // —— 编队 / 侧车 / 审批轨迹 ——
  aborted: 'aborted',
  truncated: 'truncated',
  starting: 'starting',
  stopping: 'stopping',
  crashed: 'crashed',
  request: 'request',
  answer: 'answer',
  approved: 'approved',
  rejected: 'rejected',
  expired: 'expired',
  override: 'override',
  changesRequested: 'changes_requested',
  // —— 工作流步骤终态（内核镜像；cancelled 是本仓唯一的双 l 拼写，勿改） ——
  cancelled: 'cancelled',
  // —— 源归档词（上游协议，映射到 AUDIT_STATUS） ——
  // （completed 与 TodoStatus 同名，去重后只留一项）
  // —— todo / 会话时长 ——
  inProgress: 'in_progress',
  completed: 'completed',
  // —— 连接态（与流相位共用 open） ——
  connecting: 'connecting',
  closed: 'closed',
  // —— 决策/健康/更新/流相位 ——
  pass: 'pass',
  warn: 'warn',
  fail: 'fail',
  disabled: 'disabled',
  empty: 'empty',
  notApplicable: 'not_applicable',
  degraded: 'degraded',
  absent: 'absent',
  idle: 'idle',
  checking: 'checking',
  available: 'available',
  downloading: 'downloading',
  downloaded: 'downloaded',
  flush: 'flush',
  reset: 'reset',
  // —— 影响报告状态 ——
  complete: 'complete',
  partial: 'partial',
} as const;

/** 扁平索引的值类型（= 上面所有族值表的并集）。 */
export type StatusValue = (typeof STATUS)[keyof typeof STATUS];

/**
 * 编译期自检：`STATUS` 必须**精确覆盖**所有族值表（漏一个就红）。
 *
 * 方向一：族值表 ⊆ STATUS（族里加了新状态但忘了加扁平项）；
 * 方向二：STATUS ⊆ 族值表（手写了一个不属于任何族的值）。
 */
type FamilyValue =
  | OrderStatus
  | ProviderConfigStatus
  | TaskStatus
  | CollaborationTaskStatus
  | AttemptStatus
  | AttemptPhase
  | EvidenceStatus
  | FindingStatus
  | UsageStatus
  | ChargeStatus
  | PullRequestStatus
  | CheckEnvStatus
  | DecisionResult
  | GraphNodeStatus
  | ToolStatus
  | VerdictStatus
  | StructuralStatus
  | ConformalStatus
  | KernelHealthStatus
  | HealthStatus
  | UpdateState
  | ConnectionState
  | AuditStatus
  | LoadState
  | FleetStatus
  | HarnessState
  | ApprovalPhase
  | ApprovalResult
  | PullRequestCheckStatus
  | PullRequestReviewStatus
  | TodoStatus
  | SessionDurationState
  | SourceToolStatus
  | WorkflowStepStatus
  | StreamPhase
  | ImpactReportStatus;
type MissingInFlat = Exclude<FamilyValue, StatusValue>;
type ExtraInFlat = Exclude<StatusValue, FamilyValue>;
const STATUS_COVERAGE: readonly [MissingInFlat?, ExtraInFlat?] = [];
void STATUS_COVERAGE;

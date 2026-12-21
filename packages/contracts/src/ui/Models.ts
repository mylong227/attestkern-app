// 领域模型：对齐当前工作台 RPC 形体（历史 vanilla 版已删除）
// 组件层与服务层共享这些类型，确保重构后的 UI 与后端协议逐字段一致。

import type {
  ApprovalPhase,
  ApprovalResult,
  ConformalStatus,
  DecisionResult,
  ProviderConfigStatus,
  StructuralStatus,
  VerdictStatus,
} from '../Statuses.ts';
import type {
  AgentKind,
  ApprovalDecision,
  CompactionFailureCode,
  ContextUsageSource,
  DecisionBasis,
  DecisionDisposition,
  DecisionEffectClass,
  DecisionFailureCode,
  DiffLineKind,
  FleetIsolation,
  FleetPatchFailureCode,
  FleetPatchReadFailureCode,
  FleetVerificationState,
  FsNodeKind,
  HandoffSource,
  InterjectAction,
  ProofCheckCode,
  ProofFailureCode,
  ProofState,
  ProofVerifyFailureCode,
  ProviderProbeSource,
  RetrievalMode,
  RewriterMode,
  RiskLevel,
  SearchHitKind,
  SignatureAlgorithm,
  SkillEditMode,
  SkillSource,
  ToggleState,
} from '../Vocabulary.ts';

/**
 * 事件类型（2026-11-21 W1 round-trip 对齐内核 `SessionEvent` 全集：补 'rollback' 与
 * 'calibration_units'——此前镜像缺这两类，属协议漂移，内核事件流里真实存在）。
 */
type EventType =
  | 'user'
  | 'assistant'
  | 'reasoning'
  | 'tool_call'
  | 'tool_result'
  | 'system'
  | 'plan'
  | 'question'
  | 'todo'
  | 'turn_diff'
  | 'model'
  | 'session_meta'
  /** 审计记录（心跳/审批/决策；聊天流默认收进折叠块，审计面板仍逐条可查）。 */
  | 'audit'
  /** 检查点回滚墓碑（2026-11-03 内核加）：回滚允许截断事件流，但「发生过回滚」以本事件追加。 */
  | 'rollback'
  /** 校准单元 sidecar（M47）：payload 为 full/delta 证据摘要，链只留摘要不放大数组。 */
  | 'calibration_units'
  /** 回合挂起（R1）：等待审批 / 提问 / 提权，payload 列挂起项。 */
  | 'turn_interrupted'
  /** 回合恢复（R1）：宿主注入裁决后续跑。 */
  | 'turn_resumed'
  /** 效果回执（alpha.63）：工具/策略产生的副作用摘要。 */
  | 'effect';

export interface ThreadEvent {
  id: string;
  type: EventType;
  /**
   * 毫秒时间戳或 ISO 串（内核 SessionEvent 发 ISO 串；历史存档/本地构造用毫秒数字——
   * 读侧统一经 `ui/models/EventFields.timestamp` 归一，两种形态都收）。
   */
  timestamp?: number | string;
  /** UI 域收窄：内核线格式 payload 是 unknown，UI 侧按 Record 消费、EventFields 逐字段 fail-soft 守卫。 */
  payload?: Record<string, unknown>;
}

export interface TurnRunResult {
  threadId: string;
  /** 回合最终总结文本（后端最后一步非 text 时可能无对应 assistant 事件，UI 兜底渲染用）。 */
  finalText?: string;
  /** 本回合实际执行的步数。 */
  steps?: number;
  [key: string]: unknown;
}

/**
 * 插话分流结果（`turns.interject`，2026-10-31「插话模式」）。
 *
 * - `action === 'steered'`：相关内容已并入当前回合（下一步边界生效），客户端只提示即可；
 * - `action === 'interrupted'`：判定为无关/打断，服务端已取消当前回合，客户端应把本条内容
 *   作为**新回合**发送（走 turns.run，附件一起带过去）；
 * - `ok === false` + `error === 'session_not_running'`：回合刚好结束，无需打断，直接发送即可。
 */
export interface InterjectResult {
  ok: boolean;
  threadId?: string;
  /** 服务端采取的动作（`ok:false` 时缺省；值表见 `Vocabulary.ts` 的 `INTERJECT_ACTION`）。 */
  action?: InterjectAction;
  /** steering 是否真的入队（`action==='steered'` 时有意义）。 */
  queued?: boolean;
  /** 判定依据（可在 UI 上如实说明「为什么被打断」）。 */
  reason?: string;
  /** 词面重合度（0–1，观测用）。 */
  score?: number;
  error?: string;
}

export interface ThreadGetResult {
  items: ThreadEvent[];
  /** 更早是否还有事件（分页响应）。 */
  hasMore?: boolean;
  /** 本页最早事件 id（下一页 `before`）。 */
  oldestId?: string;
  /** 分页参数错误（如 unknown_before）。 */
  error?: string;
}

/** 记忆事实卡（内核 TemporalFactCard 的 web 镜像；validTo/expiresAt 缺省 = 无此界）。 */
export interface TemporalFactCard {
  factId: string;
  subject: string;
  predicate: string;
  object: string;
  text?: string;
  validFrom: number;
  validTo?: number;
  trust?: string;
  expiresAt?: number;
}

/** 技能列表行（skills.list）：source/editable/overridden 为 Skill Lab 的增量字段。 */
export interface SkillListRow {
  name: string;
  description: string;
  tags: string[];
  /** 来源：config=内联可编辑 / bundled=随包只读 / workspace=工作区只读。 */
  source: SkillSource;
  /** 是否可在 Skill Lab 编辑/删除。 */
  editable: boolean;
  /** 同名技能同时在 config 与运行 registry（覆盖编辑态）。 */
  overridden?: boolean;
}

/** 单条完整技能（skills.get：含 instructions，编辑/diff 需要）。 */
export interface SkillGetView {
  name: string;
  description: string;
  instructions: string;
  tags: string[];
  source: SkillListRow['source'];
  editable: boolean;
}

/** 差异行（web SkillDiff 模型的渲染单元）。 */
export interface SkillDiffLine {
  kind: DiffLineKind;
  text: string;
}

/** 编辑报告（skills.diff/apply 响应；CrisprEditReport 本地同构 + dry-run 扩展）。 */
export interface SkillEditReport {
  applied: boolean;
  dryRun?: boolean;
  skillName: string;
  mode?: SkillEditMode;
  reason?: string;
  issues?: string[];
  count?: number;
}

/** `memory.facts` 响应：supported=false = 该运行时没有事实图（UI 如实隐藏时间图）。 */
export interface MemoryFactsResult {
  supported: boolean;
  cards: TemporalFactCard[];
  total: number;
  active: number;
}

/** 模型路由条目（内核 #B4）：条目适配器缺省 mock；真实适配器凭据取自各自环境变量。 */
interface ModelRouterEntryConfig {
  model: string;
  adapter?: string;
  /**
   * 厂商预设 id（内核 alpha.48）：给出时端点随厂商预设走，凭据由服务端从 `providerKeys`
   * 物化——UI 用「厂商 Key」配置的用户不必再设适配器环境变量。
   */
  provider?: string;
  pricing?: { inputPer1M: number; outputPer1M: number; cachedInputPer1M?: number };
  maxContextTokens?: number;
}

/** 模型路由段（内核 #B4）：缺省未配置 = 单模型直连；by-role 按 roles 映射选条目。 */
export interface ModelRouterConfig {
  strategy: string;
  entries: ModelRouterEntryConfig[];
  taskField?: string;
  roles?: Record<string, string>;
}

/** 服务端单价（内核 RoutePrice，USD / 1M token）。 */
interface ServerRoutePrice {
  inputPer1M: number;
  outputPer1M: number;
  cachedInputPer1M?: number;
  cacheWriteInputPer1M?: number;
}

/** `model.pricing` 下发（内核 DEFAULT_ROUTE_PRICING 单一真源 + 故意不定价登记）。 */
export interface ModelPricingTable {
  pricing: Record<string, ServerRoutePrice>;
  unpricedFamilies?: Record<string, string>;
  fallback?: ServerRoutePrice;
}

/** 适配器凭据面（`model.adapters` 下发）：credentialReady=false = requiresApiKey 且 env 缺钥。 */
export interface AdapterCredentialInfo {
  id: string;
  requiresApiKey: boolean;
  credentialReady: boolean;
  apiKeyEnv?: string;
}

export interface Config {
  modelAdapter?: string;
  model?: string;
  /** 推理强度（#B6）：none/minimal/low/medium/high/xhigh/max（内核枚举 7 档）。 */
  reasoning?: string;
  /** 模型路由段（内核 #B4，2026-11-19 设置页接入；缺省未配置 = 不路由）。 */
  modelRouter?: ModelRouterConfig;
  approval?: string;
  sandbox?: string;
  /** 越权动作（提权命令等）的降级沙箱档：passthrough/policy/restricted。 */
  elevatedSandbox?: string;
  escalation?: string;
  autoApprove?: boolean;
  /** 界面语言（zh/en）：设置「常规」页切换，随用户级 attestkern.json 持久化。 */
  locale?: string;
  /** 聊天模式（queue=任务中发送排队 / steer=插话；2026-10-31）。 */
  chatMode?: string;
  /** 会话存储适配器：memory/jsonl/sqlite。 */
  storageAdapter?: string;
  /** 会话存储目录（留空 = 内核默认）。 */
  storageDir?: string;
  /** 单回合最大步数（0 = 内核语义，见 ZERO_ALLOWED_FIELDS）。 */
  maxSteps?: number;
  /** 成本预算（USD，硬上限；超限行为见 costBudgetOnExceed）。 */
  costBudgetUsd?: number;
  /** 软阈值比例（相对硬预算，0<r≤1），越过后提前提醒。 */
  costBudgetSoftRatio?: number;
  /** 超预算行为：fail=中止回合 / warn=仅提示。 */
  costBudgetOnExceed?: string;
  /** 模型熔断开关（连续失败达到阈值后暂停调用一段时间）。 */
  modelCircuitBreaker?: boolean;
  /** 熔断阈值（连续失败次数）。 */
  modelCircuitBreakerThreshold?: number;
  /** 熔断打开时长（ms）。 */
  modelCircuitBreakerOpenMs?: number;
  /** 长期记忆落盘加密。 */
  longTermMemoryEncryption?: boolean;
  /** 长期记忆治理（保留/清理策略）。 */
  longTermMemoryGovernance?: boolean;
  /** 加密密钥文件路径（缺省用派生默认密钥）。 */
  longTermMemoryKeyFile?: string;
  /** 检索供给段（内核 alpha.19 M60；缺省 off）。 */
  retrievalContext?: RetrievalContextConfig;
  /** 语义召回段（内核 alpha.19 M61；缺省 off）。 */
  semanticRecall?: SemanticRecallConfig;
  /** 上下文工程策略段（内核 alpha.19 M63/M65；缺省全关）。 */
  contextPolicy?: ContextPolicyConfig;
  workspace?: string;
  [key: string]: unknown;
}

/**
 * 检索供给配置（内核 `FileConfig.retrievalContext`，与内核契约逐字段对齐）。
 *
 * 形态与 `ContextPolicyConfig` 一样是**结构化段**：设置页按字段拆行编辑，但每次提交
 * 整段（服务端按段替换，见 `SECTION_REPLACE_KEYS`）。
 */
interface RetrievalContextConfig {
  /** off = 关闭（缺省）；bm25 = 每步按预算注入会话历史检索片段。 */
  mode?: RetrievalMode;
  /** 单步最多注入条数（正整数；内核出厂 4）。 */
  maxSnippets?: number;
  /** 单步注入 token 上限（正整数；内核出厂 600）。 */
  maxTokens?: number;
  /** 查询改写器：model = 每步经模型改写为自足查询（缺省 off）。 */
  rewriter?: RewriterMode;
  /** 检索精排器：model = 候选经模型语义精排（缺省 off）。 */
  rerank?: RewriterMode;
}

/** 语义召回配置（内核 `FileConfig.semanticRecall`）。 */
interface SemanticRecallConfig {
  /** off = 纯 BM25（缺省）；on = 装配本地嵌入并走混合检索。 */
  mode?: ToggleState;
}

/** 上下文工程策略（内核 `FileConfig.contextPolicy`，M63 降档阶梯 + M65 缓存守卫）。 */
interface ContextPolicyConfig {
  /** 软预算越档时各轴逐级收紧（缺省两级全 false = 当前行为）。 */
  degradeLadder?: {
    /** 第 2 级：旧轮激进裁剪随降档启用。 */
    shapersAggressive?: boolean;
    /** 第 3 级：强制压缩随降档启用。 */
    compactionForce?: boolean;
  };
  /** prompt cache 命中率门限（跌破只告警不阻断；缺省无门限 = off）。 */
  cacheGuard?: {
    /** 累计命中率下限（0 < r ≤ 1；留空 = 关闭）。 */
    hitRateFloor?: number;
  };
}

/** 厂商预设（服务端 model.catalog 下发，与后端单一来源同步）。 */
export interface ProviderPreset {
  id: string;
  label: string;
  adapter: string;
  baseUrl: string;
  defaultModel: string;
  needsKey: boolean;
  models: string[];
  /**
   * 该厂商合法的 reasoning_effort 档位（#B6 扩展，2026-09-08）：
   * - undefined 或 []：UI 退回内置兜底列表（向后兼容）
   * - 非空：Composer「推理强度」下拉按此清单渲染
   * 后端单一来源：src/host/kernel/config.ts（内核 config/providerPresets 经对接面）（数据在随包发布的 defaults/providers.json，
   * 可由 attestkern.json 的 providerPresets 段按 id 整条覆盖）。
   */
  reasoningEffort?: string[];
  /**
   * 每模型推理档位（adaptive-reasoning，2026-11-14）：模型 id → 该模型实际接受的档位。
   * 与厂商级语义不同：模型级 `[]` = 确证不接收 reasoning_effort（UI 隐藏进度条），
   * 不回落兜底。缺字段（旧服务端）时 UI 回落厂商级 `reasoningEffort`。
   */
  effortsByModel?: Record<string, string[]>;
}

/**
 * 标准接入模板（只读）：决定协议适配器与默认端点，不含凭据。
 *
 * 模板是「配方」而非厂商模块——同一模板可生成多条 {@link ProviderConfig} 实例
 * （改名、改端点、改 Key 互不影响）。服务端目录由 `defaults/providers.json` 提供，
 * 模板只描述「用哪种协议连、默认连到哪里」，具体厂商身份由实例自己携带。
 */
export interface ProviderTemplate {
  /** 模板标识（稳定 id，如 `openai-compatible` / `anthropic` / `local` / `custom`）。 */
  readonly id: string;
  /** 展示名（如「OpenAI 兼容」）。 */
  readonly label: string;
  /** 协议适配器（对 `MODEL_ADAPTER_VALUES`）。 */
  readonly adapter: string;
  /** 默认端点（选中模板时自动带出；可空表示由用户填写）。 */
  readonly defaultBaseUrl: string;
  /** 是否需要 API Key。 */
  readonly needsKey: boolean;
  /** 一句话说明（协议 / 典型厂商）。 */
  readonly hint: string;
}

/**
 * 接入配置实例：由标准模板生成的一条可编辑配置。
 *
 * 实例落在内核 `providerPresets` 覆盖段（按 id 整条追加/替换），Key 落 `providerKeys`，
 * 二者均由服务端打码与校验。模型清单由连通检测后从厂商实测拉取，不由用户手填。
 */
export interface ProviderConfig {
  /** 实例 id（稳定，作为 providerKeys 的键）。 */
  readonly id: string;
  /** 实例名（用户可改；留空回落模板名）。 */
  readonly label: string;
  /** 来源模板 id。 */
  readonly templateId: string;
  /** 协议适配器。 */
  readonly adapter: string;
  /** 服务端点。 */
  readonly baseUrl: string;
  /** 是否需要 Key。 */
  readonly needsKey: boolean;
  /** 已保存（打码）的 Key；未配置为 undefined。 */
  readonly maskedKey?: string | undefined;
  /** 连通状态：ok=实测通过 / warn=待检测 / err=检测失败。 */
  readonly status: ProviderConfigStatus;
  /** 实测可用模型（仅连通成功时非空）。 */
  readonly models: string[];
}

/** 单厂商探测结果（凭据已打码，仅状态）。 */
export interface ProviderProbeResult {
  id: string;
  label: string;
  configured: boolean;
  ok: boolean;
  models: string[];
  source: ProviderProbeSource;
  error?: string;
}

/** 通用文件附件（多模态输入，#B5）：图片/视频/任意文件随用户消息送入。 */
export interface FileAttachment {
  /** 原始文件名。 */
  name: string;
  /** MIME 类型，如 'image/png' / 'video/mp4' / 'application/pdf'。 */
  mediaType: string;
  /** base64 编码（不含 data: 前缀），需配合 mediaType。 */
  data?: string;
  /** http(s) / data URI（与 data 二选一）。 */
  url?: string;
}

export interface PluginManifest {
  name: string;
  version: string;
  description?: string;
  author?: string;
  permissions?: string[];
  source?: string;
  loaded?: boolean;
}

export interface PluginSearchEntry {
  manifest: PluginManifest;
  source: string;
}

export interface PluginReloadResult {
  ok?: boolean;
  loaded?: string[];
}

export interface MemoryFact {
  id: string;
  text: string;
  topic?: string;
  importance?: number;
  source?: string;
  createdAt?: string;
}

export interface MemoryListResult {
  count: number;
  facts: MemoryFact[];
}

export interface MemorySearchResult {
  count: number;
  results: MemoryFact[];
}

export interface Profile {
  id: string;
  name: string;
  /** 服务端摘要把缺省描述发成显式 undefined（exactOptionalPropertyTypes 下必须显式收）。 */
  description?: string | undefined;
  /** 插件名清单（`profile.list` 不返回：列表只给摘要，应用前才取完整 profile）。 */
  plugins?: string[];
  /** 插件数量（`profile.list` 的摘要字段，与服务端 `PluginProfileSummary.pluginCount` 同形）。 */
  pluginCount?: number;
}

export interface ActivePlugins {
  plugins?: string[];
}

export interface ProfileApplyResult {
  name?: string;
  id?: string;
  loaded?: string[];
  unloaded?: string[];
}

export interface BundlePackResult {
  path: string;
}

export interface BundleUnpackResult {
  installed?: string[];
  patchFile?: string;
}

interface GraphStep {
  id: string;
  prompt: string;
  dependsOn?: string[];
}

export interface GraphDef {
  name: string;
  steps: GraphStep[];
  maxConcurrency?: number;
}

export interface GraphSummary {
  id: string;
  name: string;
  stepCount: number;
}

export interface GraphGetResult extends GraphDef {
  id: string;
}

export interface GraphRunResult {
  runId: string;
}

type GraphNodeStatus = import('../Statuses.ts').GraphNodeStatus;

interface GraphNode {
  id: string;
  status: GraphNodeStatus;
  error?: string;
  steps?: unknown;
  durationMs?: number;
}

export interface GraphProgress {
  runId: string;
  id: string;
  status: GraphNodeStatus;
  error?: string;
  steps?: unknown;
  durationMs?: number;
}

export interface GraphDone {
  runId: string;
  ok: boolean;
  blackboard?: Record<string, unknown>;
  error?: string;
}

export interface GraphStatusResult {
  runId: string;
  defName: string;
  done: boolean;
  ok?: boolean;
  nodes: GraphNode[];
  blackboard?: Record<string, unknown>;
  error?: string;
}

export interface GraphRunState {
  runId: string;
  defName: string;
  done: boolean;
  ok?: boolean;
  nodes: GraphNode[];
  blackboard?: Record<string, unknown>;
  error?: string;
}

export interface FsNode {
  name: string;
  path: string;
  type: FsNodeKind;
  children?: FsNode[];
}

export interface FsReadResult {
  path: string;
  content?: string;
  isBinary?: boolean;
  truncated?: boolean;
  size?: number;
}

export interface Metrics {
  sessions?: number;
  eventsByType?: Record<string, number>;
}

export interface ApprovalRequest {
  requestId: string;
  /** 审批所属会话 id（2026-11-01 起服务端随通知/恢复 RPC 下发；桌面通知深链用）。 */
  threadId?: string | null;
  toolName?: string;
  target?: string;
  args?: unknown;
}

/** 提问的一个选项（后端 `AskOption` 的线上形态）。 */
interface AskQuestionOption {
  label: string;
  description?: string;
}

/** 一道待作答的问题（后端 `AskQuestion` 的线上形态）。 */
export interface AskQuestionItem {
  id: string;
  question: string;
  header?: string;
  options?: AskQuestionOption[];
  /** true 时渲染复选框（可多选）；缺省/ false 为单选。 */
  multiSelect?: boolean;
}

/**
 * 服务端提问上行（SSE 通知 `question.request`）的载荷。
 *
 * 这是 Web 端**唯一**的「有提问待作答」事实源：提问卡的作答入口由它驱动，
 * 而不是靠解析对话流里的 `question` 事件（后者可能因事件端口装配而缺席）。
 */
export interface QuestionRequest {
  requestId: string;
  /** 提问所属会话 id（缺省/ null 表示服务端未声明归属）。 */
  sessionId?: string | null;
  /** 同 {@link sessionId}（2026-11-01 起通知/恢复 RPC 双字段并存，通知契约统一读 threadId）。 */
  threadId?: string | null;
  questions: AskQuestionItem[];
  /** 等待上限（毫秒；0 表示不限时）；UI 据此显示倒计时，到点服务端会按「未作答」继续。 */
  timeoutMs?: number;
}

/** 提交给服务端的一道答案（后端 `AskAnswer` 的线上形态）。 */
export interface QuestionAnswerSubmission {
  id: string;
  selected: string[];
  custom?: string;
}

export interface SseEnvelope {
  jsonrpc?: string;
  method: string;
  params: unknown;
}

// ---------------- 工作台界面能力（上下文容量 / 配额 / 模式 / 权限 / 检索） ----------------
// 与后端 src/apps/server/modules/surface.ts 的 RPC 返回体逐字段对齐。

/** 上下文占用分类键（后端 CONTEXT_CATEGORIES 的键，UI 不自造）。 */
type ContextCategoryKey =
  | 'messages'
  | 'mcpTools'
  | 'systemTools'
  | 'systemPrompt'
  | 'skills'
  | 'other';

/** 上下文占用单行。 */
export interface ContextUsageRow {
  key: ContextCategoryKey;
  label: string;
  tokens: number;
  /** 占「已用上下文」的百分比（各行之和 ≈ 100）。 */
  percent: number;
}

/** 缓存未命中的分因（与后端 `CacheMissCause` 同枚举）。 */
export type CacheMissCause =
  | 'hit'
  | 'not-reported'
  | 'cold-start'
  | 'prefix-rewrite'
  | 'ttl-expired'
  | 'unknown';

/** 最近一次上报缓存的调用的分因（token 数与信号取自同一条事件）。 */
export interface ContextCacheLastCall {
  cause: CacheMissCause;
  /** 一句话理由（含具体数字，可直接进悬停文案）。 */
  reason: string;
  /** 原始证据（JSON 安全）。 */
  evidence: Record<string, unknown>;
  promptTokens: number;
  cachedPromptTokens: number;
}

/** 提示缓存命中统计。 */
export interface ContextCacheStat {
  promptTokens: number;
  cachedPromptTokens: number;
  calls: number;
  /** 无任何调用上报缓存字段时为 undefined（UI 显示「—」）。 */
  hitRate?: number;
  /**
   * 最近一次上报调用的分因。
   * **可缺省**：旧服务端不发这个字段，前端必须按"没有分因"渲染（不得显示 `undefined` 文案）。
   */
  lastCall?: ContextCacheLastCall;
}

/** `context.usage` 返回体。 */
export interface ContextUsageReport {
  threadId: string;
  windowTokens: number;
  usedTokens: number;
  /** 已用占窗口百分比。 */
  percent: number;
  /** 六类明细（后端口径是只读数组；只许加宽，故前端也用 readonly）。 */
  rows: readonly ContextUsageRow[];
  mcpToolCount: number;
  systemToolCount: number;
  /** `measured`=取最近一次真实请求的实测快照；`estimated`=按事件日志重投影；`empty`=无数据。 */
  source: ContextUsageSource;
  cache: ContextCacheStat;
  collectedAt: string;
}

/** 配额档位。 */
interface QuotaPlanView {
  id: string;
  label: string;
  multiplier: number;
  upgraded: boolean;
  /**
   * 是否为缺省档（旧字段，服务端自 2026-10-17 起不再下发）。
   *
   * 为什么留成可选而不是删掉：档位改为**按模型自动识别**后，`QuotaPlanView` 的形状变了
   * （多了 `planReason` / `planModel`、少了 `fallback`），而服务端与前端是分开发布的。
   * 留成可选让"新前端 + 旧服务端"不至于崩（旧服务端仍会下发 fallback）。
   */
  fallback?: boolean;
}

/** 单模型配额行。 */
interface QuotaModelRow {
  name: string;
  used: number;
  limit: number;
  remainingPercent: number;
}

/** `quota.get` / `quota.set` 返回体。 */
export interface QuotaStatus {
  plan: QuotaPlanView;
  /**
   * 档位识别依据（服务端 `QuotaPlans.reasonFor`），如「名字里带 pro ⇒ 厂商自己标注的顶配档」。
   * 面板把它显示在档位旁边——档位不再由用户选择，就必须能解释"为什么是这个档"。
   */
  planReason?: string;
  /** 用于识别档位的代表模型名（未接入厂商时为空串）。 */
  planModel?: string;
  dailyTokens: number;
  effectiveTokens: number;
  usedTokens: number;
  remainingPercent: number;
  models: QuotaModelRow[];
  dayKey: string;
  resetAt: string;
  source: 'local-budget';
}

/** 审批档位（后端 `approval.tiers` 单一来源）。 */
export interface ApprovalTier {
  value: string;
  label: string;
  description: string;
  risk: RiskLevel;
  fullAccess: boolean;
}

/** 智能体目录条目。 */
export interface AgentCatalogEntry {
  id: string;
  name: string;
  kind: AgentKind;
  description: string;
  directive?: string;
}

/** 检索命中（文件 / 聊天标题 / 对话内容 / 工作区内容）。 */
export interface SearchHit {
  kind: SearchHitKind;
  id: string;
  label: string;
  hint: string;
  /** chat-text、content：命中行数（其余类型无此字段）。 */
  matchCount?: number;
}

/** 会话模式（目标 / 计划 / 绘图）。 */
export interface SessionModes {
  goal: string;
  planMode: boolean;
  sketchMode: boolean;
}

/**
 * `doctor.report` 的面板契约（**服务端报告的子集**，2026-10-11 Web 交付）。
 *
 * 为什么不直接复用服务端类型：Web 只经 RPC 消费 JSON，且 `web/tsconfig.json` 不跨到 `src/`；
 * 故这里只声明**面板真正会渲染的字段**。字段名与服务端
 * `src/host/extensions/contracts/ports/observability/doctorReport.ts` 逐字一致（判据 `web/test/diagnosticsTab.test.ts`
 * 会核对本类型与面板用到的字段名）。
 */
export interface DoctorReportLike {
  /** Node 版本。 */
  nodeVersion: string;
  /** 配置文件检查。 */
  config: { exists: boolean; valid: boolean; error?: string };
  /** 安全边界（实际隔离到什么程度）。 */
  security: {
    isolationLevel: 'L2' | 'L3';
    isolationBasis: string;
    sandboxProfile: string;
    kernelEnforced: boolean;
    shellEgressGuarded: boolean;
  };
  /** 插件目录是否可读。 */
  pluginsDirReadable: boolean;
  /** 权限清单是否可读。 */
  permissionsManifestReadable: boolean;
  /** 不合格项清单（面板必须逐条显示，不得折叠成一句"有问题"）。 */
  issues: string[];
}

/**
 * `audit.query` 的面板契约（服务端 `AuditEvent` 的子集，2026-10-11 Web 交付）。
 *
 * 返回体是**判别联合**：`{ok:true, events}` 或 `{ok:false, reason}`（未接线）。
 * 面板必须区分二者——空数组只能读成"审计无记录"。
 */
interface AuditEventLike {
  ts?: string;
  type: string;
  sessionId?: string;
  actor?: string;
  seq?: number;
  hash?: string;
}

/** `audit.query` 的返回体。 */
export type AuditQueryResult =
  | { ok: true; events: AuditEventLike[] }
  | { ok: false; reason: string };

/** 内核健康桥状态（与服务端 `KernelHealthBridge` 同词表：absent ≠ degraded）。 */
type KernelHealthStatus = import('../Statuses.ts').KernelHealthStatus;

/** 内核健康桥单分区（服务端 `KernelHealthSection` 同形）。 */
export interface KernelHealthSectionLike {
  name: string;
  status: KernelHealthStatus;
  problems: { code: string; detail: string }[];
  detail?: Record<string, unknown>;
}

/** `kernel.health` 的返回体（服务端 `KernelHealthSnapshot` 同形）。 */
export interface KernelHealthSnapshotLike {
  generatedAt: string;
  uptimeMs: number;
  sections: KernelHealthSectionLike[];
  summary: string;
}

/** 一条只读 trace 条目（服务端 `TraceEntry` 同形）。 */
interface TraceEntryLike {
  seq: number;
  at: string;
  kind: string;
  summary: string;
}

/** `trace.read` 的返回体（`error` 非空表示会话不存在 / 存档不可读）。 */
export interface TraceReadResultLike {
  session: string;
  entries: TraceEntryLike[];
  count: number;
  error?: string;
}

/**
 * `vault.list` 的返回体（2026-10-11 Web 交付）。**只含名字，绝不含值**——
 * 凭据不回读给浏览器（服务端故意没有 `vault.get`）。
 */
export type VaultListResult =
  | { ok: true; names: readonly string[] }
  | { ok: false; reason: string };

/** `vault.set` / `vault.delete` 的返回体。 */
export type VaultWriteResult =
  | { ok: true; name: string; removed?: boolean }
  | { ok: false; reason: string };

// ── 控制室（2026-11-10，与服务端 services/{fleet,context,proof} 同形） ─────────────

/** 编队车道状态（服务端 FleetStatus 同形）。 */
export type FleetStatus = 'queued' | 'running' | 'ok' | 'failed' | 'aborted' | 'truncated';

/** 一条子代理车道（`fleet.list` 的节点）。 */
export interface FleetNodeLike {
  childSessionId?: string;
  /** 工具调用 id（运行中可用于取消）。 */
  callId?: string;
  parentSessionId: string;
  task: string;
  status: FleetStatus;
  startedAt: string;
  endedAt?: string;
  steps?: number;
  durationMs?: number;
  tokens?: number;
  changedFiles?: readonly string[];
  patchPath?: string;
  patchBytes?: number;
  patchTruncated?: boolean;
  writesUnrecoverable?: boolean;
  writesForbidden?: boolean;
  isolation: FleetIsolation;
  verificationState?: FleetVerificationState;
  error?: string;
  traceAvailable?: boolean;
}

/** 编队快照（`fleet.list` 返回体）。 */
export interface FleetSnapshotLike {
  parentSessionId: string;
  nodes: readonly FleetNodeLike[];
  runningCount: number;
  collectedAt: string;
  /** 事件流不可读等快照级错误；有值时 nodes 为空，UI 必须显示错误。 */
  error?: string;
}

/** 一条压缩记录（`context.studio` 的 compactions 元素）。 */
export interface CompactionMarkLike {
  at: string;
  turnIndex: number;
  compactedUpTo: number;
  headHash: string;
  summary: string;
  /** 是否有持久化审计证据（alpha.21 起压缩证据随游标落盘；旧游标为 false）。 */
  auditRecorded: boolean;
  /** 状态审计证据（有证据才有）。 */
  audit?: {
    ok: boolean;
    missing: readonly string[];
    checked: { editedFiles: number; commands: number; openTodos: number };
  };
  /** 触发信号证据（有证据才有）。 */
  signals?: {
    budgetRatio: number;
    turns: number;
    toolResultShare: number;
    repetitionRate: number;
    combinedWouldTrigger: boolean;
  };
}

/** 内核上下文策略视图（服务端 `KernelContextView` 同形，alpha.19 三段的生效快照）。 */
export interface KernelContextViewLike {
  retrievalContext: {
    mode: RetrievalMode;
    rewriter: RewriterMode;
    rerank: RewriterMode;
    maxSnippets?: number | undefined;
    maxTokens?: number | undefined;
  };
  semanticRecall: {
    requested: boolean;
    active: boolean;
    /** 请求了但嵌入不在位（BM25 降档）；UI 必须渲染成降级而不是关闭。 */
    degraded: boolean;
  };
  contextPolicy: {
    shapersAggressive: boolean;
    compactionForce: boolean;
    cacheGuardFloor?: number | undefined;
  };
}

/** 上下文工作室快照（`context.studio` 返回体；report 与 `context.usage` 同一类型）。 */
export interface ContextStudioSnapshotLike {
  threadId: string;
  report: ContextUsageReport;
  /** 内核上下文策略（检索供给 / 语义召回 / 降档阶梯 + 缓存守卫）。 */
  kernel: KernelContextViewLike;
  compactions: readonly CompactionMarkLike[];
  handoff: readonly HandoffNoteLike[];
  handoffAvailable: boolean;
  /** 事件流不可读等快照级错误；有值时 compactions 为空。 */
  error?: string;
  collectedAt: string;
}

/** `context.compact` 成功返回体。 */
interface ContextCompactionViewLike {
  ok: true;
  compactedUpTo: number;
  summary: string;
  eventCount: number;
}

/** `context.compact` 判别失败。 */
interface ContextCompactionFailureLike {
  ok: false;
  code: CompactionFailureCode;
  message: string;
}

/** `context.compact` 返回体。 */
export type ContextCompactionResultLike = ContextCompactionViewLike | ContextCompactionFailureLike;

/** 一条交接便签（服务端 HandoffNote 同形；v1 未接线时为空）。 */
export interface HandoffNoteLike {
  id: string;
  text: string;
  tags: readonly string[];
  createdAt: string;
  source: HandoffSource;
}

/** 单项复核结论（`proof.build` 的 checks 元素）。 */
export interface ProofCheckLike {
  code: ProofCheckCode;
  status: VerdictStatus;
  detail: string;
  kernelCode?: string;
}

/** 执行证书（服务端 ExecutionCertificate 同形子集）。 */
interface ExecutionCertificateLike {
  version: 1;
  sessionId: string;
  eventCount: number;
  eventRoot: string;
  toolSurfaceDigest?: string;
  issuedAt: string;
}

/** 一回合凭证视图（`proof.build` 返回体）。 */
export interface ProofBundleViewLike {
  sessionId: string;
  turnIndex: number;
  displayIndex: number;
  certificate?: ExecutionCertificateLike;
  /** 本机签名标识（kid/alg；不含签名字节）。 */
  signature?: { kid: string; alg: SignatureAlgorithm };
  checks: readonly ProofCheckLike[];
  state: ProofState;
  eventCount: number;
  auditRecords: number;
  collectedAt: string;
}

/** `fleet.patch` 成功返回体。 */
interface FleetPatchViewLike {
  ok: true;
  path: string;
  content: string;
  bytes: number;
  truncated: boolean;
}

/** `fleet.patch` 判别失败。 */
interface FleetPatchFailureLike {
  ok: false;
  code: FleetPatchReadFailureCode;
  message: string;
}

/** `fleet.cancel` 返回体。 */
export type FleetCancelResultLike =
  | { ok: true; callId: string }
  | { ok: false; code: 'call_not_found'; message: string };

/** `fleet.patch` 返回体。 */
export type FleetPatchResultLike = FleetPatchViewLike | FleetPatchFailureLike;

/** `fleet.applyPatch` 返回体。 */
export type FleetPatchApplyResultLike =
  | { ok: true; path: string }
  | { ok: false; code: FleetPatchFailureCode; message: string };

/** 一条导入证据包的会话摘要。 */
interface ProofVerifySessionLike {
  sessionId: string;
  eventCount: number;
  eventRoot: string;
}

/** `proof.verify` 成功返回体。 */
interface ProofVerifyViewLike {
  ok: true;
  verdict: {
    ok: boolean;
    problems: readonly { code: string; detail: string }[];
    signatureChecked: boolean;
    commitmentChecked: boolean;
  };
  summary: {
    exportedAt: string;
    sessions: readonly ProofVerifySessionLike[];
    eventCount: number;
  };
}

/** `proof.verify` 判别失败。 */
interface ProofVerifyFailureLike {
  ok: false;
  code: ProofVerifyFailureCode;
  message: string;
}

/** `proof.verify` 返回体。 */
export type ProofVerifyResultLike = ProofVerifyViewLike | ProofVerifyFailureLike;

/** 回合摘要（`proof.turns` 的元素）。 */
export interface ProofTurnSummaryLike {
  sessionId: string;
  turnIndex: number;
  /** 用户回合序号（1 起；系统回合为 0）。 */
  displayIndex: number;
  startedAt: string;
  endedAt: string;
  eventCount: number;
  toolCalls: number;
  changedFiles: number;
  systemTurn: boolean;
}

/** 导出结果（`proof.export` 返回体）。 */
export interface ProofExportResultLike {
  filename: string;
  content: string;
  size: number;
}

/** 凭证 RPC 的判别失败（服务端 ProofFailure 同形）。 */
export interface ProofFailureLike {
  ok: false;
  code: ProofFailureCode;
  message: string;
}

/** `proof.turns` / `proof.build` / `proof.export` 的返回体。 */
export type ProofResult<T> = T | ProofFailureLike;

// ── 决策账本（2026-11-11，与服务端 services/decision 同形） ───────────────────

/** 决策审计设置。 */
export interface DecisionSettingsLike {
  enabled: boolean;
  principal?: string | undefined;
}

/** 审计状态。 */
interface DecisionAuditViewLike {
  enabled: boolean;
  configuredPrincipal?: string | undefined;
  startedAt?: string | undefined;
  closed: boolean;
}

/** 覆盖范围。 */
interface DecisionCoverageLike {
  turnsTotal: number;
  turnsRecorded: number;
  firstRecordedTurn?: number | undefined;
  partial: boolean;
}

/** 摘要计数。 */
interface DecisionCountsLike {
  records: number;
  decisions: number;
  allow: number;
  escalate: number;
  deny: number;
  conformal: number;
}

/**
 * 最终去向（与服务端 `decisionTypes.ts` 的 `DecisionDisposition` 同表）。
 *
 * 保留 `…Like` 这个名字只为历史 import 兼容——值表在 `Vocabulary.ts`，服务端与前端共用一份，
 * 此前两边各写一遍 8 个值、还必须逐字相同。
 */
export type DecisionDispositionLike = DecisionDisposition;

/** 依据分类（值表见 `Vocabulary.ts` 的 `DECISION_BASIS`）。 */
export type DecisionBasisLike = DecisionBasis;

/** 效果类（值表见 `Vocabulary.ts` 的 `DECISION_EFFECT_CLASS`）。 */
export type DecisionEffectClassLike = DecisionEffectClass;

/** 决策结果（值表见 `Statuses.ts` 的 `DECISION_RESULT`）。 */
type DecisionAuditResultLike = DecisionResult;

/** 列表行。 */
export interface DecisionRowLike {
  recordId: string;
  turnIndex: number;
  displayIndex: number;
  at: string;
  toolName: string;
  result: DecisionAuditResultLike;
  disposition: DecisionDispositionLike;
  basis: DecisionBasisLike;
  effectClass?: DecisionEffectClassLike | undefined;
  riskScore?: number | undefined;
  threshold?: number | undefined;
  authorizationId?: string | undefined;
  principal?: string | undefined;
}

/** 回合摘要。 */
export interface DecisionTurnSummaryLike {
  turnIndex: number;
  displayIndex: number;
  startedAt: string;
  endedAt: string;
  decisions: number;
}

/** 单项复核。 */
export interface DecisionCheckLike {
  code: string;
  status: VerdictStatus;
  detail: string;
}

/** 结构复核。 */
interface DecisionStructuralViewLike {
  status: StructuralStatus;
  checks: readonly DecisionCheckLike[];
  auditCount: number;
  aatCount: number;
  problems: readonly { code: string; detail: string }[];
}

/** 共形复核。 */
interface DecisionConformalViewLike {
  status: ConformalStatus;
  checkedDecisions: number;
  snapshots: number;
  checks: readonly DecisionCheckLike[];
  problems: readonly { code: string; detail: string }[];
}

/** 诚实边界。 */
interface DecisionBoundaryViewLike {
  signed: false;
  trustLevel: 'L0';
  argsIncluded: false;
  draft: 'AAT-09-subset';
}

/** `decision.session` 返回体。 */
export interface DecisionSessionViewLike {
  sessionId: string;
  audit: DecisionAuditViewLike;
  coverage: DecisionCoverageLike;
  counts: DecisionCountsLike;
  turns: readonly DecisionTurnSummaryLike[];
  rows: readonly DecisionRowLike[];
  structural: DecisionStructuralViewLike;
  conformal: DecisionConformalViewLike;
  boundary: DecisionBoundaryViewLike;
  truncated: boolean;
  generatedAt: string;
}

/** 审批轨迹。 */
interface DecisionApprovalViewLike {
  at: string;
  phase: ApprovalPhase;
  result: ApprovalResult;
  by?: string | undefined;
  reason?: string | undefined;
}

/** 策略快照。 */
interface DecisionPolicyViewLike {
  snapshotHash: string;
  rules: readonly { ruleId: string; ruleVersion: string; digest: string }[];
}

/** 共形证据。 */
interface DecisionConformalEvidenceLike {
  alpha: number;
  threshold: number;
  riskScore: number;
  effectClass: DecisionEffectClassLike;
  calibrationDigest: string;
  classDigest: string;
  calibrationSnapshotId: string;
  unitCount: number;
  riskFeatures: {
    toolName: string;
    argKeys: number;
    intentKind: string;
    intentRisk: string;
    mutating: boolean;
  };
  riskModelDigest: string;
}

/** `decision.detail` 返回体。 */
export interface DecisionDetailViewLike {
  row: DecisionRowLike;
  decision: {
    decisionId: string;
    requestDigest: string;
    policySnapshotHash: string;
    result: DecisionAuditResultLike;
    defaultApplied: ApprovalDecision;
    failClosed: boolean;
    evaluatorId: string;
    authorizationId?: string | undefined;
    validUntil?: string | undefined;
    principal?: string | undefined;
  };
  policy?: DecisionPolicyViewLike | undefined;
  approvals: readonly DecisionApprovalViewLike[];
  authorization?: {
    id: string;
    validUntil?: string | undefined;
    reused: boolean;
  } | undefined;
  conformal?: DecisionConformalEvidenceLike | undefined;
  chain: {
    recordId: string;
    sequenceNumber: number;
    prevHash: string | null;
    hash: string;
  };
  toolCall?: {
    at: string;
    toolName: string;
    parametersHash: string;
  } | undefined;
  toolResult?: {
    at: string;
    ok: boolean;
    durationMs?: number | undefined;
    error?: string | undefined;
  } | undefined;
  neighbors: {
    previousRecordId?: string | undefined;
    nextRecordId?: string | undefined;
  };
}

/** `decision.export` 返回体。 */
export interface DecisionExportResultLike {
  filename: string;
  content: string;
  digest: string;
  sessionHash: string;
  size: number;
  recordCount: number;
}

/** `decision.configure` 返回体。 */
export interface DecisionConfigureResultLike {
  ok: true;
  settings: DecisionSettingsLike;
}

/** 决策账本判别失败。 */
export interface DecisionFailureLike {
  ok: false;
  code: DecisionFailureCode;
  message: string;
}

/** `decision.*` 返回体联合。 */
export type DecisionResultLike<T> = T | DecisionFailureLike;

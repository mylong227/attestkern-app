/**
 * 领域词表的**单一声明**（2026-12-15 硬编码清理第二批 + 第三批扩面）。
 *
 * 与 `Statuses.ts` 的分工：那边是**状态机**（会随时间推进：pending → running → done），
 * 这里是**分类词表**（不推进，只是同一组取值反复出现在 DTO、服务端判定与前端渲染里）。
 *
 * 为什么必须集中：这些词表此前的形态是「DTO 里一份字面量联合 + 判定点再写一遍字符串」。
 * 例如成员角色 `'owner' | 'admin' | …` 在 `CollaborationMember` / `CollaborationMembership`
 * 各抄一份、又在 26 处比较里手写；决策去向 8 个值在服务端 `decisionTypes.ts` 与
 * contracts `ui/models.ts` 各有一份（两份还必须逐字相同）。新增一个取值要改十几处，
 * 漏一处的表现是「服务端产出了新值、前端落到兜底分支」这种只有真机才看得到的静默缺陷。
 *
 * 现在唯一出处是这里的 `*_VALUES` 值表：
 *   · DTO / 视图类型的字段引用 `typeof VALUES[number]` 派生类型；
 *   · 判定点写 `COLLAB_ROLE.owner` / `DECISION_DISPOSITION.denied`，静态类型就是那个字面量。
 *
 * 刻意**分族**而不是合并同义值：`ATTACHMENT_KIND` 与 `CHAT_ATTACHMENT_KIND`（读取结果 vs
 * 上传入口）、`REPAIR_SOURCE` 与 `WEBHOOK_REPAIR_SOURCE`（台账来源 vs 配置开关）、
 * `PROOF_CHECK_CODE` 与 `DECISION_CHECK_CODE`（两套判据）都故意保留成不同表——合并会让
 * 「新增一档」看起来像「同一个开关多了一个取值」，而它们的扩散方向相反。
 *
 * 一致性由 `tests/statusParity.test.ts` 机检（值表 ↔ 常量 ↔ DTO ↔ 生产代码裸字面量），
 * 字段级裸字符串由 `tests/hardcodedLiterals.test.ts` 判据 ⑧ 拦。
 */

// ── 协作成员与评审 ───────────────────────────────────────────────────────────

/** 协作成员角色（权限判定的输入；顺序即邀请下拉的展示顺序）。 */
export const COLLAB_ROLE_VALUES = ['owner', 'admin', 'developer', 'reviewer', 'observer', 'budget'] as const;
/** 协作成员角色。 */
export type CollaborationRole = (typeof COLLAB_ROLE_VALUES)[number];
/** 协作成员角色常量。 */
export const COLLAB_ROLE = {
  owner: 'owner',
  admin: 'admin',
  developer: 'developer',
  reviewer: 'reviewer',
  observer: 'observer',
  budget: 'budget',
} as const satisfies Record<string, CollaborationRole>;

/** 评审问题优先级（P0 最高；`TaskReviewService` 的校验与 findings 的排序共用）。 */export const FINDING_SEVERITY_VALUES = ['P0', 'P1', 'P2', 'P3'] as const;
/** 评审问题优先级。 */
export type FindingSeverity = (typeof FINDING_SEVERITY_VALUES)[number];
/** 评审问题优先级常量。 */
export const FINDING_SEVERITY = {
  p0: 'P0',
  p1: 'P1',
  p2: 'P2',
  p3: 'P3',
} as const satisfies Record<string, FindingSeverity>;

/**
 * webhook **配置**里的自动修复来源开关（`CollaborationWebhook.repairSources`）。
 *
 * 注意与 {@link REPAIR_SOURCE} 的区别：这里是人填的开关（勾了「检查失败」→ `checks`），
 * 那边是订单上**已发生**的修复来源（`webhook-checks`）。两者取值故意不同——写同一个词
 * 会让「配置」与「台账」在日志里无法区分。
 */
export const WEBHOOK_REPAIR_SOURCE_VALUES = ['checks', 'review'] as const;
/** webhook 自动修复来源开关。 */
export type WebhookRepairSource = (typeof WEBHOOK_REPAIR_SOURCE_VALUES)[number];
/** webhook 自动修复来源开关常量。 */
export const WEBHOOK_REPAIR_SOURCE = {
  checks: 'checks',
  review: 'review',
} as const satisfies Record<string, WebhookRepairSource>;

/** 自动修复的触发来源（webhook 解读结论落进订单的 `repair.sources`）。 */
export const REPAIR_SOURCE_VALUES = ['webhook-checks', 'webhook-review'] as const;
/** 自动修复触发来源。 */
export type RepairSource = (typeof REPAIR_SOURCE_VALUES)[number];
/** 自动修复触发来源常量。 */
export const REPAIR_SOURCE = {
  checks: 'webhook-checks',
  review: 'webhook-review',
} as const satisfies Record<string, RepairSource>;

/**
 * 协作通道的业务操作名（成员网关 `/api` 的 `op` 字段，也是审计记录的 `operation`）。
 *
 * 这是**跨进程协议**：服务端 `CollaborationService.dispatch` 的 `switch`、成员网关的
 * 入站校验、前端 `CollaborationController` 的按钮动作三处必须逐字相同。此前 32 个操作名
 * 在这三处各写一遍（共 60+ 处字面量），拼错一个字母的表现是「按钮点了没反应」——
 * 网关认不出操作就静默拒绝。现在唯一出处是本表。
 */
export const COLLAB_OP = {
  snapshot: 'snapshot',
  repository: {
    add: 'repository.add',
    update: 'repository.update',
    deactivate: 'repository.deactivate',
  },
  delivery: {
    create: 'delivery.create',
    plan: 'delivery.plan',
    start: 'delivery.start',
    pause: 'delivery.pause',
    stop: 'delivery.stop',
    integrate: 'delivery.integrate',
    accept: 'delivery.accept',
    inspect: 'delivery.inspect',
    archive: 'delivery.archive',
  },
  repair: { trigger: 'repair.trigger' },
  budget: {
    configure: 'budget.configure',
    estimate: 'budget.estimate',
    reconcile: 'budget.reconcile',
  },
  organization: {
    create: 'organization.create',
    rename: 'organization.rename',
    transfer: 'organization.transfer',
    delete: 'organization.delete',
  },
  member: {
    invite: 'member.invite',
    revoke: 'member.revoke',
  },
  team: { start: 'team.start', stop: 'team.stop' },
  github: { connect: 'github.connect', disconnect: 'github.disconnect' },
  pr: {
    preview: 'pr.preview',
    publish: 'pr.publish',
    sync: 'pr.sync',
    merge: 'pr.merge',
  },
  webhook: { configure: 'webhook.configure', disable: 'webhook.disable' },
} as const;

/** 从嵌套操作名表里摊平出叶子（`COLLAB_OP.delivery.create` → `'delivery.create'`）。 */
function collabLeaves(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (typeof node !== 'object' || node === null) return [];
  return Object.values(node).flatMap(collabLeaves);
}

/** 全部业务操作名（成员网关入站校验的白名单来源）。 */
export const COLLAB_OP_VALUES: readonly string[] = collabLeaves(COLLAB_OP);

/** 业务操作名。 */
export type CollaborationOp = (typeof COLLAB_OP_VALUES)[number];

/**
 * 协作审计台账里的**操作标签**。
 *
 * 为什么与 {@link COLLAB_OP} 分开：网关操作名是**跨进程协议**（改了要两端同发），而审计标签
 * 只写进本地 `audit[].operation`、用于事后回答「这一步是谁在何时做的」。两者有一半重合
 * （`delivery.create` 等），但也有只存在于审计侧的内部动作（补丁生成、诊断、webhook 收件）。
 * 混成一张表会让「新增一个审计标签」看起来像「新增了一个网关操作」——那正是最危险的误解。
 *
 * 命名口径：审计标签尽量复用网关操作名（同一个动作在两头同名，便于交叉检索）；
 * 只有网关不存在的内部步骤才另起名字（`repair.create` / `webhook.receive` 等）。
 */
export const COLLAB_AUDIT_OP = {
  memberInvite: COLLAB_OP.member.invite,
  memberRevoke: COLLAB_OP.member.revoke,
  budgetConfigure: COLLAB_OP.budget.configure,
  budgetReconcile: COLLAB_OP.budget.reconcile,
  organizationCreate: COLLAB_OP.organization.create,
  organizationRename: COLLAB_OP.organization.rename,
  organizationTransfer: COLLAB_OP.organization.transfer,
  organizationDelete: COLLAB_OP.organization.delete,
  repositoryRegister: 'repository.register',
  repositoryUpdate: COLLAB_OP.repository.update,
  repositoryDeactivate: COLLAB_OP.repository.deactivate,
  deliveryCreate: COLLAB_OP.delivery.create,
  deliveryPlan: COLLAB_OP.delivery.plan,
  deliveryAccept: COLLAB_OP.delivery.accept,
  repairTrigger: COLLAB_OP.repair.trigger,
  webhookConfigure: COLLAB_OP.webhook.configure,
  webhookDisable: COLLAB_OP.webhook.disable,
  teamStart: COLLAB_OP.team.start,
  teamStop: COLLAB_OP.team.stop,
  /** 订单级预算调整（网关无独立操作，随 `budget.configure` 入站）。 */
  budgetDelivery: 'budget.delivery',
  /** 自动修复轮次创建（内部步骤）。 */
  repairCreate: 'repair.create',
  /** 失败诊断（模型调用；内部步骤）。 */
  repairDiagnosis: 'repair.diagnosis',
  /** 修复轮次的集成（内部步骤）。 */
  repairIntegration: 'repair.integration',
  /** 常规集成（内部步骤；修复轮次用 `repairIntegration` 区分）。 */
  integration: 'integration',
  /** webhook 事件过期（提交不再匹配）。 */
  webhookStale: 'webhook.stale',
  /** webhook 事件收件（验签通过）。 */
  webhookReceive: 'webhook.receive',
  /** webhook 触发的自动修复入队。 */
  webhookRepair: 'webhook.repair',
} as const;

// ── 决策账本 ─────────────────────────────────────────────────────────────────

/** 决策最终去向（服务端计算，前端只渲染）。 */
export const DECISION_DISPOSITION_VALUES = [
  'allowed',
  'allowed_by_conformal',
  'allowed_by_approval',
  'denied',
  'denied_after_conformal',
  'escalated_pending',
  'approved_not_executed',
  'unavailable',
] as const;
/** 决策最终去向。 */
export type DecisionDisposition = (typeof DECISION_DISPOSITION_VALUES)[number];
/** 决策最终去向常量。 */
export const DECISION_DISPOSITION = {
  allowed: 'allowed',
  allowedByConformal: 'allowed_by_conformal',
  allowedByApproval: 'allowed_by_approval',
  denied: 'denied',
  deniedAfterConformal: 'denied_after_conformal',
  escalatedPending: 'escalated_pending',
  approvedNotExecuted: 'approved_not_executed',
  unavailable: 'unavailable',
} as const satisfies Record<string, DecisionDisposition>;

/** 放行/拒绝的**依据分类**（谁说了算）。 */
export const DECISION_BASIS_VALUES = ['conformal', 'human', 'rule', 'default', 'unavailable', 'unknown'] as const;
/** 决策依据。 */
export type DecisionBasis = (typeof DECISION_BASIS_VALUES)[number];
/** 决策依据常量。 */
export const DECISION_BASIS = {
  conformal: 'conformal',
  human: 'human',
  rule: 'rule',
  default: 'default',
  unavailable: 'unavailable',
  unknown: 'unknown',
} as const satisfies Record<string, DecisionBasis>;

/** 工具效果类（决定是否需要人工复核；CtaRecord 缺失时不猜）。 */
export const DECISION_EFFECT_CLASS_VALUES = ['READ_ONLY', 'STATE_MUTATING', 'PRIVILEGED_ACTUATE'] as const;
/** 工具效果类。 */
export type DecisionEffectClass = (typeof DECISION_EFFECT_CLASS_VALUES)[number];
/** 工具效果类常量。 */
export const DECISION_EFFECT_CLASS = {
  readOnly: 'READ_ONLY',
  stateMutating: 'STATE_MUTATING',
  privilegedActuate: 'PRIVILEGED_ACTUATE',
} as const satisfies Record<string, DecisionEffectClass>;

// ── 上下文用量 / 插话裁决 ────────────────────────────────────────────────────

/** 上下文用量的数据来源（`measured` 实测快照、`estimated` 事件重投影、`empty` 无数据）。 */
export const CONTEXT_SOURCE_VALUES = ['measured', 'estimated', 'empty'] as const;
/** 上下文用量来源。 */
export type ContextUsageSource = (typeof CONTEXT_SOURCE_VALUES)[number];
/** 上下文用量来源常量。 */
export const CONTEXT_SOURCE = {
  measured: 'measured',
  estimated: 'estimated',
  empty: 'empty',
} as const satisfies Record<string, ContextUsageSource>;

/** `turns.interject` 的三岔裁决（并入当前回合 / 打断重发）。 */
export const INTERJECT_ACTION_VALUES = ['steered', 'interrupted'] as const;
/** 插话裁决。 */
export type InterjectAction = (typeof INTERJECT_ACTION_VALUES)[number];
/** 插话裁决常量。 */
export const INTERJECT_ACTION = {
  steered: 'steered',
  interrupted: 'interrupted',
} as const satisfies Record<string, InterjectAction>;

// ── 桌面壳语言 ───────────────────────────────────────────────────────────────

/**
 * 桌面壳语言标签（BCP-47 风格，与 web 的 `zh` / `en` 是两个域）。
 *
 * 为什么单列：web 工作台用短码 `zh` / `en`（`LOCALE_VALUES`），壳层要给 Electron / Intl 用
 * 完整标签 `zh-CN` / `en-US`——两者**不能混用**（`setDesktopLocale('zh')` 会被壳层拒掉）。
 * 此前这对标签在 15 个文件里各写一遍，且 web 侧 `DesktopBridge` 与壳层 `ipc.ts` 各抄一份
 * 联合类型。
 */
export const DESKTOP_LOCALE_VALUES = ['zh-CN', 'en-US'] as const;
/** 桌面壳语言标签。 */
export type DesktopLocale = (typeof DESKTOP_LOCALE_VALUES)[number];
/** 桌面壳语言常量。 */
export const DESKTOP_LOCALE = {
  zh: 'zh-CN',
  en: 'en-US',
} as const satisfies Record<string, DesktopLocale>;

/** 桌面壳语言设置值（`system` 表示跟随操作系统）。 */
export const DESKTOP_LOCALE_SETTING_VALUES = ['system', 'zh-CN', 'en-US'] as const;
/** 桌面壳语言设置值。 */
export type DesktopLocaleSetting = (typeof DESKTOP_LOCALE_SETTING_VALUES)[number];
/** 桌面壳语言设置值常量。 */
export const DESKTOP_LOCALE_SETTING = {
  system: 'system',
  zh: 'zh-CN',
  en: 'en-US',
} as const satisfies Record<string, DesktopLocaleSetting>;

// ── 审批 / 权限 ──────────────────────────────────────────────────────────────

/**
 * 审批回答（用户点「允许 / 拒绝」）与规则命中的缺省裁决。
 *
 * 两者取值相同且必须一致：`approval.pending` 的按钮送回什么词，`approvalAsk` 的
 * rules 模式缺省就按什么词裁决——写错一只，规则档会「用户允许了但仍被拒」。
 */
export const APPROVAL_DECISION_VALUES = ['allow', 'deny'] as const;
/** 审批回答 / 缺省裁决。 */
export type ApprovalDecision = (typeof APPROVAL_DECISION_VALUES)[number];
/** 审批回答常量。 */
export const APPROVAL_DECISION = {
  allow: 'allow',
  deny: 'deny',
} as const satisfies Record<string, ApprovalDecision>;

/** 参数级权限规则的三岔裁决（`ask` = 交审批，不是「放行」）。 */
export const PERMISSION_RULE_DECISION_VALUES = ['allow', 'deny', 'ask'] as const;
/** 参数级权限规则裁决。 */
export type PermissionRuleDecision = (typeof PERMISSION_RULE_DECISION_VALUES)[number];
/** 参数级权限规则裁决常量。 */
export const PERMISSION_RULE_DECISION = {
  allow: 'allow',
  deny: 'deny',
  ask: 'ask',
} as const satisfies Record<string, PermissionRuleDecision>;

/** 审批档位的风险等级（`approval.tiers` 下发，UI 只着色不判断）。 */
export const RISK_LEVEL_VALUES = ['low', 'medium', 'high'] as const;
/** 风险等级。 */
export type RiskLevel = (typeof RISK_LEVEL_VALUES)[number];
/** 风险等级常量。 */
export const RISK_LEVEL = {
  low: 'low',
  medium: 'medium',
  high: 'high',
} as const satisfies Record<string, RiskLevel>;

// ── 交付 / 协作 DTO 词表 ─────────────────────────────────────────────────────

/**
 * 依赖安装策略（`dependencyPolicy`）：`manual` = 不自动装依赖（缺依赖即失败），
 * `lockfile` = 按锁文件安装。策略写进订单快照，重放时必须与当时一致。
 */
export const DEPENDENCY_POLICY_VALUES = ['manual', 'lockfile'] as const;
/** 依赖安装策略。 */
export type DependencyPolicy = (typeof DEPENDENCY_POLICY_VALUES)[number];
/** 依赖安装策略常量。 */
export const DEPENDENCY_POLICY = {
  manual: 'manual',
  lockfile: 'lockfile',
} as const satisfies Record<string, DependencyPolicy>;

/** 协作任务的依赖类型（前序任务的产物形态：提交 / 契约 / 订单）。 */
export const TASK_DEPENDENCY_KIND_VALUES = ['commit', 'contract', 'order'] as const;
/** 协作任务依赖类型。 */
export type TaskDependencyKind = (typeof TASK_DEPENDENCY_KIND_VALUES)[number];
/** 协作任务依赖类型常量。 */
export const TASK_DEPENDENCY_KIND = {
  commit: 'commit',
  contract: 'contract',
  order: 'order',
} as const satisfies Record<string, TaskDependencyKind>;

/**
 * 评审问题的处置结论（`delivery.resolveFinding`）。
 *
 * 值序沿用既有声明（`dismissed` 在前）：校验错误文案按值表顺序拼接，
 * 调整顺序会改变用户在 `-32602` 里看到的提示。
 */
export const FINDING_RESOLUTION_VALUES = ['dismissed', 'accepted'] as const;
/** 评审问题处置结论。 */
export type FindingResolution = (typeof FINDING_RESOLUTION_VALUES)[number];
/** 评审问题处置结论常量。 */
export const FINDING_RESOLUTION = {
  accepted: 'accepted',
  dismissed: 'dismissed',
} as const satisfies Record<string, FindingResolution>;

/**
 * 行内评审评论的侧别（`old` = 基线侧，`new` = 当前侧）。
 *
 * 这个值同时出现在 RPC 参数、持久化记录与 UI 锚点三处：写错只表现为「评论挂到错误的行」，
 * 不报错。故收进共享词表。
 */
export const DIFF_SIDE_VALUES = ['old', 'new'] as const;
/** 行内评论侧别。 */
export type DiffSide = (typeof DIFF_SIDE_VALUES)[number];
/** 行内评论侧别常量。 */
export const DIFF_SIDE = {
  old: 'old',
  new: 'new',
} as const satisfies Record<string, DiffSide>;

/**
 * 行级差异行的类别（`same` 未变 / `add` 新增 / `del` 删除）。
 *
 * 服务端技能差异与前端 LCS 差异共用这三个词：写错会让新增行渲染成删除行（颜色反了），
 * 而这种缺陷只有肉眼对比原文才看得出来。
 */
export const DIFF_LINE_KIND_VALUES = ['same', 'add', 'del'] as const;
/** 行级差异类别。 */
export type DiffLineKind = (typeof DIFF_LINE_KIND_VALUES)[number];
/** 行级差异类别常量。 */
export const DIFF_LINE_KIND = {
  same: 'same',
  add: 'add',
  del: 'del',
} as const satisfies Record<string, DiffLineKind>;

/**
 * 补丁 / 摘要的签名算法名。
 *
 * `EdDSA` 是本机信任根（Ed25519），`ES256` 是外部 OIDC 令牌链常用算法；
 * 展示与校验都按字面量比对，拼错 = 「签名存在但永远验不过」。
 */
export const SIGNATURE_ALGORITHM_VALUES = ['EdDSA', 'ES256'] as const;
/** 签名算法名。 */
export type SignatureAlgorithm = (typeof SIGNATURE_ALGORITHM_VALUES)[number];
/** 签名算法常量。 */
export const SIGNATURE_ALGORITHM = {
  edDsa: 'EdDSA',
  es256: 'ES256',
} as const satisfies Record<string, SignatureAlgorithm>;

// ── 编队（子代理车道） ──────────────────────────────────────────────────────

/** 子代理的隔离方式（`worktree` = git 分支隔离；`copy` = 整目录拷贝降级）。 */
export const FLEET_ISOLATION_VALUES = ['worktree', 'copy'] as const;
/** 子代理隔离方式。 */
export type FleetIsolation = (typeof FLEET_ISOLATION_VALUES)[number];
/** 子代理隔离方式常量。 */
export const FLEET_ISOLATION = {
  worktree: 'worktree',
  copy: 'copy',
} as const satisfies Record<string, FleetIsolation>;

/**
 * 子代理的验证状态（内核口径：`unverified` 不得读成通过，`not-run` 不得读成通过）。
 */
export const FLEET_VERIFICATION_VALUES = ['not-run', 'failed', 'unverified', 'passed'] as const;
/** 子代理验证状态。 */
export type FleetVerificationState = (typeof FLEET_VERIFICATION_VALUES)[number];
/** 子代理验证状态常量。 */
export const FLEET_VERIFICATION = {
  notRun: 'not-run',
  failed: 'failed',
  unverified: 'unverified',
  passed: 'passed',
} as const satisfies Record<string, FleetVerificationState>;

/** 补丁读取 / 应用的失败码（`fleet.patch` 与 `fleet.applyPatch` 共用前 3 个）。 */
export const FLEET_PATCH_FAILURE_VALUES = [
  'patch_forbidden',
  'patch_unavailable',
  'patch_not_text',
  'patch_truncated',
  'patch_conflict',
  'confirm_required',
  'git_unavailable',
] as const;
/** 补丁失败码。 */
export type FleetPatchFailureCode = (typeof FLEET_PATCH_FAILURE_VALUES)[number];
/** 补丁失败码常量。 */
export const FLEET_PATCH_FAILURE = {
  forbidden: 'patch_forbidden',
  unavailable: 'patch_unavailable',
  notText: 'patch_not_text',
  truncated: 'patch_truncated',
  conflict: 'patch_conflict',
  confirmRequired: 'confirm_required',
  gitUnavailable: 'git_unavailable',
} as const satisfies Record<string, FleetPatchFailureCode>;
/**
 * 补丁**读取**可产生的失败码（`fleet.patch` 只读不写，只可能是这三档）。
 *
 * 收紧而不是复用整表：`confirm_required` / `patch_conflict` 这些只在**应用**阶段出现，
 * 让读取接口的类型里出现它们，会让前端为不可能的分支写文案。
 */
export type FleetPatchReadFailureCode = Extract<
  FleetPatchFailureCode,
  'patch_forbidden' | 'patch_unavailable' | 'patch_not_text'
>;

/** 补丁**应用**可产生的失败码（`fleet.applyPatch` 全集）。 */
export type FleetPatchApplyFailureCode = FleetPatchFailureCode;

// ── 凭证（proof） ───────────────────────────────────────────────────────────

/**
 * 回合凭证的总体状态。
 *
 * `structural` = 结构自洽但**未签名**（不是「已验证」）；`unverified` = 连结构都没跑。
 * 这三个词直接进 UI 徽标文案，写错会让「未验证」显示成「已通过」。
 */
export const PROOF_STATE_VALUES = ['unverified', 'structural', 'signed', 'failed'] as const;
/** 凭证总体状态。 */
export type ProofState = (typeof PROOF_STATE_VALUES)[number];
/** 凭证总体状态常量。 */
export const PROOF_STATE = {
  unverified: 'unverified',
  structural: 'structural',
  signed: 'signed',
  failed: 'failed',
} as const satisfies Record<string, ProofState>;

/** 六项凭证复核的检查项代码（顺序即面板展示顺序）。 */
export const PROOF_CHECK_CODE_VALUES = [
  'EVENT_COUNT',
  'EVENT_ROOT',
  'SESSION',
  'TOOL_SURFACE',
  'AUDIT_CHAIN',
  'SIGNATURE',
] as const;
/** 凭证检查项代码。 */
export type ProofCheckCode = (typeof PROOF_CHECK_CODE_VALUES)[number];
/** 凭证检查项代码常量。 */
export const PROOF_CHECK_CODE = {
  eventCount: 'EVENT_COUNT',
  eventRoot: 'EVENT_ROOT',
  session: 'SESSION',
  toolSurface: 'TOOL_SURFACE',
  auditChain: 'AUDIT_CHAIN',
  signature: 'SIGNATURE',
} as const satisfies Record<string, ProofCheckCode>;

/** 凭证 RPC 的失败码（`proof.turns` / `proof.build` / `proof.export`）。 */
export const PROOF_FAILURE_VALUES = ['proof_empty', 'proof_invalid', 'export_too_large', 'no_session'] as const;
/** 凭证失败码。 */
export type ProofFailureCode = (typeof PROOF_FAILURE_VALUES)[number];
/** 凭证失败码常量。 */
export const PROOF_FAILURE = {
  empty: 'proof_empty',
  invalid: 'proof_invalid',
  exportTooLarge: 'export_too_large',
  noSession: 'no_session',
} as const satisfies Record<string, ProofFailureCode>;

/** 证据包离线复核的失败码（`proof.verify`）。 */
export const PROOF_VERIFY_FAILURE_VALUES = ['bundle_invalid', 'bundle_too_large'] as const;
/** 证据包复核失败码。 */
export type ProofVerifyFailureCode = (typeof PROOF_VERIFY_FAILURE_VALUES)[number];
/** 证据包复核失败码常量。 */
export const PROOF_VERIFY_FAILURE = {
  bundleInvalid: 'bundle_invalid',
  bundleTooLarge: 'bundle_too_large',
} as const satisfies Record<string, ProofVerifyFailureCode>;

// ── 上下文压缩 / 决策账本失败码 ─────────────────────────────────────────────

/** 手动压缩的失败码。 */
export const COMPACTION_FAILURE_VALUES = [
  'no_session',
  'session_running',
  'compaction_noop',
  'compaction_failed',
  'compaction_persist_failed',
  'confirm_required',
] as const;
/** 压缩失败码。 */
export type CompactionFailureCode = (typeof COMPACTION_FAILURE_VALUES)[number];
/** 压缩失败码常量。 */
export const COMPACTION_FAILURE = {
  noSession: 'no_session',
  sessionRunning: 'session_running',
  noop: 'compaction_noop',
  failed: 'compaction_failed',
  persistFailed: 'compaction_persist_failed',
  confirmRequired: 'confirm_required',
} as const satisfies Record<string, CompactionFailureCode>;

/** 决策账本 RPC 的失败码。 */
export const DECISION_FAILURE_VALUES = [
  'no_session',
  'aat_unavailable',
  'audit_chain_broken',
  'record_not_found',
  'export_too_large',
  'export_blocked',
  'confirm_required',
  'config_write_failed',
] as const;
/** 决策账本失败码。 */
export type DecisionFailureCode = (typeof DECISION_FAILURE_VALUES)[number];
/** 决策账本失败码常量。 */
export const DECISION_FAILURE = {
  noSession: 'no_session',
  aatUnavailable: 'aat_unavailable',
  auditChainBroken: 'audit_chain_broken',
  recordNotFound: 'record_not_found',
  exportTooLarge: 'export_too_large',
  exportBlocked: 'export_blocked',
  confirmRequired: 'confirm_required',
  configWriteFailed: 'config_write_failed',
} as const satisfies Record<string, DecisionFailureCode>;

// ── 目录 / 检索 / 附件词表 ──────────────────────────────────────────────────

/** 技能来源（`config` 可编辑、`bundled` 随包只读、`workspace` 工作区只读）。 */
export const SKILL_SOURCE_VALUES = ['config', 'bundled', 'workspace'] as const;
/** 技能来源。 */
export type SkillSource = (typeof SKILL_SOURCE_VALUES)[number];
/** 技能来源常量。 */
export const SKILL_SOURCE = {
  config: 'config',
  bundled: 'bundled',
  workspace: 'workspace',
} as const satisfies Record<string, SkillSource>;

/** 智能体目录条目的类别（内建 / 编排图 / 插件）。 */
export const AGENT_KIND_VALUES = ['builtin', 'graph', 'plugin'] as const;
/** 智能体类别。 */
export type AgentKind = (typeof AGENT_KIND_VALUES)[number];
/** 智能体类别常量。 */
export const AGENT_KIND = {
  builtin: 'builtin',
  graph: 'graph',
  plugin: 'plugin',
} as const satisfies Record<string, AgentKind>;

/** 检索命中类别（文件路径 / 会话标题 / 对话正文 / 工作区正文）。 */
export const SEARCH_HIT_KIND_VALUES = ['file', 'chat', 'chat-text', 'content'] as const;
/** 检索命中类别。 */
export type SearchHitKind = (typeof SEARCH_HIT_KIND_VALUES)[number];
/** 检索命中类别常量。 */
export const SEARCH_HIT_KIND = {
  file: 'file',
  chat: 'chat',
  chatText: 'chat-text',
  content: 'content',
} as const satisfies Record<string, SearchHitKind>;

/**
 * 厂商探测结果的来源（`model.catalog` / `config.probe` 的 `source` 字段）。
 *
 * 四档表达「这次 ok 是怎么得来的」：真问到了模型清单、只能发一条探针消息、只有预设、没探成。
 * UI 据它决定要不要提示「清单来自预设，可能与厂商实际不一致」——写错会让用户误信预设清单。
 */
export const PROVIDER_PROBE_SOURCE_VALUES = ['models-endpoint', 'chat-probe', 'preset', 'none'] as const;
/** 厂商探测来源。 */
export type ProviderProbeSource = (typeof PROVIDER_PROBE_SOURCE_VALUES)[number];
/** 厂商探测来源常量。 */
export const PROVIDER_PROBE_SOURCE = {
  modelsEndpoint: 'models-endpoint',
  chatProbe: 'chat-probe',
  preset: 'preset',
  none: 'none',
} as const satisfies Record<string, ProviderProbeSource>;

/** 附件类别（决定图标与预览方式：图片 / 视频 / 音频 / 其它文件）。 */
export const ATTACHMENT_KIND_VALUES = ['image', 'video', 'audio', 'file'] as const;

/**
 * 用户随消息发送的附件类别（图片 / 视频 / 其它文件）。
 *
 * 与 {@link ATTACHMENT_KIND} 的区别：那是**读取结果**的类别（服务端按 MIME 判，含 `audio`），
 * 这是**上传入口**的类别（前端按 `<input accept>` 判，音频走「其它文件」一档）。
 * 两者故意不同——合并会让「上传时选的全部允许」与「读取时判成什么」混成一个开关。
 */
export const CHAT_ATTACHMENT_KIND_VALUES = ['image', 'video', 'file'] as const;
/** 用户附件类别。 */
export type ChatAttachmentKind = (typeof CHAT_ATTACHMENT_KIND_VALUES)[number];
/** 用户附件类别常量。 */
export const CHAT_ATTACHMENT_KIND = {
  image: 'image',
  video: 'video',
  file: 'file',
} as const satisfies Record<string, ChatAttachmentKind>;
/** 附件类别。 */
export type AttachmentKind = (typeof ATTACHMENT_KIND_VALUES)[number];
/** 附件类别常量。 */
export const ATTACHMENT_KIND = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  file: 'file',
} as const satisfies Record<string, AttachmentKind>;

/** 交接便签的作者（用户手写 / 代理产出）。 */
export const HANDOFF_SOURCE_VALUES = ['user', 'agent'] as const;
/** 交接便签来源。 */
export type HandoffSource = (typeof HANDOFF_SOURCE_VALUES)[number];
/** 交接便签来源常量。 */
export const HANDOFF_SOURCE = {
  user: 'user',
  agent: 'agent',
} as const satisfies Record<string, HandoffSource>;

/**
 * 文件树节点类别（`fs.browse` 的返回、选择器的浏览模式、依赖树渲染三处共用）。
 *
 * `dir` 与 `file` 是**互斥**的两档：选路径时选到文件还是目录，直接决定提交给服务端的是
 * 哪个字段——写错不报错，只表现为「选了目录却提示路径不存在」。
 */
export const FS_NODE_KIND_VALUES = ['file', 'dir'] as const;
/** 文件树节点类别。 */
export type FsNodeKind = (typeof FS_NODE_KIND_VALUES)[number];
/** 文件树节点类别常量。 */
export const FS_NODE_KIND = {
  file: 'file',
  dir: 'dir',
} as const satisfies Record<string, FsNodeKind>;

// ── 界面通用词表（web） ─────────────────────────────────────────────────────

/**
 * 会话模式补丁的落盘结局（`applied` 已写盘 / `deferred` 暂存待建会话）。
 *
 * 会话是惰性创建的：建会话前没有可写的 threadId，补丁只能先进暂存。调用方据这个返回值
 * 决定要不要提示「将在新会话生效」——把 `deferred` 当成 `applied` 会骗用户设置已生效。
 */
export const APPLY_OUTCOME_VALUES = ['applied', 'deferred'] as const;
/** 模式补丁落盘结局。 */
export type ApplyOutcome = (typeof APPLY_OUTCOME_VALUES)[number];
/** 模式补丁落盘结局常量。 */
export const APPLY_OUTCOME = {
  applied: 'applied',
  deferred: 'deferred',
} as const satisfies Record<string, ApplyOutcome>;

/** 面板数据范围（徽标文案来源：会话 / 工作区 / 全局 / 服务端）。 */
export const PANEL_SCOPE_VALUES = ['session', 'workspace', 'global', 'server'] as const;
/** 面板数据范围。 */
export type PanelScope = (typeof PANEL_SCOPE_VALUES)[number];
/** 面板数据范围常量。 */
export const PANEL_SCOPE = {
  session: 'session',
  workspace: 'workspace',
  global: 'global',
  server: 'server',
} as const satisfies Record<string, PanelScope>;

/** 已应用的明暗主题（写进 `<html data-theme>`）。 */
export const THEME_MODE_VALUES = ['light', 'dark'] as const;
/** 明暗主题。 */
export type ThemeMode = (typeof THEME_MODE_VALUES)[number];
/** 明暗主题常量。 */
export const THEME_MODE = {
  light: 'light',
  dark: 'dark',
} as const satisfies Record<string, ThemeMode>;

/** 主题偏好（`system` = 跟随系统；与 {@link THEME_MODE} 是两个域，不可混用）。 */
export const THEME_PREFERENCE_VALUES = ['system', 'light', 'dark'] as const;
/** 主题偏好。 */
export type ThemePreference = (typeof THEME_PREFERENCE_VALUES)[number];
/** 主题偏好常量。 */
export const THEME_PREFERENCE = {
  system: 'system',
  light: 'light',
  dark: 'dark',
} as const satisfies Record<string, ThemePreference>;

/** 轻提示语义（决定图标与配色）。 */
export const TOAST_KIND_VALUES = ['ok', 'err', 'info'] as const;
/** 轻提示语义。 */
export type ToastKind = (typeof TOAST_KIND_VALUES)[number];
/** 轻提示语义常量。 */
export const TOAST_KIND = {
  ok: 'ok',
  err: 'err',
  info: 'info',
} as const satisfies Record<string, ToastKind>;

/**
 * 徽标语义（比 {@link TOAST_KIND} 多两档：`warn` 警示、`neutral` 中性）。
 *
 * 为什么单列而不是复用 toast：徽标要表达「如实标注的未证明」（warn）与「排队中」（neutral），
 * 这两档在轻提示里不存在；混成一张表会让「加一档徽标」看起来像「加一种 toast」。
 */
export const STATUS_KIND_VALUES = ['ok', 'warn', 'err', 'info', 'neutral'] as const;
/** 徽标语义。 */
export type StatusKind = (typeof STATUS_KIND_VALUES)[number];
/** 徽标语义常量。 */
export const STATUS_KIND = {
  ok: 'ok',
  warn: 'warn',
  err: 'err',
  info: 'info',
  neutral: 'neutral',
} as const satisfies Record<string, StatusKind>;

// ── 上下文工程的开关档 ──────────────────────────────────────────────────────

/**
 * 检索供给模式（`retrievalContext.mode`）：`off` 关闭、`bm25` 每步按预算注入历史片段。
 *
 * 内核配置、服务端读模型、前端下拉三处共用；写错表现为「开了检索但一步都没注入」。
 */
export const RETRIEVAL_MODE_VALUES = ['off', 'bm25'] as const;
/** 检索供给模式。 */
export type RetrievalMode = (typeof RETRIEVAL_MODE_VALUES)[number];
/** 检索供给模式常量。 */
export const RETRIEVAL_MODE = {
  off: 'off',
  bm25: 'bm25',
} as const satisfies Record<string, RetrievalMode>;

/** 检索增强器档位（查询改写与精排共用：`off` 关闭、`model` 经模型处理）。 */
export const REWRITER_MODE_VALUES = ['off', 'model'] as const;
/** 检索增强器档位。 */
export type RewriterMode = (typeof REWRITER_MODE_VALUES)[number];
/** 检索增强器档位常量。 */
export const REWRITER_MODE = {
  off: 'off',
  model: 'model',
} as const satisfies Record<string, RewriterMode>;

/** 两态开关（`semanticRecall.mode` 这类只有开/关的段）。 */
export const TOGGLE_STATE_VALUES = ['off', 'on'] as const;
/** 两态开关。 */
export type ToggleState = (typeof TOGGLE_STATE_VALUES)[number];
/** 两态开关常量。 */
export const TOGGLE_STATE = {
  off: 'off',
  on: 'on',
} as const satisfies Record<string, ToggleState>;

/**
 * 技能编辑器的工作模式（`create` 新建 / `edit` 覆盖既有 config 条目）。
 *
 * 服务端校验（新增时名字不得存在、编辑时必须存在）与前端编辑器状态机共用这两个词：
 * 写错会把「新建」当「编辑」，表现为保存时静默覆盖同名的另一个技能。
 */
export const SKILL_EDIT_MODE_VALUES = ['create', 'edit'] as const;
/** 技能编辑模式。 */
export type SkillEditMode = (typeof SKILL_EDIT_MODE_VALUES)[number];
/** 技能编辑模式常量。 */
export const SKILL_EDIT_MODE = {
  create: 'create',
  edit: 'edit',
} as const satisfies Record<string, SkillEditMode>;

/**
 * 决策账本复核的检查项代码（结构复核 + 共形复核）。
 *
 * 与 {@link PROOF_CHECK_CODE} 是**两套**：凭证复核看的是单回合证书与 Merkle 根，
 * 决策复核看的是审计链与授权记录。两表的 `AUDIT_CHAIN` 同名但判据不同——
 * 合并会让「账本链断了」显示成「凭证链断了」。
 */
export const DECISION_CHECK_CODE_VALUES = [
  'AUDIT_CHAIN',
  'AAT_CHAIN',
  'SEQUENCE',
  'SESSION',
  'AUTHORIZATION',
  'PRINCIPAL',
  'CONFORMAL_UNITS',
  'CONFORMAL_DIGEST',
  'CONFORMAL_THRESHOLD',
  'CONFORMAL_RISK_SCORE',
  'CONFORMAL_MODEL',
  'CONFORMAL_ABOVE_THRESHOLD',
] as const;
/** 决策复核检查项代码。 */
export type DecisionCheckCode = (typeof DECISION_CHECK_CODE_VALUES)[number];
/** 决策复核检查项代码常量。 */
export const DECISION_CHECK_CODE = {
  auditChain: 'AUDIT_CHAIN',
  aatChain: 'AAT_CHAIN',
  sequence: 'SEQUENCE',
  session: 'SESSION',
  authorization: 'AUTHORIZATION',
  principal: 'PRINCIPAL',
  conformalUnits: 'CONFORMAL_UNITS',
  conformalDigest: 'CONFORMAL_DIGEST',
  conformalThreshold: 'CONFORMAL_THRESHOLD',
  conformalRiskScore: 'CONFORMAL_RISK_SCORE',
  conformalModel: 'CONFORMAL_MODEL',
  conformalAboveThreshold: 'CONFORMAL_ABOVE_THRESHOLD',
} as const satisfies Record<string, DecisionCheckCode>;

/**
 * 会话写入 / 归档 / 删除的**拒因**（`{ ok: false, error }` 的取值）。
 *
 * `session_running` 是单飞锁拒因：同一会话已有回合在跑时不接受第二个写操作，
 * 服务端 4 处产出、前端 1 处比对。写错的表现是「会话在跑却允许删除」或
 * 「明明在跑却提示未知错误」——两端各写一遍必然漂移。
 */
export const SESSION_FAILURE_VALUES = ['session_running', 'session_not_found'] as const;
/** 会话拒因。 */
export type SessionFailureCode = (typeof SESSION_FAILURE_VALUES)[number];
/** 会话拒因常量。 */
export const SESSION_FAILURE = {
  running: 'session_running',
  notFound: 'session_not_found',
} as const satisfies Record<string, SessionFailureCode>;

// ── 影响分析（REQ-20261216-001 交付影响分析台）──────────────────────────────

/** 影响分析的文件功能域分类。 */
export const IMPACT_CATEGORY_VALUES = [
  'contract',
  'api',
  'server',
  'web',
  'desktop',
  'test',
  'docs',
  'config',
  'other',
] as const;
/** 影响分析文件分类。 */
export type ImpactCategory = (typeof IMPACT_CATEGORY_VALUES)[number];
/** 影响分析文件分类常量。 */
export const IMPACT_CATEGORY = {
  contract: 'contract',
  api: 'api',
  server: 'server',
  web: 'web',
  desktop: 'desktop',
  test: 'test',
  docs: 'docs',
  config: 'config',
  other: 'other',
} as const satisfies Record<string, ImpactCategory>;

/** 文件在提交范围中的变更类型。 */
export const IMPACT_FILE_CHANGE_VALUES = ['added', 'modified', 'deleted', 'renamed'] as const;
/** 影响文件变更类型。 */
export type ImpactFileChange = (typeof IMPACT_FILE_CHANGE_VALUES)[number];
/** 影响文件变更类型常量。 */
export const IMPACT_FILE_CHANGE = {
  added: 'added',
  modified: 'modified',
  deleted: 'deleted',
  renamed: 'renamed',
} as const satisfies Record<string, ImpactFileChange>;

/** 影响分析发现项代码。 */
export const IMPACT_FINDING_CODE_VALUES = [
  'contract-change',
  'public-rpc-change',
  'cross-repo-dependency',
  'sensitive-path',
  'large-change',
] as const;
/** 影响分析发现项代码。 */
export type ImpactFindingCode = (typeof IMPACT_FINDING_CODE_VALUES)[number];
/** 影响分析发现项代码常量。 */
export const IMPACT_FINDING_CODE = {
  contractChange: 'contract-change',
  publicRpcChange: 'public-rpc-change',
  crossRepoDependency: 'cross-repo-dependency',
  sensitivePath: 'sensitive-path',
  largeChange: 'large-change',
} as const satisfies Record<string, ImpactFindingCode>;

/** 影响分析告警代码。 */
export const IMPACT_WARNING_CODE_VALUES = [
  'uncommitted-changes',
  'non-ancestor',
  'missing-repository',
  'missing-order',
  'corrupt-report',
  'missing-delivery',
  'corrupt-delivery',
  'missing-collaboration',
  'corrupt-collaboration',
] as const;
/** 影响分析告警代码。 */
export type ImpactWarningCode = (typeof IMPACT_WARNING_CODE_VALUES)[number];
/** 影响分析告警代码常量。 */
export const IMPACT_WARNING_CODE = {
  uncommittedChanges: 'uncommitted-changes',
  nonAncestor: 'non-ancestor',
  missingRepository: 'missing-repository',
  missingOrder: 'missing-order',
  corruptReport: 'corrupt-report',
  missingDelivery: 'missing-delivery',
  corruptDelivery: 'corrupt-delivery',
  missingCollaboration: 'missing-collaboration',
  corruptCollaboration: 'corrupt-collaboration',
} as const satisfies Record<string, ImpactWarningCode>;

/** 影响报告读取时的过期原因。 */
export const IMPACT_STALE_REASON_VALUES = [
  'head-moved',
  'order-changed',
  'order-missing',
  'repository-missing',
] as const;
/** 影响报告过期原因。 */
export type ImpactStaleReason = (typeof IMPACT_STALE_REASON_VALUES)[number];
/** 影响报告过期原因常量。 */
export const IMPACT_STALE_REASON = {
  headMoved: 'head-moved',
  orderChanged: 'order-changed',
  orderMissing: 'order-missing',
  repositoryMissing: 'repository-missing',
} as const satisfies Record<string, ImpactStaleReason>;

/** 影响分析受影响对象的来源。 */
export const IMPACT_AFFECTED_SOURCE_VALUES = ['delivery', 'collaboration'] as const;
/** 受影响对象来源。 */
export type ImpactAffectedSource = (typeof IMPACT_AFFECTED_SOURCE_VALUES)[number];
/** 受影响对象来源常量。 */
export const IMPACT_AFFECTED_SOURCE = {
  delivery: 'delivery',
  collaboration: 'collaboration',
} as const satisfies Record<string, ImpactAffectedSource>;

/** 影响分析受影响对象的命中方式。 */
export const IMPACT_AFFECTED_MATCH_VALUES = ['changed-file', 'commit-range', 'upstream-dependency'] as const;
/** 受影响对象命中方式。 */
export type ImpactAffectedMatch = (typeof IMPACT_AFFECTED_MATCH_VALUES)[number];
/** 受影响对象命中方式常量。 */
export const IMPACT_AFFECTED_MATCH = {
  changedFile: 'changed-file',
  commitRange: 'commit-range',
  upstreamDependency: 'upstream-dependency',
} as const satisfies Record<string, ImpactAffectedMatch>;

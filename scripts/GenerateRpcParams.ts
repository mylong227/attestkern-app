#!/usr/bin/env node
/**
 * 生成全部 RPC 方法的参数 schema：从 Web 客户端调用推断旧方法，协作方法直接读取严格的运行时校验元数据。
 *
 * 数据来源（只做保守推断，不猜）：
 *  - Web 域客户端里 `this.rpc('method', { ... })` 的字面量对象：字段名与简单字面量类型；
 *  - 条件分支里的对象字面量（`x === undefined ? {} : { x }`）；
 *  - 无法推断的字段标 `unknown`；没有任何字面量调用的方法给空 schema（只校验 params 是对象）。
 *
 * 运行时只校验**已知字段出现时的类型**，未知字段仍放行（`additionalProperties: true`）——
 * 先消灭「0 schema」，字段必填/枚举/嵌套逐域收紧。
 *
 * 用法：`node scripts/GenerateRpcParams.ts`
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RPC, RPC_METHODS } from '../packages/contracts/src/RpcMethods.ts';
import { CONFIG_ENUMS } from '../packages/contracts/src/ConfigEnums.ts';
import { DEPENDENCY_POLICY_VALUES, FINDING_RESOLUTION_VALUES } from '../packages/contracts/src/Vocabulary.ts';
import { CollaborationCommandValidator } from '../packages/contracts/src/collaboration/CollaborationCommandValidator.ts';
import { CollaborationRpcMethods } from '../packages/contracts/src/collaboration/CollaborationRpcMethods.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API_DIR = join(ROOT, 'web', 'src', 'core', 'api');
const EXTRA = [join(ROOT, 'web', 'src', 'core', 'ApiClient.ts')];

type FieldType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'unknown';
type Schema = Record<string, FieldType>;
/** 值表 / 派生类型所在的 contracts 模块（生成物据此后把 import 指向正确的文件）。 */
type EnumModule = 'ConfigEnums.ts' | 'Vocabulary.ts';
interface FieldOverride {
  readonly type: FieldType;
  readonly required?: boolean;
  readonly enum?: readonly (string | number | boolean)[];
  /** 枚举值表常量名（contracts `*_VALUES`）：引用而非展开字面量。 */
  readonly enumConst?: string;
  /** 枚举派生类型名（contracts）：`RpcParamsOf` 直接引用该类型。 */
  readonly enumType?: string;
  /** 值表 / 派生类型所在的 contracts 模块（缺省 `ConfigEnums`；词表在 `Vocabulary`）。 */
  readonly enumModule?: EnumModule;
  readonly format?: 'path' | 'id' | 'id-or-empty' | 'iso-time' | 'sha256' | 'url';
  readonly items?: FieldOverride;
  readonly properties?: Readonly<Record<string, FieldOverride>>;
  readonly additionalProperties?: boolean;
  /** 允许显式 null（清除语义：config.update 的「留空 = 删键」）。 */
  readonly nullable?: boolean;
}

const id = (required = true): FieldOverride => ({ type: 'string', format: 'id', required });
/**
 * 允许空串的会话 id：`''` 是「未选会话 / 回落到服务端在跑会话」的合法哨兵，
 * 而非空值仍须满足 `id` 格式。仅用于 `context.usage`（见 ServerServices.usageThreadId）。
 */
const idOrEmpty = (required = true): FieldOverride => ({ type: 'string', format: 'id-or-empty', required });
const text = (required = true): FieldOverride => ({ type: 'string', required });
const bool = (required = true): FieldOverride => ({ type: 'boolean', required });
const number = (required = true): FieldOverride => ({ type: 'number', required });
const strings = (required = true): FieldOverride => ({ type: 'array', required, items: text() });

/**
 * 可清除字段（config.update 语义：`null` = 显式删除该键、回落内核/厂商缺省）。
 * 见 `ServerConfigStore.update` 的 cleared 分支——`null` 不是「空值」，是「删键」。
 */
const clearable = (field: FieldOverride): FieldOverride => ({ ...field, required: false, nullable: true });
/**
 * 可清除的枚举字段：值**不展开**，只记 contracts `ConfigEnums` 里的常量名/类型名——
 * 生成物引用同一份值表，新增一档只改 `packages/contracts/src/ConfigEnums.ts` 一处。
 */
const clearableEnum = (key: keyof typeof CONFIG_ENUMS): FieldOverride => {
  const entry = CONFIG_ENUMS[key];
  return clearable({
    type: 'string',
    enum: entry.values,
    enumConst: entry.constName,
    enumType: entry.typeName,
    enumModule: 'ConfigEnums.ts',
  });
};
/**
 * 契约词表枚举字段（`Vocabulary.ts` 的 `*_VALUES`）：与 {@link clearableEnum} 同理，
 * 只是值表在词表文件。用于 delivery 侧的 `dependencyPolicy` / `resolution` 这类
 * 前后端共享但**不属于配置**的取值。
 * @param values 值表（`Vocabulary.ts` 的 `*_VALUES`）
 * @param constName 值表常量名
 * @param typeName 派生类型名
 * @param required 是否必填（缺省必填）
 * @returns 字段覆盖（引用值表而不是展开字面量）
 */
const vocabularyEnum = (
  values: readonly string[],
  constName: string,
  typeName: string,
  required = true,
): FieldOverride => ({
  type: 'string',
  required,
  enum: values,
  enumConst: constName,
  enumType: typeName,
  enumModule: 'Vocabulary.ts',
});
/** 可清除的对象/段字段（SECTION_REPLACE_KEYS 整段替换语义）。 */
const clearableSection = (): FieldOverride => clearable({ type: 'object' });

/**
 * 服务端派生的高价值收紧域。与字面量推断的关系：本表只声明**服务端 handler 实际消费**的
 * 字段（消费点见各域模块 `src/apps/server/modules/<domain>.ts`），在合并阶段覆盖/补充
 * 字面量推断结果——这就是「schema 从服务端契约出发」的单一来源方向；客户端没有字面量
 * 调用的方法（如 audit.query、trace.read）也因此能获得真实约束，而不是空 schema。
 */
const OVERRIDES: Readonly<Record<string, Readonly<Record<string, FieldOverride>>>> = {
  [RPC.approval.respond]: { requestId: id(), decision: text() },
  [RPC.attach.read]: { paths: strings() },
  [RPC.automations.delete]: { id: id() },
  [RPC.automations.run]: { id: id() },
  [RPC.automations.setEnabled]: { id: id(), enabled: bool() },
  [RPC.bundle.unpack]: { zipPath: text() },
  [RPC.changes.comments.add]: { path: text(), side: text(), line: number(), text: text() },
  [RPC.changes.comments.delete]: { id: id() },
  // path 缺省 = 整仓变更清单；传入 = 该文件 patch（WorkspaceChanges.list 的 handler 语义）。
  [RPC.changes.list]: { path: text(false) },
  [RPC.changes.revertFile]: { path: text() },
  [RPC.changes.revertHunk]: { path: text(), hunk: text() },
  [RPC.changes.stageFile]: { path: text() },
  [RPC.changes.stageHunk]: { path: text(), hunk: text(), isNew: bool(false) },
  [RPC.context.compact]: { threadId: id(), confirm: bool(false) },
  [RPC.context.handoff.add]: { text: text(), tags: strings(false) },
  [RPC.context.studio]: { threadId: id() },
  // 首回合进行中客户端还没有 threadId，空串/省略由 ServerServices.usageThreadId 回落到在跑会话。
  [RPC.context.usage]: { threadId: idOrEmpty(false) },
  [RPC.decision.configure]: { enabled: bool(), confirm: bool(false) },
  [RPC.decision.detail]: { threadId: id(), recordId: id() },
  [RPC.decision.export]: { threadId: id(), confirm: bool(false) },
  [RPC.decision.session]: { threadId: id() },
  // workspaceRoot 可缺省：省略时由 serve 组合根取当前工作区（ObservabilityModule）。
  [RPC.doctor.report]: { workspaceRoot: text(false) },
  [RPC.fleet.applyPatch]: { path: text(), confirm: bool(false) },
  [RPC.fleet.cancel]: { callId: id() },
  [RPC.fleet.list]: { threadId: id() },
  [RPC.fleet.patch]: { path: text() },
  [RPC.fs.browse]: { path: text(false), includeFiles: bool(false) },
  [RPC.fs.exists]: { path: text() },
  [RPC.fs.list]: { depth: number(false) },
  [RPC.fs.mkdir]: { parent: text(), name: text() },
  [RPC.fs.read]: { path: text() },
  [RPC.graph.delete]: { id: id() },
  [RPC.graph.get]: { id: id() },
  [RPC.graph.resume]: { runId: id() },
  [RPC.graph.run]: { id: id(false), def: { type: 'object', required: false } },
  [RPC.graph.save]: { def: { type: 'object', required: true } },
  [RPC.graph.status]: { runId: id() },
  [RPC.memory.delete]: { id: id() },
  [RPC.memory.search]: { query: text(), limit: number(false) },
  // provider 可缺省：省略时探测全部已配 Key 的厂商（ModelCatalogService.probe）。
  [RPC.model.probe]: { provider: text(false) },
  [RPC.plugins.install]: { name: text() },
  [RPC.plugins.remove]: { name: text() },
  [RPC.plugins.search]: { query: text() },
  [RPC.profile.apply]: { id: id() },
  [RPC.profile.delete]: { id: id() },
  [RPC.profile.save]: { profile: { type: 'object', required: true } },
  [RPC.proof.build]: { threadId: id(), turnIndex: number() },
  [RPC.proof.export]: { threadId: id(), turnIndex: number() },
  [RPC.proof.turns]: { threadId: id() },
  [RPC.proof.verify]: { bundle: { type: 'object', required: true } },
  [RPC.question.respond]: { requestId: id(), answers: { type: 'array', required: true, items: { type: 'object', required: true } } },
  [RPC.search.all]: { query: text(), limit: number(false) },
  [RPC.skills.delete]: { name: text() },
  [RPC.skills.get]: { name: text() },
  [RPC.vault.delete]: { name: text() },
  [RPC.vault.set]: { name: text(), secret: text() },
  [RPC.workspace.add]: { path: text() },
  [RPC.workspace.remove]: { path: text() },
  [RPC.workspace.switch]: { path: text() },
  [RPC.sessions.list]: {
    includeArchived: bool(false),
    includeMock: bool(false),
    workspace: text(false),
  },
  [RPC.sessions.rename]: { sessionId: id(), title: text() },
  [RPC.sessions.delete]: { sessionId: id() },
  [RPC.sessions.fork]: { sessionId: id() },
  [RPC.sessions.archive]: { sessionId: id(), archived: bool() },
  [RPC.sessions.setWorkspace]: { sessionId: id(), workspace: text() },
  [RPC.sessions.setPinned]: { sessionId: id(), pinned: bool() },
  [RPC.sessions.reorder]: { ids: strings() },
  [RPC.checkpoint.list]: { sessionId: id() },
  [RPC.checkpoint.create]: { sessionId: id(), label: text() },
  [RPC.checkpoint.rollback]: { sessionId: id(), label: text(false) },
  [RPC.threads.create]: { prompt: text(), threadId: id(false) },
  [RPC.threads.continue]: { threadId: id(), prompt: text() },
  [RPC.threads.fork]: { threadId: id() },
  [RPC.threads.get]: { threadId: id(), limit: number(false), before: id(false) },
  [RPC.threads.rewind]: { threadId: id(), keepEventId: id() },
  [RPC.turns.run]: { threadId: id(false), prompt: text(), images: { type: 'array', required: false, items: { type: 'object', required: true } }, files: { type: 'array', required: false, items: { type: 'object', required: true } } },
  [RPC.turns.abort]: { threadId: id(false) },
  [RPC.turns.steer]: { threadId: id(), text: text(), images: { type: 'array', required: false, items: { type: 'object', required: true } }, files: { type: 'array', required: false, items: { type: 'object', required: true } } },
  [RPC.turns.interject]: { threadId: id(), prompt: text(), images: { type: 'array', required: false, items: { type: 'object', required: true } }, files: { type: 'array', required: false, items: { type: 'object', required: true } } },
  [RPC.modes.get]: { threadId: id() },
  [RPC.modes.set]: { threadId: id(), goal: text(false), planMode: bool(false), sketchMode: bool(false) },
  [RPC.delivery.create]: {
    repo: text(false),
    requestId: id(),
    goal: text(),
    acceptance: strings(false),
    checks: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        required: true,
        additionalProperties: true,
        properties: {
          name: text(),
          command: text(),
          timeoutMs: number(false),
        },
      },
    },
    title: text(false),
    concurrency: number(false),
    targetRef: text(false),
    baseArtifact: text(false),
    dependencyPolicy: vocabularyEnum(DEPENDENCY_POLICY_VALUES, 'DEPENDENCY_POLICY_VALUES', 'DependencyPolicy', false),
    allowedPaths: strings(false),
    forbiddenPaths: strings(false),
    budget: {
      type: 'object',
      required: false,
      additionalProperties: false,
      properties: {
        maxSteps: number(false),
        maxToolCalls: number(false),
        maxOutputTokens: number(false),
        timeoutMs: number(false),
      },
    },
    evidence: { type: 'array', required: false, items: { type: 'object', required: true } },
    keepOnFailure: bool(false),
  },
  [RPC.delivery.list]: { repo: text(false) },
  [RPC.delivery.get]: { repo: text(false), id: id() },
  [RPC.delivery.propose]: { repo: text(false), id: id() },
  [RPC.delivery.criteria]: { repo: text(false), id: id(), acceptance: strings(false) },
  [RPC.delivery.plan]: { repo: text(false), id: id(), tasks: { type: 'array', required: true, items: { type: 'object', required: true } }, planVersion: number(), acceptance: strings(false) },
  [RPC.delivery.applyDraft]: { repo: text(false), id: id() },
  [RPC.delivery.updateBase]: { repo: text(false), id: id() },
  [RPC.delivery.start]: { repo: text(false), id: id(), planVersion: number() },
  [RPC.delivery.pause]: { repo: text(false), id: id() },
  [RPC.delivery.stop]: { repo: text(false), id: id() },
  [RPC.delivery.cancelTask]: { repo: text(false), id: id(), taskId: id() },
  [RPC.delivery.integrate]: { repo: text(false), id: id() },
  [RPC.delivery.accept]: { repo: text(false), id: id(), commit: text() },
  [RPC.delivery.resolveFinding]: {
    repo: text(false),
    id: id(),
    taskId: id(),
    findingId: id(),
    resolution: vocabularyEnum(FINDING_RESOLUTION_VALUES, 'FINDING_RESOLUTION_VALUES', 'FindingResolution'),
    reason: text(),
  },
  [RPC.delivery.inspect]: { repo: text(false), id: id(), taskId: id() },
  [RPC.delivery.archive]: { repo: text(false), id: id(), discard: bool() },
  [RPC.delivery.log]: { repo: text(false), id: id(), evidenceId: id() },
  [RPC.delivery.conversation]: { repo: text(false), id: id(), taskId: id(), attemptId: id() },
  [RPC.delivery.report]: { repo: text(false), id: id() },

  // ---- 服务端 handler 消费点收紧（2026-12-14 批次）----
  // 依据：各域模块 handler 实际读取的 params 字段（消费点即契约）。显式登记「无入参」方法
  //（agents.list 等 27 个）为空 schema 是**有意为之**：它们与「漏登记」必须可区分——
  // 门禁据此能发现「新方法忘了声明 schema」；字段级约束按 handler 语义收，未知字段仍兼容。
  // 依据：各域模块 handler 实际读取的 params 字段（消费点即契约）。可选/宽松沿用 handler
  // 的实际语义：缺省放行、未知字段仍兼容（additionalProperties 缺省 true）。
  [RPC.agents.list]: {},
  [RPC.approval.pending]: {},
  [RPC.approval.tiers]: {},
  [RPC.audit.query]: {
    since: text(false),
    until: text(false),
    type: text(false),
    session: id(false),
    actor: text(false),
    limit: number(false),
  },
  [RPC.automations.create]: {
    name: text(),
    prompt: text(),
    intervalMinutes: number(),
    enabled: bool(false),
  },
  [RPC.automations.list]: {},
  [RPC.bundle.pack]: {
    id: id(false),
    profile: { type: 'object', required: false },
    keyFile: text(false),
  },
  [RPC.changes.comments.list]: {},
  [RPC.config.get]: {},
  [RPC.config.update]: {
    // 逐键按**服务端真实消费类型**声明（`ServerConfigStore.update` → 内核 `configFieldSpecs`）：
    //  · 枚举：值表在 contracts `ConfigEnums`（镜像内核 ENUM_VALUES，判据对照机检）；
    //  · 数字 / 布尔：NUMBER_FIELDS / BOOLEAN_FIELDS；
    //  · 字符串：STRING_FIELDS；
    //  · 对象段：SECTION_REPLACE_KEYS + permission / providerKeys（整段替换语义）。
    // 全部 nullable：`null` = 显式删除该键（`ServerConfigStore` 的 cleared 分支），设置页「清空」依赖它。
    // 此前整表一律按 object 声明，把 maxSteps/baseUrl/approval 等标量键全部误判 ⇒ AppServer 边界 -32602。
    modelAdapter: clearableEnum('modelAdapter'),
    model: clearable(text(false)),
    baseUrl: clearable(text(false)),
    apiKey: clearable(text(false)),
    providerKeys: clearableSection(),
    storageAdapter: clearableEnum('storageAdapter'),
    storageDir: clearable(text(false)),
    approval: clearableEnum('approval'),
    reasoning: clearableEnum('reasoning'),
    sandbox: clearableEnum('sandbox'),
    escalation: clearableEnum('escalation'),
    elevatedSandbox: clearableEnum('elevatedSandbox'),
    maxSteps: clearable(number(false)),
    permission: clearableSection(),
    costBudgetUsd: clearable(number(false)),
    costBudgetSoftRatio: clearable(number(false)),
    costBudgetOnExceed: clearableEnum('costBudgetOnExceed'),
    modelCircuitBreaker: clearable(bool(false)),
    modelCircuitBreakerThreshold: clearable(number(false)),
    modelCircuitBreakerOpenMs: clearable(number(false)),
    longTermMemoryEncryption: clearable(bool(false)),
    longTermMemoryGovernance: clearable(bool(false)),
    longTermMemoryKeyFile: clearable(text(false)),
    // SECTION_REPLACE_KEYS：检索供给 / 语义召回 / 上下文策略 / 读缓存 / 能力防火墙 /
    // 模型路由 / 技能段 / 进化闭环 / 决策引擎 / 校准自主性 / 角色门禁。
    retrievalContext: clearableSection(),
    semanticRecall: clearableSection(),
    contextPolicy: clearableSection(),
    toolCache: clearableSection(),
    capflow: clearableSection(),
    modelRouter: clearableSection(),
    skills: clearableSection(),
    evolutionRlvr: clearableSection(),
    decisionEngine: clearableSection(),
    calibratedAutonomy: clearableSection(),
    rbac: clearableSection(),
    locale: clearableEnum('locale'),
    chatMode: clearableEnum('chatMode'),
    autoApprove: bool(false),
    // 特殊动作（不落盘，消费后即弃）：单厂商 Key 原子合并/清除 + 一键启用厂商。
    setProviderKey: {
      type: 'object',
      required: false,
      additionalProperties: false,
      properties: { vendor: text(), key: text(false) },
    },
    enableProvider: text(false),
    // 模板化接入配置（不新增 RPC：经 config.update 特殊动作消费后即弃）：
    //  addProviderConfig 用一个对象同时带实例字段与 Key；deleteProviderConfig 按 id 移除实例。
    addProviderConfig: {
      type: 'object',
      required: false,
      additionalProperties: false,
      properties: {
        id: text(),
        label: text(),
        templateId: text(),
        adapter: text(),
        baseUrl: text(),
        needsKey: bool(),
        key: text(false),
      },
    },
    deleteProviderConfig: text(false),
  },
  [RPC.context.handoff.clear]: {},
  [RPC.daemon.status]: {},
  [RPC.governance.history]: {},
  [RPC.graph.list]: {},
  [RPC.kernel.health]: {},
  [RPC.memory.add]: {
    text: text(),
    topic: text(false),
    importance: number(false),
  },
  [RPC.memory.update]: {
    id: id(),
    text: text(false),
    topic: text(false),
    importance: number(false),
  },
  [RPC.memory.facts]: {},
  [RPC.memory.list]: {},
  [RPC.model.adapters]: {},
  [RPC.model.catalog]: {},
  [RPC.model.pricing]: {},
  [RPC.plugins.list]: {},
  [RPC.plugins.reload]: {},
  [RPC.profile.active]: {},
  [RPC.profile.list]: {},
  [RPC.question.pending]: {},
  [RPC.quota.get]: {},
  [RPC.quota.set]: { dailyTokens: number(false) },
  [RPC.rpc.list]: {},
  [RPC.skills.apply]: {
    name: text(),
    description: text(),
    instructions: text(),
    tags: strings(false),
  },
  [RPC.skills.diff]: {
    name: text(),
    description: text(),
    instructions: text(),
    tags: strings(false),
  },
  [RPC.skills.list]: {},
  [RPC.trace.read]: {
    sessionId: id(),
    kind: text(false),
    limit: number(false),
  },
  [RPC.usage.stats]: {},
  [RPC.vault.list]: {},
  // ---- 影响分析域（REQ-20261216-001）----
  [RPC.impact.analyze]: {
    repo: text(false),
    requestId: id(),
    base: text(),
    head: text(false),
    orderId: id(false),
    planVersion: number(false),
  },
  [RPC.impact.get]: { repo: text(false), id: id() },
  [RPC.impact.list]: { repo: text(false), limit: number(false) },
  [RPC.impact.dismiss]: { repo: text(false), id: id(), findingId: id(), reason: text(), reportHash: text() },
  // ---- 持久化操作资源（W6）----
  [RPC.operations.start]: { kind: text(), input: { type: 'object', required: true }, idempotencyKey: text(false) },
  [RPC.operations.get]: { id: id() },
  [RPC.operations.list]: { sessionId: text(false), state: text(false), limit: number(false), cursor: text(false) },
  [RPC.operations.cancel]: { id: id(), expectedVersion: number(false) },
  [RPC.operations.retry]: { id: id() },
  [RPC.operations.events]: { id: id(), after: number(false), limit: number(false) },
  [RPC.workspace.list]: {},
};

/** 合并类型：冲突降级 unknown。 */
function mergeType(left: FieldType | undefined, right: FieldType): FieldType {
  if (left === undefined || left === right) return right;
  return 'unknown';
}

/** 从值文本首 token 保守推断类型。 */
function inferType(value: string): FieldType {
  const text = value.trim();
  if (/^['"`]/u.test(text)) return 'string';
  if (/^-?\d+(?:\.\d+)?$/u.test(text)) return 'number';
  if (/^(?:true|false)$/u.test(text)) return 'boolean';
  if (text.startsWith('[')) return 'array';
  if (text.startsWith('{')) return 'object';
  return 'unknown';
}

/**
 * 解析从 `{` 开始的对象字面量，取顶层字段。
 * @param text 源文本
 * @param start `{` 的下标
 * @returns 字段表与结束下标
 */
function parseObject(text: string, start: number): { schema: Schema; end: number } {
  const schema: Schema = {};
  let index = start + 1;
  let depth = 0;
  let quote = '';
  let fieldStart = index;
  let expectKey = true;
  const flush = (end: number): void => {
    const segment = text.slice(fieldStart, end).trim();
    fieldStart = end + 1;
    if (segment === '' || segment.startsWith('...')) return;
    const colon = segment.indexOf(':');
    if (colon === -1) {
      const name = /^[A-Za-z_$][\w$]*$/u.exec(segment)?.[0];
      if (name !== undefined) schema[name] = mergeType(schema[name], 'unknown');
      return;
    }
    const rawName = segment.slice(0, colon).trim();
    const name =
      /^['"]([^'"]+)['"]$/u.exec(rawName)?.[1] ??
      /^[A-Za-z_$][\w$]*$/u.exec(rawName)?.[0];
    if (name === undefined) return;
    schema[name] = mergeType(schema[name], inferType(segment.slice(colon + 1)));
  };
  while (index < text.length) {
    const char = text[index]!;
    const next = text[index + 1] ?? '';
    if (quote !== '') {
      if (char === '\\') index += 1;
      else if (char === quote) quote = '';
      index += 1;
      continue;
    }
    if (char === '/' && next === '/') {
      const nl = text.indexOf('\n', index);
      index = nl === -1 ? text.length : nl + 1;
      continue;
    }
    if (char === '/' && next === '*') {
      const close = text.indexOf('*/', index + 2);
      index = close === -1 ? text.length : close + 2;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      index += 1;
      continue;
    }
    if (char === '{' || char === '[' || char === '(') {
      depth += 1;
      index += 1;
      continue;
    }
    if (char === '}' || char === ']' || char === ')') {
      if (depth === 0 && char === '}') {
        flush(index);
        return { schema, end: index + 1 };
      }
      depth -= 1;
      index += 1;
      continue;
    }
    if (char === ',' && depth === 0) {
      flush(index);
      expectKey = true;
      index += 1;
      continue;
    }
    if (expectKey) expectKey = false;
    index += 1;
  }
  flush(text.length);
  return { schema, end: text.length };
}

/** 扫描一个文件，填充 method → schema。 */
function scanFile(file: string, schemas: Map<string, Schema>): void {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return;
  }
  // 方法名两种写法都收：字面量（历史）与 `RPC.<domain>.<method>` 常量引用（当前）。
  // RPC 常量的嵌套路径与方法名同构（`RPC.changes.comments.list` → `changes.comments.list`），
  // 所以直接取点分路径即可，不需要再读生成物做映射。
  const call = /\.rpc\s*(?:<[^>]*>)?\s*\(\s*(?:'([^']+)'|RPC\.([A-Za-z0-9_.]+))/gu;
  let match: RegExpExecArray | null;
  while ((match = call.exec(text)) !== null) {
    const method = match[1] ?? match[2]!;
    const schema = schemas.get(method) ?? {};
    const rest = text.slice(match.index + match[0].length);
    const firstBrace = rest.indexOf('{');
    if (firstBrace === -1) {
      schemas.set(method, schema);
      continue;
    }
    // 只接受「参数位置紧邻的对象/条件分支」：中间若出现 `)`，说明第二参不是字面量对象。
    const before = rest.slice(0, firstBrace);
    if (before.includes(')')) {
      schemas.set(method, schema);
      continue;
    }
    let cursor = firstBrace;
    while (cursor !== -1 && cursor < rest.length) {
      const parsed = parseObject(rest, cursor);
      Object.assign(schema, parsed.schema);
      // 条件分支：继续找下一个 `{`（同一参数表达式内）。
      const nextBrace = rest.indexOf('{', parsed.end);
      const nextClose = rest.indexOf(')', parsed.end);
      if (nextBrace === -1 || (nextClose !== -1 && nextClose < nextBrace)) break;
      cursor = nextBrace;
    }
    schemas.set(method, schema);
  }
}

const schemas = new Map<string, Schema>();
const files = [
  ...readdirSync(API_DIR)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => join(API_DIR, name)),
  ...EXTRA,
];
for (const file of files) scanFile(file, schemas);

const missing = RPC_METHODS.filter((method) => !schemas.has(method));
for (const method of missing) schemas.set(method, {});

const COLLAB_SCHEMAS = new Map<string, Record<string, FieldOverride>>(CollaborationRpcMethods.all().map((definition) => {
  const rows: Record<string, FieldOverride> = {};
  for (const field of CollaborationCommandValidator.fieldsOf(definition.method)) {
    const base: FieldOverride = field.rule === 'boolean' ? bool(field.required)
      : ['integer', 'nonnegative'].includes(field.rule) ? number(field.required)
        : ['strings', 'tasks', 'checks', 'directories', 'repairSourceList'].includes(field.rule) ? { type: 'array', required: field.required, items: { type: field.rule === 'strings' ? 'string' : 'object', required: false } }
          : field.rule === 'readFiles' ? { type: 'object', required: field.required, additionalProperties: true }
              : field.rule === 'role' ? { type: 'string', required: field.required, enum: ['admin', 'developer', 'reviewer', 'observer', 'budget'] }
              : { type: 'string', required: field.required };
    rows[field.name] = base;
  }
  return [definition.method, rows];
}));
const mergedSchemaOf = (method: string): Readonly<Record<string, FieldOverride>> => {
  const collaboration = COLLAB_SCHEMAS.get(method);
  const schema: Record<string, FieldOverride> = collaboration !== undefined ? { ...collaboration } : Object.fromEntries(
    Object.entries(schemas.get(method) ?? {}).map(([name, type]) => [name, { type }]),
  );
  Object.assign(schema, OVERRIDES[method] ?? {});
  return schema;
};
const allFields = RPC_METHODS.flatMap((method) => Object.values(mergedSchemaOf(method)));
const typedFields = allFields.filter((field) => field.type !== 'unknown').length;
const requiredFields = allFields.filter((field) => field.required === true).length;
const typedMethods = RPC_METHODS.filter((method) => Object.keys(mergedSchemaOf(method)).length > 0).length;

/** 需要 import 的枚举值表常量（按 contracts 模块分组，只收集实际用到的）。 */
const usedEnumConsts = new Map<EnumModule, Set<string>>();
const useEnumConst = (module: EnumModule, name: string): void => {
  const bucket = usedEnumConsts.get(module) ?? new Set<string>();
  bucket.add(name);
  usedEnumConsts.set(module, bucket);
};

/**
 * 序列化单个字段：带 `enumConst` 的枚举渲染成**常量引用**（`enum: MODEL_ADAPTER_VALUES`），
 * 其余字段按 JSON 字面量输出——值表只在 contracts（`ConfigEnums.ts` / `Vocabulary.ts`）声明一次。
 */
const fieldLiteral = (field: FieldOverride): string => {
  if (field.enumConst === undefined) return JSON.stringify(field);
  useEnumConst(field.enumModule ?? 'ConfigEnums.ts', field.enumConst);
  const rest: Record<string, unknown> = { ...field };
  delete rest['enum'];
  delete rest['enumType'];
  delete rest['enumConst'];
  delete rest['enumModule'];
  const head = Object.keys(rest).length === 0 ? '' : JSON.stringify(rest).slice(0, -1) + ',';
  return `${head}"enum": ${field.enumConst}}`;
};

const rows = RPC_METHODS.map((method) => {
  const schema = mergedSchemaOf(method);
  const fields = Object.entries(schema)
    .map(([name, field]) => `    ${JSON.stringify(name)}: ${fieldLiteral(field)},`)
    .join('\n');
  return `  '${method}': {\n${fields}\n  },`;
}).join('\n');

writeFileSync(
  join(ROOT, 'packages', 'contracts', 'src', 'RpcParams.ts'),
  `// 由 scripts/GenerateRpcParams.ts 生成，勿手改。
// 重新生成：node scripts/GenerateRpcParams.ts
import type { RpcMethod } from './RpcMethods.ts';
${[...usedEnumConsts.entries()]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([module, names]) => `import { ${[...names].sort().join(', ')} } from './${module}';\n`)
  .join('')}
/** 参数字段类型（unknown = 已知字段名但类型无法从字面量推断，不校验）。 */
export type RpcParamFieldType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'unknown';

/** 单个字段 schema。 */
export interface RpcParamField {
  readonly type: RpcParamFieldType;
  readonly required?: boolean;
  readonly enum?: readonly (string | number | boolean)[];
  readonly format?: 'path' | 'id' | 'id-or-empty' | 'iso-time' | 'sha256' | 'url';
  readonly items?: RpcParamField;
  readonly properties?: Readonly<Record<string, RpcParamField>>;
  readonly additionalProperties?: boolean;
  /** 允许显式 null（清除语义：config.update 的「留空 = 删键」）。 */
  readonly nullable?: boolean;
}

/** 方法 → 参数字段表；空对象表示该方法的入参尚未声明（只校验 params 是对象）。 */
export const RPC_PARAM_SCHEMAS: Readonly<
  Record<RpcMethod, Readonly<Record<string, RpcParamField>>>
> = {
${rows}
};
`,
  'utf8',
);

process.stdout.write(
  `RpcParams: ${String(RPC_METHODS.length)} 方法 / ${String(typedMethods)} 个有类型字段 / ${String(typedFields)} 个已推断字段 / ${String(requiredFields)} 个必填字段 / ${String(missing.length)} 个空 schema\n`,
);

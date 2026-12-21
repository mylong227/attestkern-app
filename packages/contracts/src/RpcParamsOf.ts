// 由 scripts/GenerateRpcClient.ts 生成，勿手改。
// 重新生成：node scripts/GenerateRpcClient.ts
import type { AppLocale, ApprovalMode, BudgetOnExceed, ChatMode, ElevatedSandboxProfile, EscalationMode, ModelAdapterId, ReasoningEffort, SandboxProfile, StorageAdapterId } from './ConfigEnums.ts';
import type { DependencyPolicy, FindingResolution } from './Vocabulary.ts';

/**
 * 方法入参映射（窄化自 RPC_PARAM_SCHEMAS + 服务端 handler 消费点）。
 * 空对象 schema 的方法参数为 `Record<string, never>`（调用处传 `{}`）；
 * 收紧域方法给出**真实字段形状**——前端传错字段名/类型时 tsc 直接红。
 * 枚举字段引用 contracts（`ConfigEnums` / `Vocabulary`）的派生类型，值表不在本文件展开。
 */
export interface RpcParamsOf {
  'agents.list': Record<string, never>;
  'approval.pending': Record<string, never>;
  'approval.respond': {
    requestId: string;
    decision: string;
  };
  'approval.tiers': Record<string, never>;
  'attach.read': {
    paths: string[];
  };
  'audit.query': {
    since?: string;
    until?: string;
    type?: string;
    session?: string;
    actor?: string;
    limit?: number;
  };
  'automations.create': {
    name: string;
    prompt: string;
    intervalMinutes: number;
    enabled?: boolean;
  };
  'automations.delete': {
    id: string;
  };
  'automations.list': Record<string, never>;
  'automations.run': {
    id: string;
  };
  'automations.setEnabled': {
    id: string;
    enabled: boolean;
  };
  'bundle.pack': {
    id?: string;
    profile?: Record<string, unknown>;
    keyFile?: string;
  };
  'bundle.unpack': {
    zipPath: string;
  };
  'changes.comments.add': {
    path: string;
    side: string;
    line: number;
    text: string;
  };
  'changes.comments.delete': {
    id: string;
  };
  'changes.comments.list': Record<string, never>;
  'changes.list': {
    path: string;
  };
  'changes.revertFile': {
    path: string;
  };
  'changes.revertHunk': {
    path: string;
    hunk: string;
  };
  'changes.stageFile': {
    path: string;
  };
  'changes.stageHunk': {
    path: string;
    hunk: string;
    isNew?: boolean;
  };
  'checkpoint.create': {
    sessionId: string;
    label: string;
  };
  'checkpoint.list': {
    sessionId: string;
  };
  'checkpoint.rollback': {
    sessionId: string;
    label?: string;
  };
  'collaboration.budget.configure': Record<string, never>;
  'collaboration.budget.estimate': Record<string, never>;
  'collaboration.budget.reconcile': Record<string, never>;
  'collaboration.github.connect': Record<string, never>;
  'collaboration.github.disconnect': Record<string, never>;
  'collaboration.member.invite': Record<string, never>;
  'collaboration.member.revoke': Record<string, never>;
  'collaboration.order.accept': Record<string, never>;
  'collaboration.order.archive': Record<string, never>;
  'collaboration.order.create': Record<string, never>;
  'collaboration.order.inspect': Record<string, never>;
  'collaboration.order.integrate': Record<string, never>;
  'collaboration.order.pause': Record<string, never>;
  'collaboration.order.plan': Record<string, never>;
  'collaboration.order.start': Record<string, never>;
  'collaboration.order.stop': Record<string, never>;
  'collaboration.organization.create': Record<string, never>;
  'collaboration.organization.delete': Record<string, never>;
  'collaboration.organization.rename': Record<string, never>;
  'collaboration.organization.transfer': Record<string, never>;
  'collaboration.pr.merge': Record<string, never>;
  'collaboration.pr.preview': Record<string, never>;
  'collaboration.pr.publish': Record<string, never>;
  'collaboration.pr.sync': Record<string, never>;
  'collaboration.repair.trigger': Record<string, never>;
  'collaboration.repository.add': Record<string, never>;
  'collaboration.repository.deactivate': Record<string, never>;
  'collaboration.repository.update': Record<string, never>;
  'collaboration.snapshot': Record<string, never>;
  'collaboration.team.start': Record<string, never>;
  'collaboration.team.stop': Record<string, never>;
  'collaboration.webhook.configure': Record<string, never>;
  'collaboration.webhook.disable': Record<string, never>;
  'config.get': Record<string, never>;
  'config.update': {
    modelAdapter?: ModelAdapterId | null;
    model?: string | null;
    baseUrl?: string | null;
    apiKey?: string | null;
    providerKeys?: Record<string, unknown> | null;
    storageAdapter?: StorageAdapterId | null;
    storageDir?: string | null;
    approval?: ApprovalMode | null;
    reasoning?: ReasoningEffort | null;
    sandbox?: SandboxProfile | null;
    escalation?: EscalationMode | null;
    elevatedSandbox?: ElevatedSandboxProfile | null;
    maxSteps?: number | null;
    permission?: Record<string, unknown> | null;
    costBudgetUsd?: number | null;
    costBudgetSoftRatio?: number | null;
    costBudgetOnExceed?: BudgetOnExceed | null;
    modelCircuitBreaker?: boolean | null;
    modelCircuitBreakerThreshold?: number | null;
    modelCircuitBreakerOpenMs?: number | null;
    longTermMemoryEncryption?: boolean | null;
    longTermMemoryGovernance?: boolean | null;
    longTermMemoryKeyFile?: string | null;
    retrievalContext?: Record<string, unknown> | null;
    semanticRecall?: Record<string, unknown> | null;
    contextPolicy?: Record<string, unknown> | null;
    toolCache?: Record<string, unknown> | null;
    capflow?: Record<string, unknown> | null;
    modelRouter?: Record<string, unknown> | null;
    skills?: Record<string, unknown> | null;
    evolutionRlvr?: Record<string, unknown> | null;
    decisionEngine?: Record<string, unknown> | null;
    calibratedAutonomy?: Record<string, unknown> | null;
    rbac?: Record<string, unknown> | null;
    locale?: AppLocale | null;
    chatMode?: ChatMode | null;
    autoApprove?: boolean;
    setProviderKey?: Record<string, unknown>;
    enableProvider?: string;
    addProviderConfig?: Record<string, unknown>;
    deleteProviderConfig?: string;
  };
  'context.compact': {
    threadId: string;
    confirm?: boolean;
  };
  'context.handoff.add': {
    text: string;
    tags?: string[];
  };
  'context.handoff.clear': Record<string, never>;
  'context.studio': {
    threadId: string;
  };
  'context.usage': {
    threadId: string;
  };
  'daemon.status': Record<string, never>;
  'decision.configure': {
    enabled: boolean;
    confirm?: boolean;
  };
  'decision.detail': {
    threadId: string;
    recordId: string;
  };
  'decision.export': {
    threadId: string;
    confirm?: boolean;
  };
  'decision.session': {
    threadId: string;
  };
  'delivery.accept': {
    repo?: string;
    id: string;
    commit: string;
  };
  'delivery.applyDraft': {
    repo?: string;
    id: string;
  };
  'delivery.archive': {
    repo?: string;
    id: string;
    discard: boolean;
  };
  'delivery.cancelTask': {
    repo?: string;
    id: string;
    taskId: string;
  };
  'delivery.collaboration': {
    op: string;
    repo?: string;
  };
  'delivery.conversation': {
    repo?: string;
    id: string;
    taskId: string;
    attemptId: string;
  };
  'delivery.create': {
    repo?: string;
    requestId: string;
    goal: string;
    acceptance?: string[];
    checks: unknown[];
    title?: string;
    concurrency?: number;
    targetRef?: string;
    baseArtifact?: string;
    dependencyPolicy?: DependencyPolicy;
    allowedPaths?: string[];
    forbiddenPaths?: string[];
    budget?: Record<string, unknown>;
    evidence?: unknown[];
    keepOnFailure?: boolean;
  };
  'delivery.criteria': {
    repo?: string;
    id: string;
    acceptance?: string[];
  };
  'delivery.get': {
    repo?: string;
    id: string;
  };
  'delivery.inspect': {
    repo?: string;
    id: string;
    taskId: string;
  };
  'delivery.integrate': {
    repo?: string;
    id: string;
  };
  'delivery.list': {
    repo?: string;
  };
  'delivery.log': {
    repo?: string;
    id: string;
    evidenceId: string;
  };
  'delivery.pause': {
    repo?: string;
    id: string;
  };
  'delivery.plan': {
    repo?: string;
    id: string;
    tasks: unknown[];
    planVersion: number;
    acceptance?: string[];
  };
  'delivery.propose': {
    repo?: string;
    id: string;
  };
  'delivery.report': {
    repo?: string;
    id: string;
  };
  'delivery.resolveFinding': {
    repo?: string;
    id: string;
    taskId: string;
    findingId: string;
    resolution: FindingResolution;
    reason: string;
  };
  'delivery.start': {
    repo?: string;
    id: string;
    planVersion: number;
  };
  'delivery.stop': {
    repo?: string;
    id: string;
  };
  'delivery.updateBase': {
    repo?: string;
    id: string;
  };
  'doctor.report': {
    workspaceRoot: string;
  };
  'fleet.applyPatch': {
    path: string;
    confirm?: boolean;
  };
  'fleet.cancel': {
    callId: string;
  };
  'fleet.list': {
    threadId: string;
  };
  'fleet.patch': {
    path: string;
  };
  'fs.browse': {
    path?: string;
    includeFiles?: boolean;
  };
  'fs.exists': {
    path: string;
  };
  'fs.list': {
    depth?: number;
  };
  'fs.mkdir': {
    parent: string;
    name: string;
  };
  'fs.read': {
    path: string;
  };
  'governance.history': Record<string, never>;
  'graph.delete': {
    id: string;
  };
  'graph.get': {
    id: string;
  };
  'graph.list': Record<string, never>;
  'graph.resume': {
    runId: string;
  };
  'graph.run': {
    id?: string;
    def?: Record<string, unknown>;
  };
  'graph.save': {
    def: Record<string, unknown>;
  };
  'graph.status': {
    runId: string;
  };
  'impact.analyze': {
    repo?: string;
    requestId: string;
    base: string;
    head?: string;
    orderId?: string;
    planVersion?: number;
  };
  'impact.dismiss': {
    repo?: string;
    id: string;
    findingId: string;
    reason: string;
    reportHash: string;
  };
  'impact.get': {
    repo?: string;
    id: string;
  };
  'impact.list': {
    repo?: string;
    limit?: number;
  };
  'kernel.health': Record<string, never>;
  'memory.add': {
    text: string;
    topic?: string;
    importance?: number;
  };
  'memory.delete': {
    id: string;
  };
  'memory.facts': Record<string, never>;
  'memory.list': Record<string, never>;
  'memory.search': {
    query: string;
    limit?: number;
  };
  'memory.update': {
    id: string;
    text?: string;
    topic?: string;
    importance?: number;
  };
  'model.adapters': Record<string, never>;
  'model.catalog': Record<string, never>;
  'model.pricing': Record<string, never>;
  'model.probe': {
    provider: string;
  };
  'modes.get': {
    threadId: string;
  };
  'modes.set': {
    threadId: string;
    goal?: string;
    planMode?: boolean;
    sketchMode?: boolean;
  };
  'operations.cancel': {
    id: string;
    expectedVersion?: number;
  };
  'operations.events': {
    id: string;
    after?: number;
    limit?: number;
  };
  'operations.get': {
    id: string;
  };
  'operations.list': {
    sessionId?: string;
    state?: string;
    limit?: number;
    cursor?: string;
  };
  'operations.retry': {
    id: string;
  };
  'operations.start': {
    kind: string;
    input: Record<string, unknown>;
    idempotencyKey?: string;
  };
  'plugins.install': {
    name: string;
  };
  'plugins.list': Record<string, never>;
  'plugins.reload': Record<string, never>;
  'plugins.remove': {
    name: string;
  };
  'plugins.search': {
    query: string;
  };
  'profile.active': Record<string, never>;
  'profile.apply': {
    id: string;
  };
  'profile.delete': {
    id: string;
  };
  'profile.list': Record<string, never>;
  'profile.save': {
    profile: Record<string, unknown>;
  };
  'proof.build': {
    threadId: string;
    turnIndex: number;
  };
  'proof.export': {
    threadId: string;
    turnIndex: number;
  };
  'proof.turns': {
    threadId: string;
  };
  'proof.verify': {
    bundle: Record<string, unknown>;
  };
  'question.pending': Record<string, never>;
  'question.respond': {
    requestId: string;
    answers: unknown[];
  };
  'quota.get': Record<string, never>;
  'quota.set': {
    dailyTokens?: number;
  };
  'rpc.list': Record<string, never>;
  'search.all': {
    query: string;
    limit?: number;
  };
  'sessions.archive': {
    sessionId: string;
    archived: boolean;
  };
  'sessions.delete': {
    sessionId: string;
  };
  'sessions.fork': {
    sessionId: string;
  };
  'sessions.list': {
    includeArchived?: boolean;
    includeMock?: boolean;
    workspace?: string;
  };
  'sessions.rename': {
    sessionId: string;
    title: string;
  };
  'sessions.reorder': {
    ids: string[];
  };
  'sessions.setPinned': {
    sessionId: string;
    pinned: boolean;
  };
  'sessions.setWorkspace': {
    sessionId: string;
    workspace: string;
  };
  'skills.apply': {
    name: string;
    description: string;
    instructions: string;
    tags?: string[];
  };
  'skills.delete': {
    name: string;
  };
  'skills.diff': {
    name: string;
    description: string;
    instructions: string;
    tags?: string[];
  };
  'skills.get': {
    name: string;
  };
  'skills.list': Record<string, never>;
  'threads.continue': {
    threadId: string;
    prompt: string;
  };
  'threads.create': {
    prompt: string;
    threadId?: string;
  };
  'threads.fork': {
    threadId: string;
  };
  'threads.get': {
    threadId: string;
    limit?: number;
    before?: string;
  };
  'threads.rewind': {
    threadId: string;
    keepEventId: string;
  };
  'trace.read': {
    sessionId: string;
    kind?: string;
    limit?: number;
  };
  'turns.abort': {
    threadId?: string;
  };
  'turns.interject': {
    threadId: string;
    prompt: string;
    images?: unknown[];
    files?: unknown[];
  };
  'turns.run': {
    threadId?: string;
    prompt: string;
    images?: unknown[];
    files?: unknown[];
  };
  'turns.steer': {
    threadId: string;
    text: string;
    images?: unknown[];
    files?: unknown[];
  };
  'usage.stats': Record<string, never>;
  'vault.delete': {
    name: string;
  };
  'vault.list': Record<string, never>;
  'vault.set': {
    name: string;
    secret: string;
  };
  'workspace.add': {
    path: string;
  };
  'workspace.list': Record<string, never>;
  'workspace.remove': {
    path: string;
  };
  'workspace.switch': {
    path: string;
  };
}

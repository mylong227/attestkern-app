import { jsonRpc } from '../../../host/kernel/runtime.ts';
import { AttestHome, log } from '../../../host/kernel/util.ts';
import { DeliveryService } from '../services/delivery/DeliveryService.ts';
import { DeliveryModel } from '../services/delivery/DeliveryModel.ts';
import { DeliveryToolEnvironment } from '../services/delivery/DeliveryToolEnvironment.ts';
import type { DeliveryRuntimeFactory } from '../services/delivery/DeliveryRuntimeFactory.ts';
import { AppText } from '../../i18n/AppText.ts';
import { join, resolve } from 'node:path';
import { ContextWindowCatalog } from '../../../host/kernel/context.ts';
import { SubagentTree } from '../../../host/kernel/core.ts';
import type { ResolvedConfig, SubagentTreePort, SessionEvent } from '../../../host/kernel/contracts.ts';
import { ConfigFactory } from '../../../host/kernel/config.ts';
import type { DecisionEngine } from '../../../host/kernel/contracts.ts';
import { DecisionEngineResolver } from '../../../host/extensions/kernel/config/DecisionEngineResolver.ts';
import { SandboxManager, type SandboxProfile } from '../../../host/kernel/adapters-sandbox.ts';
import { BUILTIN_APPROVAL_RULES, RuleApproval } from '../../../host/kernel/adapters-approval.ts';
import { ConfigRebase } from '../../../host/kernel/config.ts';
import type { PluginManager } from '../../../host/kernel/plugin.ts';
import type { PluginProfile, ApplyProfileResult } from '../../../host/kernel/plugin.ts';
import type { AppServerOptions } from './AppServerState.ts';
import { GraphRunRegistry } from './GraphRunRegistry.ts';
import { ServerConfigStore } from '../services/ServerConfigStore.ts';
import { FsExplorer } from '../services/FsExplorer.ts';
import { WorkspaceTree } from '../services/WorkspaceTree.ts';
import { SessionArchive } from '../services/session/SessionArchive.ts';
import { SessionContentSearch } from '../services/session/SessionContentSearch.ts';
import { WorkspaceChanges } from '../services/WorkspaceChanges.ts';
import { ModelCatalogService } from '../services/ModelCatalogService.ts';
import { PluginHost } from '../services/PluginHost.ts';
import { ServerEventBridge } from './ServerEventBridge.ts';
import { ImpactService } from '../services/impact/ImpactService.ts';
import { AgentRuntimeHost } from './AgentRuntimeHost.ts';
import { KernelHealthBridge } from '../services/KernelHealthBridge.ts';
import { KernelContextViewBuilder } from '../services/context/KernelContextViewBuilder.ts';
import { ApprovalTierCatalog } from '../services/ApprovalTierCatalog.ts';
import { AgentCatalogService } from '../services/AgentCatalogService.ts';
import { ContextUsageService } from '../services/ContextUsageService.ts';
import { SessionWorkspaceAssigner } from '../services/session/SessionWorkspaceAssigner.ts';
import { QuotaService } from '../services/QuotaService.ts';
import { QuotaStore } from '../services/QuotaStore.ts';
import { SessionModeStore } from '../services/session/SessionModeStore.ts';
import { TurnDirectiveComposer } from '../services/TurnDirectiveComposer.ts';
import { WorkspaceSearchService } from '../services/WorkspaceSearchService.ts';
import { NativeResearchFs } from '../services/NativeResearchFs.ts';
import { WorkspaceContentSearch } from '../services/WorkspaceContentSearch.ts';
import { SessionTraceService } from '../services/session/SessionTraceService.ts';
import { RepoPathGuard } from '../services/RepoPathGuard.ts';
import { DiffReview } from '../services/DiffReview.ts';
import { DiffCommentStore } from '../services/DiffCommentStore.ts';
import { SessionCheckpoints } from '../services/session/SessionCheckpoints.ts';
import { SessionRewindService } from '../services/session/SessionRewindService.ts';
import { FleetRegistry } from '../services/fleet/FleetRegistry.ts';
import { FleetPatchReader } from '../services/fleet/FleetPatchReader.ts';
import { FleetPatchApplier } from '../services/fleet/FleetPatchApplier.ts';
import { FleetControlRegistry } from '../services/fleet/FleetControlRegistry.ts';
import { ContextStudioService } from '../services/context/ContextStudioService.ts';
import { ContextCompactionService } from '../services/context/ContextCompactionService.ts';
import { ProofService } from '../services/proof/ProofService.ts';
import { ProofVerifier } from '../services/proof/ProofVerifier.ts';
import { ProofSignerService } from '../services/proof/ProofSignerService.ts';
import { DecisionLedgerService } from '../services/decision/DecisionLedgerService.ts';
import { DecisionSettingsStore } from '../services/decision/DecisionSettingsStore.ts';
import { DecisionSettingsService } from '../services/decision/DecisionSettingsService.ts';
import { TurnOrchestration } from './TurnOrchestration.ts';
import type { ToolDefinition } from '../../../host/kernel/contracts.ts';
import { ENV } from '@attestkern/app-contracts';
import type { WorkspaceOwnership } from '../runtime/WorkspaceOwnership.ts';
import { SessionLeaseManager, type SessionLease } from '../runtime/SessionLeaseManager.ts';
import { AppError } from '../runtime/AppError.ts';
import { StorageRuntime } from '../storage/StorageRuntime.ts';
import { OperationsRepository } from '../operations/OperationsRepository.ts';
import { OperationService } from '../operations/OperationService.ts';
import { SecretProvider } from '../services/security/SecretProvider.ts';
import { ModelCredentialStore } from '../services/ModelCredentialStore.ts';

/**
 * AppServer 共享服务门面 —— 原 6 层继承链（Base/Handlers/Surface/Governance/Observability/Vault）
 * 构造函数里的**全部协作者装配**，按原顺序集中到这一个构造器（逐字节等价搬移，含全部历史注释）。
 *
 * 为什么是「门面 + 服务定位」而不是逐模块构造注入：原实现里协作者之间经**闭包 getter** 互相取值
 * （如 `configStore.onChanged` → `runtime.invalidateAgent()`、`quota` ← `modelCatalog.catalog()`），
 * 且存在刻意的构造顺序。模块化后若把这些闭包摊到各模块，顺序语义会散落；集中装配保住
 * 「顺序即语义」并让依赖关系在一屏内可读。
 *
 * 模块不再接收本门面：ComposeServer 只在构造期把窄依赖视图交给工厂。
 * 本类保留共享协作者与跨域编排（turn/operation），供组合根接线。
 */
export class ServerServices {
  /** 应用自有持久化底座：元数据事务、outbox 与对象存储的唯一入口。 */
  readonly storage: StorageRuntime;
  /** 持久化操作账本：异步意图、状态快照、取消与安全重试。 */
  readonly operations: OperationService;
  /** 持久化底座的关闭状态（可在组合根失败清理阶段安全调用）。 */
  private storageClosed = false;
  private deliveryCache: DeliveryService | undefined;

  public get delivery(): DeliveryService {
    this.deliveryCache ??= new DeliveryService(
      () => this.configStore.workspace(),
      () => this.runtime.graphPorts(),
      (model) => this.deliveryFactory(model),
      (event, params) => this.options.transport.send(jsonRpc.notify(event, params)),
      this.runtimeRootDirectory('deliveries'),
      this.storage.metadata,
      join(this.runtimeRootDirectory('credentials'), 'github-connections.json'),
    );
    return this.deliveryCache;
  }

  public async closeDeliveries(): Promise<void> { await this.deliveryCache?.close(); }

  /** Release credential handles and owned backends after dependent work has settled. */
  public async closeSecrets(): Promise<void> {
    if (this.secretsClosed) return;
    this.secretsClosed = true;
    try {
      const boundary = this.secrets ?? this.handedSecrets;
      if (boundary !== undefined) await boundary.close();
      else await this.options.vault?.close();
    } catch {
      // Errors are sanitized at the SecretProvider boundary; storage cleanup must still complete.
    }
  }
  public async closeOperations(): Promise<void> { await this.operations.close(); }
  public async closeImpact(): Promise<void> { await this.impact.close(); }

  /** Build the shared credential boundary from the host's available OS store and injected Vault. */
  private static managedSecrets(options: AppServerOptions, credentialFile: string): SecretProvider | undefined {
    if (options.modelOverrideEnabled === false) return undefined;
    if (options.managedSecrets !== undefined) return options.managedSecrets;
    return SecretProvider.openHost({
      credentialFile,
      ...(options.vault === undefined ? {} : { vault: options.vault }),
    });
  }

  /** 关闭最后阶段：CHECKPOINT 后关闭 StorageKit；必须在业务服务停止后调用。 */
  public closeStorage(): void {
    if (this.storageClosed) return;
    this.storageClosed = true;
    this.storage.close();
  }

  private deliveryFactory(override?: import('../../../host/kernel/contracts.ts').ModelPort): DeliveryRuntimeFactory {
    const config = this.liveRuntimeConfig();
    const model = override ?? this.modelCatalog.resolveOverride() ?? config.model;
    const approvals = this.runtime.resolveApprovals(config);
    const profile = (this.configStore.fileConfig().sandbox ?? 'policy') as SandboxProfile;
    const decisionEnginePort = this.resolveDecisionEnginePort(config);
    return { model, events: (sessionId) => this.eventsOf(sessionId), execute: async (workspace, sessionId, prompt, signal, environment) => {
      signal.throwIfAborted();
      const scoped = ConfigFactory.build({ ...ConfigRebase.forWorkspace(config, workspace), model: new DeliveryModel(model, signal), storage: config.storage, events: this.events.eventPort(), userResponder: this.events.questionPort(), approvals, sandbox: new SandboxManager(workspace).build(profile), allowWorkspaceSkills: false, ...(approvals.permitsEverything === true || approvals.name === 'auto' ? { riskAcknowledgement: 'unsafe-adapter-combination' as const } : {}), ...(decisionEnginePort === undefined ? {} : { decisionEnginePort }) });
      const handle = await this.runtime.isolated(environment === undefined ? scoped : { ...scoped, tools: new DeliveryToolEnvironment(scoped.tools, environment.variables) });
      const abort = (): void => { handle.agent.cancelCurrentRun('user', sessionId); this.events.cancelSessionRequests(sessionId); };
      signal.addEventListener('abort', abort, { once: true });
      try { signal.throwIfAborted(); return await handle.agent.resume(sessionId, prompt); }
      finally { signal.removeEventListener('abort', abort); this.events.cancelSessionRequests(sessionId); await handle.dispose(); }
    } };
  }

  /** 启动期操作恢复：在存储就绪后、派发任何 RPC 之前运行，只转换遗留状态，不重放副作用。 */
  public recoverOperations(): void {
    if (this.ownership.role === 'owner') this.operations.recover();
  }

  /** 服务端选项（配置、传输、技能、指标、审计、插件目录等；switchWorkspace 会原地替换其中 config）。 */
  readonly options: AppServerOptions;

  // ── 运行态（原 AppServerBase 字段） ────────────────────────────────────────────
  /** 线程 id 自映射（存在性判定用）。 */
  readonly threads = new Map<string, string>();
  /** 正在执行回合的会话 id（runTurn 进入/退出维护）：sessions.list 据此标注真实运行态（非猜测）。 */
  readonly activeTurns = new Set<string>();
  /** 跨进程会话租约句柄（与 activeTurns 一一对应；releaseSession 统一释放）。 */
  private readonly sessionLeaseHandles = new Map<string, SessionLease>();
  /** 应用级跨进程会话单飞管理；锁路径只在 ATTESTKERN_HOME。 */
  private readonly sessionLeases: SessionLeaseManager;
  /** 当前进程持有的工作区所有权（AppServer 构造前获取并传入）。 */
  readonly ownership: WorkspaceOwnership;
  /** 图运行台账（运行态 + 取消句柄）。 */
  readonly graphRuns = new GraphRunRegistry();
  /** 决策引擎端口（首次按需构造后复用；工作区切换重基时不能丢）。 */
  private decisionEnginePort: DecisionEngine | undefined;

  // ── 核心协作者（原 AppServerBase，装配顺序即语义） ────────────────────────────
  /** 文件对话框 RPC（浏览 / 新建 / 附件）。 */
  readonly fsExplorer: FsExplorer;
  /** 工作区内文件树与读取。 */
  readonly workspaceTree: WorkspaceTree;
  /** 模型目录与厂商探测。 */
  readonly modelCatalog: ModelCatalogService;
  /** Unified credential boundary for model credentials; absent when disabled or no backend exists. */
  readonly secrets: SecretProvider | undefined;
  /** Opaque references used by the config store before persistence. */
  readonly modelCredentials: ModelCredentialStore | undefined;
  /** Host-composed provider handed to this server; closed even when model overrides are disabled. */
  private readonly handedSecrets: SecretProvider | undefined;
  private secretsClosed = false;
  /** 配置存储（UI 覆盖 + 落盘 + 工作区列表）。 */
  readonly configStore: ServerConfigStore;
  /** 会话存档读取（用量 / 列表）。 */
  readonly sessionArchive: SessionArchive;
  /** 工作区变更清单（git / 会话回退）。 */
  readonly workspaceChanges: WorkspaceChanges;
  /** 事件/审批桥。 */
  readonly events: ServerEventBridge;
  /** 插件宿主。 */
  readonly plugins: PluginHost;
  /** Agent 与图运行时宿主。 */
  readonly runtime: AgentRuntimeHost;

  /** 子代理父子树（alpha.21；与内核编排器共享同一实例，编队只读查询侧）。 */
  readonly subagentTree: SubagentTreePort;

  // ── 工作台界面协作者（原 Surface 层） ─────────────────────────────────────────
  /** 上下文窗口目录（`context.usage` 报告内的窗口口径单一来源）。 */
  readonly windows: ContextWindowCatalog;
  /** 上下文容量报告（六类分解 + 缓存命中率）。 */
  readonly contextUsage: ContextUsageService;
  /** 本地日内预算配额。 */
  readonly quota: QuotaService;
  /** 会话模式（目标 / 计划 / 绘图）存储。 */
  readonly modes: SessionModeStore;
  /** 回合前置指令合成器（turns.run 读模式用）。 */
  readonly directives: TurnDirectiveComposer;
  /** 审批档位表（UI 权限面板单一来源）。 */
  readonly approvalTiers: ApprovalTierCatalog;
  /** 智能体目录。 */
  readonly agents: AgentCatalogService;
  /** 工作区 + 会话检索。 */
  readonly search: WorkspaceSearchService;
  /** 会话内容搜索（search.all 的「对话内容」组后端）。 */
  readonly contentSearch: SessionContentSearch;
  /** 工作区内容搜索（search.all 的「工作区内容」组后端，R36）。 */
  readonly workspaceContentSearch: WorkspaceContentSearch;
  /** 原生调研 fs 客户端（R36 文件调研底座；原生件不可用时 undefined = 各服务回退纯 JS）。 */
  readonly nativeResearchFs: NativeResearchFs | undefined;

  // ── 只读可观测（原 Observability 层） ─────────────────────────────────────────
  /** 只读 trace 自省服务：把会话事件流投影为冻结条目（`trace.read` RPC 的后端）。 */
  readonly trace: SessionTraceService;

  // ── 领域服务（原 AppServer 叶） ───────────────────────────────────────────────
  /** git 差异审查服务：hunk/file 级 stage/revert（changes.* RPC 的后端）。 */
  readonly diffReview: DiffReview;
  /** 差异行级评论存储：评论的增删查持久化。 */
  readonly diffComments: DiffCommentStore;
  /** 会话检查点服务：检查点创建、列表与回滚。 */
  readonly checkpoints: SessionCheckpoints;
  /** 会话回退服务：把持久化事件流截断到指定事件（`threads.rewind` RPC 的后端）。 */
  readonly rewinder: SessionRewindService;

  // ── 控制室服务（2026-11-10，设计 §7.3：全部只读，经门面构造注入） ──────────────
  /** 编队台账：父会话的子代理车道快照（`fleet.list` RPC 的后端）。 */
  readonly fleet: FleetRegistry;
  /** 编队补丁只读预览（`fleet.patch` RPC 的后端）。 */
  readonly fleetPatch: FleetPatchReader;
  /** 编队补丁应用（`fleet.applyPatch` RPC 的后端）。 */
  readonly fleetPatchApplier: FleetPatchApplier;
  /** 运行中子代理取消令牌表（`fleet.cancel` RPC 的后端）。 */
  readonly fleetControl: FleetControlRegistry;
  /** 上下文工作室：六类构成 + 压缩记录 + 便签（`context.studio` RPC 的后端）。 */
  readonly contextStudio: ContextStudioService;
  /** 手动压缩服务（`context.compact` RPC 的后端）。 */
  readonly contextCompaction: ContextCompactionService;
  /** 凭证服务：回合证书 + 六项复核 + 证据包导出（`proof.*` RPC 的后端）。 */
  readonly proof: ProofService;
  /** 证据包离线复核（`proof.verify` RPC 的后端）。 */
  readonly proofVerifier: ProofVerifier;
  /** 本机 Ed25519 签名器（密钥损坏时为 undefined，凭证降级为未签名）。 */
  readonly proofSigner: ProofSignerService | undefined;
  /** 决策账本读模型（`decision.session/detail/export` 的后端）。 */
  readonly decision: DecisionLedgerService;
  /** 决策审计设置（用户级开关 + 主体；`decision.configure` 的后端）。 */
  readonly decisionSettings: DecisionSettingsService;

  /** 回合/线程跨域编排（线程模块与自动化模块共享的「起一个回合」事实源）。 */
  readonly turns: TurnOrchestration;

  /** 内核健康桥（`kernel.health` 的后端：只读聚合，见 services/kernelHealthBridge）。 */
  readonly kernelHealth: KernelHealthBridge;

  /** 影响分析服务（`impact.*` RPC 的后端）：只读 Git/交付/协作视图 + 不可变报告。 */
  readonly impact: ImpactService;

  /**
   * 内置 RPC 台账（方法 → 域模块名）。AppServer 注册完模块后赋值（模块构造期不可见，
   * 但 `rpc.list` 在请求期才读——时序安全）。空表 = 尚未装配完。
   */
  rpcOwners: ReadonlyMap<string, string> = new Map();

  /** 插件就绪闸门（serve 先监听、回合前再等插件；见 setPluginsReady）。 */
  private pluginsReady: Promise<void> = Promise.resolve();

  /**
   * 按原 6 层构造器的顺序装配全部协作者。
   * @param options 服务端选项（配置、传输、技能、指标、审计、插件目录/注册表等）
   */
  public constructor(options: AppServerOptions, ownership: WorkspaceOwnership, storage: StorageRuntime) {
    this.options = options;
    this.ownership = ownership;
    this.storage = storage;
    this.operations = new OperationService({
      repository: new OperationsRepository(storage.database, storage.metadata),
      workspaceId: () => storage.metadata.workspaceId(this.effectiveWorkspace()),
      workspaceRoot: () => this.effectiveWorkspace(),
      ownerEpoch: () => this.ownership.status().epoch ?? 0,
      execute: (operation, signal) => this.turns.executeOperation(operation, signal),
      cancelExecution: (operation) => {
        if (operation.sessionId !== undefined) this.runtime.cancelAll('user', operation.sessionId);
      },
      notify: (event, params) => this.options.transport.send(jsonRpc.notify(event, params)),
      maxTurnMs: options.operationTimeoutMs,
    });
    // ── 原 AppServerBase ──
    // 工作区根以 getter 注入各协作者：支持运行时 workspace.switch 后仍取到最新根。
    const workspaceRoot = (): string => this.configStore.workspace();
    this.fsExplorer = new FsExplorer();
    // R36 文件调研底座：原生客户端进程级一次装配（不可用即 undefined，各服务回退纯 JS）。
    this.nativeResearchFs = NativeResearchFs.tryCreate();
    this.workspaceTree = new WorkspaceTree({
      workspaceRoot,
      ...(this.nativeResearchFs !== undefined ? { native: this.nativeResearchFs } : {}),
    });
    this.handedSecrets = options.managedSecrets;
    this.secrets = ServerServices.managedSecrets(options, join(this.runtimeRootDirectory('credentials'), 'model-credentials.json'));
    // Only mint references when the matching read path is available to CLI startup as well.
    this.modelCredentials = this.secrets === undefined ? undefined : new ModelCredentialStore(this.secrets);
    this.modelCatalog = new ModelCatalogService({
      fileConfig: () => this.configStore.fileConfig(),
      adapterOverride: () => this.configStore.adapterOverride(),
      modelDirty: () => this.configStore.modelDirty(),
      managedCredentials: () => this.configStore.hasManagedCredentials(),
      ...(this.secrets === undefined ? {} : { secrets: this.secrets }),
    });
    this.configStore = new ServerConfigStore({
      displayConfig: options.displayConfig ?? {},
      configPath: options.configPath,
      // 显式 runtimeHome 已是完整归属根：用户配置直接在其根下，不能再让内核追加 .attestkern。
      ...(options.runtimeHome !== undefined ? { runtimeConfigRoot: options.runtimeHome } : {}),
      ...(options.profile !== undefined ? { profile: options.profile } : {}),
      autoApprove: options.autoApprove ?? false,
      probeProvider: (preset, key) => this.modelCatalog.cacheProbe(preset, key),
      ...(this.modelCredentials === undefined ? {} : { credentials: this.modelCredentials }),
      // 档位/模型等配置变更同时失效图运行端口集：graphPorts 的审批端口按生效档位
      // 解析并随缓存烘焙，只失效 Agent 会让「切档后图运行仍用旧档位」再开一条不生效通路。
      onChanged: () => {
        this.runtime.invalidateAgent();
        this.runtime.invalidateGraph();
      },
    });
    this.sessionArchive = new SessionArchive({
      workspaceRoot,
      storageLocation: () => this.options.config.storage.location,
      configuredStorageDir: () => this.configStore.fileConfig().storageDir,
      metrics: options.metrics,
      liveSessions: async () => {
        const sessions = new Map<string, readonly SessionEvent[]>();
        for (const id of this.runtime.runningSessionIds()) {
          const agent = this.runtime.agentForSession(id);
          if (agent !== undefined) sessions.set(id, await agent.eventsOf(id));
        }
        return sessions;
      },
    });
    // 注入真实运行态判定：运行中的会话拒绝删除，避免截断活动事件流。
    this.sessionArchive.setRunningChecker((id) => this.isSessionRunning(id));
    this.workspaceChanges = new WorkspaceChanges({
      workspaceRoot,
      threadIds: () => this.threads.keys(),
      events: (threadId) => this.eventsOf(threadId),
    });
    this.events =
      options.eventBridge ??
      new ServerEventBridge({
        transport: options.transport,
        metrics: options.metrics,
        audit: options.audit,
      });
    // 客户端全部断开 ⇒ 立即把挂起的审批按 deny、挂起的提问按「未拿到回答」收尾。
    // 为什么需要：这两种上行都是「等客户端回答」的，页面一关就再也不会有人回答；只靠超时兜底会让回合
    // 白等一整个超时窗口（审批 120s / 提问 300s）才收尾，期间 activeTurns 一直是 running
    // （2026-09-22 修审计 P2；提问沿同一口径，2026-10-08）。
    options.transport.setOnAllClientsGone?.(() => {
      this.events.denyAllPending(AppText.t('客户端全部断开（页面关闭 / 连接断开）'));
    });
    this.plugins = new PluginHost({
      pluginsDir: options.pluginsDir,
      baseConfig: () => this.options.config,
      transport: options.transport,
      registry: options.registry,
      messageOf: (error) => this.messageOf(error),
    });
    this.fleetControl = new FleetControlRegistry();
    // 决策审计设置先于运行时装配：Agent 构造期读取它并把 auditRecords/auditPrincipal
    // 烘焙进 ResolvedConfig；保存设置时再经 onChanged 失效 Agent。
    const decisionLedger = options.runtimeHome === undefined
      ? undefined
      : join(resolve(options.runtimeHome), 'decision-ledger.json');
    this.decisionSettings = new DecisionSettingsService(new DecisionSettingsStore(decisionLedger), () => {
      this.runtime.invalidateAgent();
      this.runtime.invalidateGraph();
    });
    // 子代理父子树：同一实例既交给内核编排器写入，也供编队只读查询。
    // serve 组合根在 buildConfig 前创建并注入；嵌入/单测未注入时自建（编队退化为事件流）。
    this.subagentTree = options.subagentTree ?? new SubagentTree();
    this.runtime = new AgentRuntimeHost({
      subagentTree: this.subagentTree,
      // 运行时配置用**实时覆盖**：`config.update` 落盘后 options.config 是启动快照，
      // 上下文三段/防火墙若不覆盖，界面显示「已保存」而内核仍按旧值跑（假生效）。
      baseConfig: () => this.liveRuntimeConfig(),
      skills: options.skills,
      eventPort: () => this.events.eventPort(),
      approvalUplink: options.approvalUplink === true,
      autoApprove: () => this.configStore.autoApprove,
      approvalOverride: () => this.configStore.approvalOverride(),
      // 启动档位（组合根注入的 args.approval）：重启后内存覆盖态为空，生效档位由它兜底
      // ——保证「UI 显示哪档、实际就是哪档」跨重启成立。不回读配置文件（单测隔离）。
      configuredApproval: () => this.options.startupApproval,
      uplink: () => this.events.approvalPort(),
      // 权限规则热生效：每次 Agent 重建时从文件层读 `permission`，PermissionTab 保存后
      // 下一回合即按新规则裁决（不再等重启）。
      rulesApproval: () => {
        const permission = this.configStore.fileConfig().permission;
        if (permission === undefined) return undefined;
        return new RuleApproval({
          rules: [...(permission.rules ?? []), ...BUILTIN_APPROVAL_RULES],
          defaultDecision: permission.defaultDecision ?? 'allow',
          askHandler: (request) => this.events.approvalPort().decide(request),
        });
      },
      modelOverride: () =>
        options.modelOverrideEnabled === false ? undefined : this.modelCatalog.resolveOverride(),
      workspaceRoot,
      fleetControl: this.fleetControl,
      decisionAudit: () => this.decisionSettings.get(),
    });
    // alpha.63 起 Runtime.createRuntime 为异步：构造期先预热主 Agent，避免首个只读 RPC
    // 早于装配完成时返回空事件（失败留给首个真实回合的 agent() 重新装配并暴露）。
    void this.runtime.prepare();
    this.sessionLeases = new SessionLeaseManager({
      home: ownership.home,
      onLost: (sessionId) => {
        this.runtime.cancelAll('shutdown', sessionId);
        this.graphRuns.abortMatching(sessionId);
        this.sessionLeaseHandles.delete(sessionId);
        this.activeTurns.delete(sessionId);
        log.warn('session.lease.lost', { sessionId });
      },
    });
    // 健康桥在运行时与插件栈之后装配：两者都是实时读取器，构造顺序不影响读数。
    this.kernelHealth = new KernelHealthBridge({
      config: () => this.options.config,
      probe: () => this.runtime.healthProbe(),
      runningSessions: () => this.runtime.runningSessionIds(),
      pluginNames: () => this.plugins.manager?.names() ?? [],
    });
    // ── 原 AppServerSurfaceHandlers ──
    this.windows = new ContextWindowCatalog(this.envWindow());
    this.contextUsage = new ContextUsageService({
      events: (threadId) => this.eventsOf(threadId),
      tools: () => this.visibleTools(),
      baseFragments: () => this.options.config.fragments ?? [],
      model: () => this.options.config.model.name,
    });
    this.quota = new QuotaService({
      store: new QuotaStore(workspaceRoot, this.storage.metadata),
      usage: this.sessionArchive,
      models: () => this.activeModels(),
      // 档位由当前模型识别（2026-10-17）：给"正在用的那个"，识别不出来再回落到清单最高档。
      activeModel: () => this.activeConfigModel(),
    });
    this.modes = new SessionModeStore(workspaceRoot, this.storage.metadata);
    this.directives = new TurnDirectiveComposer();
    this.approvalTiers = new ApprovalTierCatalog();
    this.agents = new AgentCatalogService({
      graphs: () => this.runtime.graphStore().list(),
      plugins: () => this.installedPlugins(),
    });
    this.contentSearch = new SessionContentSearch({
      sessions: () => this.sessionList(),
      eventsOf: (sessionId) => this.eventsOf(sessionId),
    });
    this.workspaceContentSearch = new WorkspaceContentSearch({
      workspaceRoot,
      ...(this.nativeResearchFs !== undefined ? { native: this.nativeResearchFs } : {}),
    });
    this.search = new WorkspaceSearchService({
      workspaceRoot,
      chats: () => this.sessionList(),
      content: (query, limit) => this.contentSearch.searchOf(query, limit),
      contentsScan: (query, limit) => this.workspaceContentSearch.search(query, limit),
      ...(this.nativeResearchFs !== undefined ? { native: this.nativeResearchFs } : {}),
    });
    // ── 原 AppServerObservabilityHandlers ──
    this.trace = new SessionTraceService({
      events: (sessionId) => this.eventsOf(sessionId),
      exists: (sessionId) =>
        options.traceSessionExists === undefined
          ? this.sessionTraceExists(sessionId)
          : options.traceSessionExists(sessionId),
      logError: (message) => process.stderr.write(`[attestkern] ${message}\n`),
    });
    // ── 原 AppServer（叶） ──
    // 工作区根以 getter 注入：支持运行时 workspace.switch 后服务仍取到最新根。
    const effectiveRoot = (): string => this.configStore.workspace();
    const guard = new RepoPathGuard(effectiveRoot);
    this.diffReview = new DiffReview({ workspaceRoot: effectiveRoot, guard });
    this.diffComments = new DiffCommentStore({ workspaceRoot: effectiveRoot, guard, metadata: this.storage.metadata });
    this.checkpoints = new SessionCheckpoints({
      storage: options.config.storage,
      // getter：切换项目后检查点/回滚必须对新根生效（选项里的启动快照会跨项目写错文件）。
      workspaceRoot: effectiveRoot,
      tryAcquire: (sessionId) => this.acquireSession(sessionId),
      guard: (sessionId) => this.guardSession(sessionId),
      release: (sessionId) => this.releaseSession(sessionId),
    });
    // 会话回退（`threads.rewind`）：读 / 写都指向**唯一事实源**（storage），
    // 运行态判定复用 runTurn 维护的 activeTurns（运行中拒绝回退，避免两处写盘互相覆盖）。
    this.rewinder = new SessionRewindService({
      events: (sessionId) => this.eventsOf(sessionId),
      save: (sessionId, events) => this.options.config.storage.save(sessionId, events),
      tryAcquire: (sessionId) => this.acquireSession(sessionId),
      guard: (sessionId) => this.guardSession(sessionId),
      release: (sessionId) => this.releaseSession(sessionId),
    });
    // ── 控制室（2026-11-10）：三个只读服务，取值器与 contextUsage 同构（事件流 / 工具面 /
    // 工作区根都是实时 getter，支持运行时 workspace.switch）。装配顺序不敏感，但集中在此
    // 保持「门面按原顺序装配」的口径。
    this.fleet = new FleetRegistry({
      events: (threadId) => this.eventsOf(threadId),
      workspaceRoot,
      childOfCall: (callId) => this.subagentTree.childOfCall(callId),
    });
    this.fleetPatch = new FleetPatchReader({ workspaceRoot });
    this.fleetPatchApplier = new FleetPatchApplier({ workspaceRoot, reader: this.fleetPatch });
    // 内核上下文读模型：与健康桥 context 分区同源（semanticRecall 口径只解析一处）。
    const kernelContext = new KernelContextViewBuilder({
      config: () => this.options.config,
      probe: () => this.runtime.healthProbe(),
    });
    this.contextStudio = new ContextStudioService({
      usage: (threadId) => this.contextUsage.usage(threadId),
      events: (threadId) => this.eventsOf(threadId),
      ...(options.config.scratchpad !== undefined ? { scratchpad: options.config.scratchpad } : {}),
      kernel: () => kernelContext.build(),
    });
    this.contextCompaction = new ContextCompactionService({
      events: (threadId) => this.eventsOf(threadId),
      save: (threadId, events) => options.config.storage.save(threadId, events),
      tryAcquire: (threadId) => this.acquireSession(threadId),
      guard: (threadId) => this.guardSession(threadId),
      release: (threadId) => this.releaseSession(threadId),
      fragments: () => options.config.fragments ?? [],
      tools: () => this.visibleTools(),
      windowTokens: () => this.windows.of(options.config.model.name),
      ...(options.config.compactionMaxTokens !== undefined
        ? { maxTokens: options.config.compactionMaxTokens }
        : {}),
      ...(options.config.compactionKeepRecent !== undefined
        ? { keepRecent: options.config.compactionKeepRecent }
        : {}),
      ...(options.config.compactionDeterministicShrink !== undefined
        ? { deterministicShrink: options.config.compactionDeterministicShrink }
        : {}),
      ...(options.config.scratchpad !== undefined ? { scratchpad: options.config.scratchpad } : {}),
      ...(options.config.storage.location !== undefined
        ? { storageLocation: options.config.storage.location }
        : {}),
    });
    try {
      this.proofSigner = new ProofSignerService(options.runtimeHome);
    } catch {
      this.proofSigner = undefined;
    }
    this.proof = new ProofService({
      events: (threadId) => this.eventsOf(threadId),
      tools: () => this.visibleTools(),
      audit: () => this.options.audit,
      ...(this.proofSigner !== undefined ? { signer: this.proofSigner } : {}),
    });
    this.proofVerifier = new ProofVerifier(this.proofSigner?.trustStore);
    this.decision = new DecisionLedgerService({
      events: (threadId) => this.eventsOf(threadId),
      settings: () => this.decisionSettings.get(),
    });
    // ── 编排（必须最后：以完整装配好的门面注入） ──
    this.turns = new TurnOrchestration(this);
    this.impact = new ImpactService({
      workspaceRoot: () => this.configStore.workspace(),
      directory: this.runtimeRootDirectory('impact'),
      deliveriesDirectory: this.runtimeRootDirectory('deliveries'),
    });
  }

  /** 显式 runtimeHome 的完整归属根；未注入时保留既有 `AttestHome.dir()` 口径。 */
  private runtimeRootDirectory(name: string): string {
    const root = this.options.runtimeHome === undefined
      ? AttestHome.dir()
      : resolve(this.options.runtimeHome);
    return join(root, name);
  }

  /**
   * 运行时配置（启动快照 + 可热更新的声明段）。
   *
   * 存在理由（2026-11-15）：`options.config` 是 `ConfigFactory.build` 的启动快照；设置页
   * 经 `config.update` 落盘后只更新了 `configStore.overrides`，Agent 重建仍拿旧快照 ⇒
   * 「已保存」但内核按旧值跑。这里把**每次读 `runtime.config` 的声明段**（上下文三段 +
   * capflow）覆盖为文件层最新值；`toolCache` 不在其中——它在装配期包裹工具端口，
   * 只能重启生效（设置页 hint 已写明）。
   * @returns 供 Agent/图运行时装配的解析配置（端口复用启动快照）
   */
  private liveRuntimeConfig(): ResolvedConfig {
    try {
      const file = this.configStore.fileConfig();
      return {
        ...this.options.config,
        // 2026-12-13 设置全量生效：推理强度与单回合步数都是**标量读取**，可在 Agent 重建时
        // 直接取文件层最新值。此前只有切换工作区才映射它们，设置页保存后新回合仍跑旧值。
        reasoning: file.reasoning ?? this.options.config.reasoning,
        maxSteps: file.maxSteps ?? this.options.config.maxSteps,
        retrievalContext: file.retrievalContext,
        semanticRecall: file.semanticRecall,
        contextPolicy: file.contextPolicy,
        capflow: file.capflow,
      } as ResolvedConfig;
    } catch {
      // 配置读取失败（典型：DPAPI 密文跨用户/跨机，或文件被改坏）不能让运行时装配与
      // 关停冲刷崩掉；退回启动快照，配置保存的即时生效让位于可用性。
      return this.options.config;
    }
  }

  // ── 跨域操作（原 AppServerBase 方法） ─────────────────────────────────────────

  /**
   * 提取错误消息。
   * @param error 任意抛出值。
   * @returns Error 取 message，其余值 String() 化。
   */
  messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  /** 可读配置摘要（模块读取展示字段用）。 */
  get displayConfig(): Record<string, string> {
    return this.options.displayConfig ?? {};
  }

  /** 插件管理器（handler 复用）。 */
  get pluginManager(): PluginManager | undefined {
    return this.plugins.manager;
  }

  /** 插件安装目录（handler 复用）。 */
  get pluginsDir(): string | undefined {
    return this.plugins.dir;
  }

  /**
   * 等待插件就绪（回合入口用）。
   * @returns 就绪后 resolve。
   */
  async awaitPlugins(): Promise<void> {
    await this.pluginsReady;
  }

  /**
   * 登记插件就绪 Promise（启动优化，2026-10-25）。
   *
   * 为什么需要：插件加载/Profile 应用可能 spawn Worker / 读大量文件；此前它挡在 HTTP `listen`
   * 之前，桌面/浏览器要等它完成才拿到第一帧。现在把加载放到 listen 之后并行跑，
   * **真正需要插件的回合**（create/continue/runTurn）在开始时 await 这道闸门，语义不变。
   * @param ready 插件与 Profile 都完成的 Promise（失败应自行 catch，闸门不向回合抛错）。
   */
  setPluginsReady(ready: Promise<void>): void {
    this.pluginsReady = ready.catch(() => undefined);
  }

  /**
   * 应用插件集 Profile（CLI --plugin-profile / 编程入口复用）。
   * @param profile 插件集档案（启用的插件与来源配置）。
   * @returns 应用结果（成功 / 失败明细）。
   */
  async applyPluginProfile(profile: PluginProfile): Promise<ApplyProfileResult> {
    return this.plugins.applyProfile(profile);
  }

  /** 所有入口共用的运行态：显式操作锁与全部实际运行实例取并集。 */
  public isSessionRunning(sessionId: string): boolean {
    return (
      this.activeTurns.has(sessionId) ||
      this.runtime.runningSessionIds().includes(sessionId) ||
      this.sessionLeases.holder(sessionId) !== undefined
    );
  }

  /** 同步取得进程内会话操作权（兼容既有判据；跨进程入口必须走 acquireSession）。 */
  public tryAcquireSession(sessionId: string): boolean {
    if (
      this.activeTurns.has(sessionId) ||
      this.runtime.runningSessionIds().includes(sessionId)
    ) {
      return false;
    }
    this.activeTurns.add(sessionId);
    return true;
  }

  /** 取得跨进程会话租约；先登记本地单飞，磁盘锁冲突时回滚本地登记。 */
  public async acquireSession(sessionId: string): Promise<boolean> {
    if (this.ownership.role !== 'owner' || !this.tryAcquireSession(sessionId)) return false;
    let acquired = false;
    try {
      const lease = this.sessionLeases.acquire(sessionId);
      if (lease !== null) {
        this.sessionLeaseHandles.set(sessionId, lease);
        acquired = true;
      }
      return acquired;
    } finally {
      // 冲突或获取租约异常都不能留下无磁盘锁的本地活动登记。
      if (!acquired) this.activeTurns.delete(sessionId);
    }
  }

  /** 写前核对工作区与会话 fencing；租约被接管即拒绝继续写。 */
  public guardSession(sessionId: string): void {
    this.ownership.assertHeld();
    const lease = this.sessionLeaseHandles.get(sessionId);
    if (lease === undefined) throw AppError.conflict(AppText.t('会话运行租约不存在'));
    lease.guard();
  }

  /** 释放跨进程会话租约并清本地运行态；幂等。 */
  public releaseSession(sessionId: string): void {
    const lease = this.sessionLeaseHandles.get(sessionId);
    this.sessionLeaseHandles.delete(sessionId);
    lease?.release();
    this.activeTurns.delete(sessionId);
  }

  /** 关闭时释放全部会话租约（异常退出也先清心跳，避免同进程重启立即冲突）。 */
  public closeSessionLeases(): void {
    for (const sessionId of [...this.sessionLeaseHandles.keys()]) this.releaseSession(sessionId);
  }

  /** 是否存在本进程持有的会话/回合工作；切换工作区前必须为零。 */
  public hasActiveSessionWork(): boolean {
    return (
      this.activeTurns.size > 0 ||
      this.runtime.runningSessionIds().length > 0 ||
      this.sessionLeaseHandles.size > 0
    );
  }

  /**
   * 当前生效的工作区根（#OBS-11）：HTTP /files 路由与 RPC fs.read 共用。
   * @returns 当前工作区根目录路径。
   */
  effectiveWorkspace(): string {
    return this.configStore.workspace();
  }

  /**
   * 「切换项目」是否可以走「没变」的早退分支（**必须两份根都是目标根**）。
   *
   * 为什么不能只看显示根：`configStore.workspace()` 是**显示/持久化**根（UI 用、`fs.*` RPC 用），
   * 而工具与系统提示用的是运行时根 `options.config.workspaceRoot`。两者分离时（历史 bug 家族的
   * 典型形态：UI 已显示新项目、agent 还在启动目录那棵树里干活），只比显示根就会误判「没变」，
   * 从而跳过 {@link ConfigRebase} 重基 ⇒ **工具永远留在旧根**，且症状会伪装成「打开文件 404」。
   * @param requested 目标工作区根。
   * @param displayRoot 显示/持久化根（`configStore.workspace()`）。
   * @param runtimeRoot 运行时根（`options.config.workspaceRoot`）。
   * @returns 两份根都等于目标根时为 true（只有这时才是真的没变）。
   */
  static isWorkspaceSwitchNoop(requested: string, displayRoot: string, runtimeRoot: string): boolean {
    return requested === displayRoot && requested === runtimeRoot;
  }

  /**
   * 解析决策引擎端口（工作区切换重基时复用同一实例）。
   *
   * 为什么需要它：内核 `ConfigFactory.build` 只消费 `decisionEnginePort`、不把它写回
   * `ResolvedConfig`；而 `ConfigRebase.forWorkspace` 以已解析配置为基线重基 ⇒ 直接重基会只剩
   * 声明段 `decisionEngine`（生产入口默认 `shadow`），内核据此 fail-closed 拒绝构建。
   * @param config 当前已解析配置（读 `decisionEngine` 声明段）。
   * @returns 决策引擎；`off` / 缺省时为 undefined。
   */
  private resolveDecisionEnginePort(config: ResolvedConfig): DecisionEngine | undefined {
    this.decisionEnginePort ??= new DecisionEngineResolver().resolve({
      decisionEngine: config.decisionEngine,
    });
    return this.decisionEnginePort;
  }

  /**
   * 「切换项目」：按新工作区根目录重建运行时组件（sandbox/hooks/memory/spill 等全部
   * 随 ConfigFactory.build 按新 root 重造），清 agent/graph 缓存，下回合即在新工作区执行。
   * 审批/模型覆盖沿用现有解析逻辑，UI 感知零断裂。
   *
   * **2026-09-19 修复（声明未接线）**：原实现手工只传 9 个键调 `ConfigFactory.build`，
   * 其余声明式字段（最要命的是 `fragments` —— 系统提示的唯一注入通道）**被静默丢弃**，
   * 于是「切换工作区」等于「模型从此失去全部行为准则」。
   * 现改走 {@link ConfigRebase.forWorkspace}：以旧配置为基线重基，只剔除工作区耦合端口。
   *
   * @param raw 新工作区根目录（未知类型，经 requireDirectory 校验）
   * @returns `{ ok, workspace, unchanged? }` 或 `{ ok, workspace, workspaces }`
   */
  switchWorkspace(raw: unknown): unknown {
    const root = this.configStore.requireDirectory(raw);
    const previous = this.configStore.workspace();
    // 早退判据必须**同时**看运行时根（`options.config.workspaceRoot` —— 工具与系统提示真正使用的那份）：
    // 只看「显示/持久化根」时，两者一旦分离（本仓反复出现的「显示 ≠ 实际运行根」家族），切换会被判成
    // 「没变」而**跳过重基**，工具与提示永远留在旧根上。2026-10-07 真机实测（用户报「打开文件报
    // ENOENT」）：会话里 `read_file AGENTS.md` 读回的是**启动目录那棵树**的 AGENTS.md，而 UI 的「打开」
    // 按显示根解析 ⇒ `ENOENT ... D:\Download\work_001\AGENTS.md`。判据见
    // {@link ServerServices.isWorkspaceSwitchNoop}。
    if (ServerServices.isWorkspaceSwitchNoop(root, previous, this.options.config.workspaceRoot)) {
      return { ok: true, workspace: root, unchanged: true };
    }
    if (this.hasActiveSessionWork()) {
      throw AppError.conflict(AppText.t('仍有运行中的会话或操作，暂不能切换工作区'));
    }
    const previousConfig = this.options.config;
    const cfg = this.liveRuntimeConfig();
    const file = this.configStore.fileConfig();
    const sandbox = new SandboxManager(root).build((file.sandbox ?? 'policy') as SandboxProfile);
    const approvals = this.runtime.resolveApprovals(cfg);
    const decisionEnginePort = this.resolveDecisionEnginePort(cfg);
    const rebuilt = ConfigFactory.build({
      ...ConfigRebase.forWorkspace(cfg, root),
      // 决策引擎端口不在 `ResolvedConfig` 里（`ConfigFactory.build` 只消费它、不写回），
      // 重基时必须重新注入，否则只剩 `decisionEngine.mode=shadow` 的声明段 ⇒ 内核 fail-closed。
      ...(decisionEnginePort !== undefined ? { decisionEnginePort } : {}),
      // 切换工作区 = 新的未信任根：在用户对该根显式 `--trust-workspace` 前，绝不自动注入其项目技能
      // （否则 serve 在 A 中启动、UI 切到恶意 B 就绕过 trust 闸）。
      allowWorkspaceSkills: false,
      maxSteps: cfg.maxSteps,
      model: this.modelCatalog.resolveOverride() ?? cfg.model,
      storage: cfg.storage,
      events: this.events.eventPort(),
      approvals,
      sandbox,
      ...(approvals.permitsEverything === true || approvals.name === 'auto'
        ? { riskAcknowledgement: 'unsafe-adapter-combination' as const }
        : {}),
      escalation: cfg.escalation,
      reasoning: file.reasoning ?? cfg.reasoning,
    });
    this.ownership.switchTo(root);
    try {
      (this.options as { config: ResolvedConfig }).config = rebuilt;
      this.runtime.invalidateAgent();
      this.runtime.invalidateGraph();
      const workspaces = this.configStore.commitWorkspaceSwitch(root, previous);
      return { ok: true, workspace: root, workspaces: workspaces.workspaces };
    } catch (error) {
      this.rollbackWorkspaceSwitch(previousConfig, previous);
      throw error;
    }
  }

  /**
   * 切换失败后的运行时补偿：恢复切换前的配置快照并再次失效 Agent/图缓存，
   * 让可能已按新根启动的预热或下一次重建回到旧根。所有权回切与补偿本身均为尽力而为，
   * 不覆盖原始失败；所有权租约冲突仍由外层重启恢复。
   * @param previousConfig 切换前的运行时配置快照
   * @param previous 切换前的工作区根
   * @returns 无返回值；补偿错误不抛出
   */
  private rollbackWorkspaceSwitch(previousConfig: ResolvedConfig, previous: string): void {
    (this.options as { config: ResolvedConfig }).config = previousConfig;
    try {
      this.runtime.invalidateAgent();
    } catch {
      // 原切换错误优先；仍尝试失效图缓存与回切所有权。
    }
    try {
      this.runtime.invalidateGraph();
    } catch {
      // 原切换错误优先；图缓存失效失败不能阻止所有权回切。
    }
    try {
      this.ownership.switchTo(previous);
    } catch {
      // 新工作区配置提交失败时优先保留原始错误；回切冲突由外层重启恢复，不再覆盖。
    }
  }

  /**
   * 「移除项目」（2026-11-28 右键菜单）：把路径从项目列表移除——**不删文件、不动会话存档**。
   * 移除的是**当前**工作区时先切到剩余第一个项目再移除（运行时必须始终站在一个有效根上；
   * `commitWorkspaceSwitch` 会把旧根收编回列表，所以移除必须发生在切换**之后**）；
   * 只剩当前一个项目时拒绝移除（fail-fast，错误文案给可行动提示）。
   * @param raw 候选路径
   * @returns `{ workspaces }`（移除后的项目列表；发生切换时一并给出生效的新当前根）
   */
  public removeWorkspace(raw: unknown): { workspace?: string; workspaces: string[] } {
    // 与 configStore.removeWorkspace 同用可移植路径展开，否则 ~/ 或相对家目录的当前根无法被识别，
    // 会走「不移除当前项目」分支而把当前根从列表删掉，下次重启又出现。
    const target = typeof raw === 'string' ? this.configStore.projectPath(raw) : '';
    const current = this.configStore.workspace();
    const isTargetCurrent =
      target === current ||
      (process.platform === 'win32' && target.toLowerCase() === current.toLowerCase());
    if (!isTargetCurrent) {
      return { workspaces: this.configStore.removeWorkspace(raw).workspaces };
    }
    const remaining = this.configStore.workspaces().workspaces.filter((entry) => entry !== current);
    if (remaining.length === 0) {
      throw AppError.conflict(
        AppText.t('不能移除当前项目：项目列表只剩这一个。请先添加其它项目。'),
      );
    }
    // 切换成功后落盘的列表已是本机绝对路径；用规范化目标移除，避免 portable raw 在二次匹配时漏删。
    const switched = this.switchWorkspace(remaining[0] as string) as { workspace: string };
    return {
      workspace: switched.workspace,
      workspaces: this.configStore.removeWorkspace(target).workspaces,
    };
  }

  // ── 原 AppServerObservabilityHandlers 辅助 ───────────────────────────────────

  /**
   * 会话事件是否存在于存档（jsonl 目录或 sqlite 库）。
   *
   * 为什么不用 `storage.load()` 判定：它对不存在的会话与零事件会话都返回空数组，
   * 无法区分「没有这个会话」与「这个会话还没有事件」。这里按存储后端的物理形态判定：
   * 文件后端看 `<location>/<id>.jsonl`，sqlite 看库内该会话行；内存后端无可判定处，
   * 回落到事件日志已在内存中的会话集合（`threads` 登记过的线程）。
   * 未知 / 不可判定一律返回 true（宁多报也不误判「会话不存在」）。
   * @param sessionId 会话 id
   * @returns 该会话的事件存档是否存在
   */
  async sessionTraceExists(sessionId: string): Promise<boolean> {
    if (sessionId.length === 0) {
      return false;
    }
    // 存档目录 / sqlite 库能枚举会话：以归档列表为唯一判据（file 后端读 .jsonl，sqlite 读库内行）。
    if (this.options.config.storage.location !== undefined) {
      // `'*'`：存在性判定必须看**全量**存档——会话可能属于别的工作区，按当前工作区过滤会让
      // "按 id 打开历史会话"在跨项目时 404（见 SessionArchive.list 的作用域语义）。
      const list = await this.sessionArchive.list(true, '*');
      const sessions = (list as { sessions?: readonly { sessionId: string }[] }).sessions ?? [];
      return sessions.some((entry) => entry.sessionId === sessionId);
    }
    // 内存后端无可枚举的物理存档：以已登记的线程 + 已加载的 trace 缓存为准（宁宽不误报）。
    return this.threads.has(sessionId) || this.trace.has(sessionId);
  }

  // ── 原 AppServerSurfaceHandlers 辅助（构造期闭包 + 模块共用） ─────────────────

  /**
   * `context.usage` 的目标会话：请求里给了就用它，**没给就回落到正在跑的会话**。
   *
   * 为什么必须回落（2026-10-07 用户实测「不会实时计算显示刷新容量面板上的数据」）：
   * 新会话的 `threadId` 要等 `turns.run` 返回之后客户端才知道，而容量面板在**第一回合进行中**
   * 就已经打开了（用户就是在这时候看的）——此时客户端只能传空串，服务端原样返回全零报告
   * （`source: 'empty'`），面板于是整段时间显示 `0/12.8万`。回合进行中服务端**本来就知道**
   * 真正的会话 id（`Agent.runningSessionIds()`，插入序 ⇒ 末条最新），回落即可给出真实数字。
   * @param requested 请求里的 threadId（可能为空串）。
   * @returns 用于取数的会话 id（可能仍为空串：确实没有任何在跑会话时）。
   */
  usageThreadId(requested: string): string {
    if (requested !== '') return requested;
    const running = this.runtime.cachedAgent()?.runningSessionIds() ?? [];
    return running.length === 0 ? '' : running[running.length - 1]!;
  }

  /**
   * 同步读取会话事件（只读服务共用）：优先取在跑会话的 Agent，其次最近装配的 Agent。
   * 首次装配尚未完成时返回空表（构造期已预热，正常路径不会命中）。
   * @param sessionId 会话 id
   * @returns 事件列表
   */
  private async eventsOf(sessionId: string): Promise<readonly SessionEvent[]> {
    const agent = this.runtime.agentForSession(sessionId) ?? (await this.runtime.agent());
    return agent.eventsOf(sessionId);
  }

  /** 本轮可能进入模型视野的工具（直载优先，未实现 listDirect 时退回全量）。 */
  private visibleTools(): readonly ToolDefinition[] {
    const tools = this.options.config.tools;
    return tools.listDirect?.() ?? tools.list();
  }

  /** env `ATTESTKERN_CONTEXT_WINDOW` 覆盖值（非法/未设返回 undefined）。 */
  private envWindow(): number | undefined {
    const raw = Number(process.env[ENV.contextWindow]);
    return Number.isFinite(raw) && raw > 0 ? raw : undefined;
  }

  /** 当前 active 厂商的可用模型清单（catalog 为 unknown，此处窄化后取 models）。 */
  private activeModels(): readonly string[] {
    const catalog = this.modelCatalog.catalog() as { active?: { models?: unknown } } | undefined;
    const models = catalog?.active?.models;
    return Array.isArray(models) ? models.filter((m): m is string => typeof m === 'string') : [];
  }

  /** 当前 active 配置里的模型名（`model.catalog` 的 `active.model`）——配额档位的识别依据。 */
  private activeConfigModel(): string | undefined {
    const catalog = this.modelCatalog.catalog() as { active?: { model?: unknown } } | undefined;
    const model = catalog?.active?.model;
    return typeof model === 'string' && model.trim() !== '' ? model : undefined;
  }

  /** 已安装插件清单（注册表未注入时为空；读取失败同样为空，不让智能体列表整体报错）。 */
  private async installedPlugins(): Promise<
    readonly { name: string; version: string; description?: string }[]
  > {
    const registry = this.options.registry;
    if (registry === undefined) return [];
    try {
      const list = await registry.list();
      return list as readonly { name: string; version: string; description?: string }[];
    } catch {
      return [];
    }
  }

  /**
   * 会话清单（`search.all` 的聊天来源；读取失败返回空表）。
   *
   * `'*'`：检索面要看**全量**会话（`search.all` 跨项目可搜），按当前工作区过滤会把搜索结果
   * 静默缩小到一个项目（见 SessionArchive.list 的作用域语义）。
   */
  private async sessionList(): Promise<
    readonly {
      sessionId: string;
      label: string;
      workspace?: string;
      updatedAt: string;
    }[]
  > {
    const listed = (await this.sessionArchive.list(true, '*')) as {
      sessions?: readonly {
        sessionId: string;
        label: string;
        workspace?: string;
        updatedAt: string;
      }[];
    };
    return listed.sessions ?? [];
  }

  /** 会话归属校验（fail-closed 目录检查），surface 模块与 rewind 共用。 */
  requireDirectory(raw: unknown): string {
    return this.configStore.requireDirectory(raw);
  }

  /** 会话归入项目（侧栏右键「归入当前项目」）：surface 模块用。 */
  assignSessionWorkspace(sessionId: string, workspace: string): unknown {
    return SessionWorkspaceAssigner.assign(
      this.options.config.storage.location ?? '',
      sessionId,
      workspace,
    );
  }
}

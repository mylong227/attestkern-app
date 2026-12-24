import { AppText } from '../../i18n/AppText.ts';
import { jsonRpc, type RpcMessage } from '../../../host/kernel/runtime.ts';
import type { AppServerOptions } from './AppServerState.ts';
import { ServerServices } from './ServerServices.ts';
import { composeServer } from './ComposeServer.ts';
import type { ServerAutomations } from '../services/ServerAutomations.ts';
import { providerPresets } from '../services/ProviderPresets.ts';
import type { PluginProfile, ApplyProfileResult } from '../../../host/kernel/plugin.ts';
import { WorkspaceOwnership } from '../runtime/WorkspaceOwnership.ts';
import type { AppRequestContext } from '../runtime/RequestContext.ts';
import { StorageRuntime } from '../storage/StorageRuntime.ts';
import { LifecycleController } from '../runtime/LifecycleController.ts';
import { DRAIN_STATUS, DrainController, type DrainReport } from '../runtime/DrainController.ts';
import { RpcDispatcher } from './RpcDispatcher.ts';
import { RpcProtocolGuard } from './RpcProtocolGuard.ts';
import { join, resolve } from 'node:path';
import { AttestHome } from '../../../host/kernel/util.ts';
import { RecentErrorBuffer } from '../services/observability/RecentErrorBuffer.ts';
import { RuntimeLogWriter } from '../services/observability/RuntimeLogWriter.ts';
import { DiagnosticsService } from '../services/observability/DiagnosticsService.ts';

export type { AppServerOptions } from './AppServerState.ts';

/**
 * app-server：JSON-RPC 原语（threads/turns/items）+ 事件推送 + 审批上行。
 *
 * ## 2026-11 模块化重构（取代原 7 层继承链）
 *
 * 原结构 `AppServerBase → Handlers → Surface → Governance → Observability → Vault → AppServer`
 * 是被「上帝类」行数门禁逼出来的分层，91 个 `handlers.set` 散布 6 个文件，加一个能力要改 6~9 个文件。
 * 现在的结构：
 *   - **装配**：全部协作者在 {@link ServerServices} 按原顺序构建（逐字节等价搬移）；
 *   - **注册**：RPC 方法按业务域拆进 `../modules/*`，由 `composeServer()` 注入窄依赖；
 *   - **本类**只剩三件事——组装（services + modules + 传输挂钩 + 调度器）、委托分发（`handle` → `RpcDispatcher`）、
 *     生命周期（`loadPlugins` / `setPluginsReady` / `applyPluginProfile` / `shutdown` / `effectiveWorkspace`）。
 *
 * 嵌入方追加自定义模块：`new AppServer({ ..., modules: [defineModule(...)] })`
 * 或经 `createAttestKernel({ modules })`；与本表同权注册，同名冲突启动即抛错。
 */
export class AppServer {
  /** 共享服务门面（协作者 + 运行态 + 跨域操作）。 */
  private readonly services: ServerServices;
  /** 本进程工作区角色与所有权租约。 */
  private readonly ownership: WorkspaceOwnership;
  /** RPC boundary/dispatcher (validation, access, errors, completion logs). */
  private readonly dispatcher: RpcDispatcher;
  /** 自动化调度器（仅注入 automations 存储时启用）。 */
  private readonly automationScheduler?: ServerAutomations;
  /** 统一 StorageKit（W4）；只读实例以只读连接挂载。 */
  public readonly storage: StorageRuntime;
  /** draining/stopping 的唯一生命周期状态。 */
  public readonly lifecycle = new LifecycleController();
  /** 最近错误的脱敏摘要缓冲（有界；供诊断与 RPC 错误出口使用）。 */
  public readonly recentErrors = new RecentErrorBuffer();
  /** 结构化本地运行日志；初始化失败时为 undefined，不阻断服务。 */
  private runtimeLog: RuntimeLogWriter | undefined;
  private diagnosticService: DiagnosticsService | undefined;
  /** 最近一次关闭编排的可公开摘要（只含阶段名、状态与耗时，不含失败正文）。 */
  private drainReport: DrainReport | undefined;
  /** 关闭阶段共享预算；由构造注入，非法值由 DrainController 回落安全默认。 */
  private readonly shutdownBudgetMs: number | undefined;
  private shutdownPromise: Promise<void> | undefined;

  /**
   * 装配共享服务与全部模块，注册传输层监听并启动可选调度器。
   * @param options app-server 选项（transport、config、workspaceRoot、audit、modules 等）
   */
  public constructor(options: AppServerOptions) {
    this.shutdownBudgetMs = options.shutdownBudgetMs;
    const ownership = new WorkspaceOwnership({
      root: options.config.workspaceRoot,
      role: options.runtimeRole ?? 'owner',
      ...(options.runtimeHome !== undefined ? { home: options.runtimeHome } : {}),
    });
    ownership.acquire();
    let storage: StorageRuntime | undefined;
    try {
      this.lifecycle.markStarting();
      storage = StorageRuntime.open({
        ...(options.runtimeHome !== undefined ? { home: options.runtimeHome } : {}),
        readOnly: ownership.role === 'read-only',
      });
      this.storage = storage;
      this.services = new ServerServices(options, ownership, this.storage);
      ownership.setLostHandler(() => {
        this.services.runtime.cancelAll('shutdown');
        this.services.graphRuns.abortMatching('');
      });
      // 应用层文案目录的语言随启动配置（显式传入，不在此处读盘）；运行期 update 由 store 同步。
      AppText.setLocale(options.locale ?? 'zh');
      const registered = composeServer(this.services, options);
      // 台账交给共享服务（rpc.list 内省模块在请求期读取）。
      this.services.rpcOwners = registered.owners;
      // 插件 RPC 面（2026-11 能力开放）：内置方法表为保留面——插件注册同名即加载失败；
      // 分发顺序：内置模块 → 插件贡献 → 404。提供器是惰性的（插件在 listen 后才加载）。
      this.services.plugins.setReservedRpcProvider(() => new Set(registered.handlers.keys()));
      const protocol = new RpcProtocolGuard();
      this.dispatcher = new RpcDispatcher({
        handlers: registered.handlers,
        notifier: {
          send: (message) => {
      if (!jsonRpc.isCall(message) || jsonRpc.isRequest(message)
        || protocol.notification(message.method, message.params ?? {})) {
              options.transport.send(message);
            }
          },
        },
        protocol,
        ownership,
        lifecycle: this.lifecycle,
        pluginHandlerOf: (method) => this.services.plugins.rpcHandlerOf(method),
        onError: (error) => this.recordFailure(error),
      });
      if (options.automations !== undefined && ownership.role === 'owner') {
        // M30 双定时器统一：注入的 ServerAutomations 自带调度核心（RoutineScheduler，
        // scope='server'）与执行语义（先落 lastRun / 单条失败可观测 / 防重入）。
        this.automationScheduler = options.automations;
        this.automationScheduler.start(async (automation) => {
          await this.services.turns.createThread({ prompt: automation.prompt });
        });
      }
      const contextual = options.transport as typeof options.transport & {
        onMessageWithContext?: (
          callback: (message: RpcMessage, context?: AppRequestContext) => void,
        ) => void;
      };
      if (contextual.onMessageWithContext !== undefined) {
        contextual.onMessageWithContext((message, context) => void this.handle(message, context));
      } else {
        options.transport.onMessage((message) => void this.handle(message));
      }
    this.ownership = ownership;
      this.lifecycle.registerComponent('operations', () => this.services.operations.isHealthy);
      this.lifecycle.registerComponent('storage', () => !this.storage.closed);
      this.lifecycle.registerComponent('workspaceOwner', () =>
        ownership.role === 'read-only' ? true : ownership.status().held,
      );
      this.lifecycle.registerComponent('bridge', () => options.transport !== undefined);
      this.lifecycle.markReady();
      this.services.recoverOperations();
      this.initializeObservability(options);
      // 启动时异步探测一次当前 active 厂商（fire-and-forget，不阻塞 listen）。
      // 解决「页面刷新时模型下拉只有当前选中那一个」#OBS-4：探测拿到真实 /v1/models 后
      // 注入 probeCache，UI 重新拉 model.catalog 就能列出厂商全部模型。
      void this.warmActiveProvider();
    } catch (error) {
      storage?.close();
      this.lifecycle.markFailed(error instanceof Error ? error.message : String(error));
      ownership.release();
      throw error;
    }
  }

  /** 可选本地观测装配：日志目录失败只降级，不阻断业务启动。 */
  private initializeObservability(options: AppServerOptions): void {
    const home = options.runtimeHome === undefined ? AttestHome.dir() : resolve(options.runtimeHome);
    try {
      this.runtimeLog = new RuntimeLogWriter({ directory: join(home, 'logs') });
    } catch {
      this.runtimeLog = undefined;
    }
    const configStore = this.services.configStore;
    const configPaths = configStore.sourcePaths();
    this.diagnosticService = DiagnosticsService.forRuntime({
      lifecycle: this.lifecycle,
      storage: this.storage,
      metrics: options.metrics,
      ...(this.runtimeLog === undefined ? {} : { logWriter: this.runtimeLog }),
      errors: this.recentErrors,
      runtimeHome: home,
      logsDirectory: join(home, 'logs'),
      config: {
        ...configPaths,
        autoApprove: configStore.autoApprove,
        load: () => configStore.fileConfig(),
      },
    });
  }

  /** 记录失败摘要与结构化错误日志（不含 payload/凭据；失败静默）。 */
  private recordFailure(error: unknown): void {
    let record: ReturnType<RecentErrorBuffer['record']>;
    try {
      record = this.recentErrors.record(error);
    } catch {
      return;
    }
    this.runtimeLog?.log('error', 'runtime.error', {
      ...(record.code === undefined ? {} : { code: record.code }),
      ...(record.category === undefined ? {} : { category: record.category }),
      ...(record.retryable === undefined ? {} : { retryable: record.retryable }),
      ...(record.name.length > 0 ? { errorName: record.name } : {}),
    });
  }

  /** 当前进程诊断摘要（只读；未完成装配时返回 undefined）。 */
  public diagnostics(): ReturnType<DiagnosticsService['generate']> | undefined {
    return this.diagnosticService?.generate();
  }

  /** 最近一次关闭编排结果；尚未关闭时为 undefined。 */
  public lastDrainReport(): DrainReport | undefined {
    return this.drainReport;
  }

  /**
   * 处理入站消息。
   * @param message 入站 RPC 消息（非请求或未知方法按协议回错误响应）。
   * @returns 处理完成（响应已写回传输层）后 resolve，无载荷。
   */
  protected async handle(message: RpcMessage, supplied?: AppRequestContext): Promise<void> {
    await this.dispatcher.handle(message, supplied);
  }

  /**
   * 暖当前 active 厂商的 /v1/models 缓存。失败静默（probeCache 不被覆盖，UI 用兜底清单）。
   * @returns 探测完成后 resolve，无载荷（结果写入 modelCatalog 的 probeCache）
   */
  private async warmActiveProvider(): Promise<void> {
    if (this.isReadOnly()) return;
    try {
      // 只探测当前 active 厂商（按 baseUrl 严格匹配 → 否则按 modelAdapter 匹配第一个有 key 的预设），
      // 不全表扫 7 个厂商，避免启动慢、流量浪费。
      const file = this.services.configStore.fileConfig();
      const keys = file.providerKeys ?? {};
      const topKey = typeof file.apiKey === 'string' ? file.apiKey : undefined;
      // 生效目录含用户 `providerPresets` 覆盖：自建厂商配了 Key 也应被暖一遍。
      const presets = providerPresets.resolve(file.providerPresets);
      const matched =
        presets.find((p) => typeof file.baseUrl === 'string' && file.baseUrl === p.baseUrl) ??
        // 注意：必须要求该厂商在 providerKeys 或顶层 apiKey 中有 key，否则探测无意义（无凭据）。
        presets.find(
          (p) =>
            p.adapter === file.modelAdapter && (topKey !== undefined || keys[p.id] !== undefined),
        );
      const target = matched?.id;
      // 没匹配到厂商（纯 mock 或无凭据）就什么都不做，避免无意义探测。
      if (target === undefined) return;
      await this.services.modelCatalog.probe({ provider: target });
    } catch {
      // 静默失败：探测走 HTTP，UI 后台再点「检测」按钮也能补。
    }
  }

  /**
   * 启动阶段加载已安装插件（闭环 G-B：市场安装 → 运行时可用）。
   * @returns 加载完成后 resolve，无载荷。
   */
  public async loadPlugins(): Promise<void> {
    if (this.isReadOnly()) return;
    await this.services.plugins.load();
  }

  /**
   * 登记插件就绪 Promise（启动优化，2026-10-25）：把加载放到 listen 之后并行跑，
   * 真正需要插件的回合在开始时 await 这道闸门，语义不变。
   * @param ready 插件与 Profile 都完成的 Promise（失败应自行 catch，闸门不向回合抛错）。
   */
  public setPluginsReady(ready: Promise<void>): void {
    this.services.setPluginsReady(ready);
  }

  /**
   * 应用插件集 Profile（CLI --plugin-profile / 编程入口复用）。
   * @param profile 插件集档案（启用的插件与来源配置）。
   * @returns 应用结果（成功 / 失败明细）。
   */
  public async applyPluginProfile(profile: PluginProfile): Promise<ApplyProfileResult> {
    if (this.isReadOnly()) return { activated: [], deactivated: [], installed: [], missing: [] };
    return this.services.applyPluginProfile(profile);
  }

  /**
   * 当前生效的工作区根（#OBS-11）：HTTP /files 路由与 RPC fs.read 共用。
   * @returns 当前工作区根目录路径。
   */
  public effectiveWorkspace(): string {
    return this.services.effectiveWorkspace();
  }

  /** 当前实例运行角色与工作区所有权摘要（健康/诊断用）。 */
  public ownershipStatus(): ReturnType<WorkspaceOwnership['status']> {
    return this.ownership.status();
  }

  /** 当前实例是否只读。 */
  public isReadOnly(): boolean {
    return this.ownership.role === 'read-only';
  }

  /**
   * 优雅收尾：取消全部在跑回合并等待其落盘（最多 5s）。
   *
   * 2026-10-21：`serve` 的 SIGINT 收尾此前只 `server.close()`，在飞回合被直接掐断，
   * EventPersister 的 200ms write-behind 窗口与回合末 flush 都来不及跑。这里先发
   * `'shutdown'` 取消（模型 fetch 被 abort → 回合走 finally flush + save），再等
   * runningSessionIds 清空；超时则如实放弃等待（不无限挂住 Ctrl-C）。
   * @returns 等待结束（无论是否全部收尾）后 resolve。
   */
  public async shutdown(): Promise<void> {
    if (this.shutdownPromise !== undefined) return this.shutdownPromise;
    this.shutdownPromise = this.performShutdown();
    return this.shutdownPromise;
  }

  /**
   * 分阶段关闭：停调度 → 摘流 → 取消并结算操作/交付/影响 → 等待回合落盘 → 关插件与租约 → 关存储。
   * 各阶段由同一个 DrainController 共享总预算；超时或必要阶段失败如实标记 failed，存储仍必须关闭。
   */
  private async performShutdown(): Promise<void> {
    this.lifecycle.beginDrain('shutdown');
    const budgetMs = this.shutdownBudgetMs;
    const scheduler = this.automationScheduler;
    const drain = new DrainController({
      ...(budgetMs === undefined ? {} : { budgetMs }),
      steps: [
        { name: 'stop-scheduler', required: true, run: () => { scheduler?.stop(); } },
        { name: 'mark-stopping', required: true, run: () => { this.lifecycle.markStopping(); } },
        { name: 'cancel-runtime', required: true, run: () => { this.services.runtime.cancelAll('shutdown'); } },
        { name: 'abort-graphs', required: true, run: () => { this.services.graphRuns.abortMatching(''); } },
        { name: 'settle-operations', required: true, run: () => this.services.closeOperations() },
        { name: 'settle-deliveries', required: true, run: () => this.services.closeDeliveries() },
        { name: 'settle-impact', required: true, run: () => this.services.closeImpact() },
        { name: 'wait-for-turns', required: true, run: (signal) => this.waitForActiveTurns(signal) },
        { name: 'release-session-leases', required: true, run: () => { this.services.closeSessionLeases(); } },
        { name: 'stop-plugins', required: true, run: () => this.services.plugins.shutdown() },
        { name: 'close-secrets', required: true, run: () => this.services.closeSecrets?.() },
      ],
    });
    try {
      const report = await drain.run();
      this.drainReport = report;
      this.runtimeLog?.log(report.ok ? 'info' : 'warn', 'shutdown.drain', {
        ok: report.ok,
        timedOut: report.timedOut,
        elapsedMs: report.elapsedMs,
        budgetMs: report.budgetMs,
        completed: report.steps.filter((step) => step.status === DRAIN_STATUS.completed).length,
        incomplete: report.steps.filter((step) => step.status !== DRAIN_STATUS.completed).length,
      });
      if (!report.ok && this.lifecycle.current !== 'stopped' && this.lifecycle.current !== 'failed') {
        this.lifecycle.markFailed('shutdown_incomplete');
      }
    } finally {
      await this.services.closeSecrets?.();
      // 关闭存储不可被超时跳过；未完成的运行期操作已在 DrainController 各阶段尝试收尾。
      this.services.closeStorage();
      this.runtimeLog?.close();
      this.ownership.release();
      if (this.lifecycle.current === 'stopping' || this.lifecycle.current === 'draining') this.lifecycle.finishStopped();
    }
  }

  /** 等待在飞回合落盘；共享预算耗尽中止 signal 后立即退出轮询。 */
  private async waitForActiveTurns(signal: AbortSignal): Promise<void> {
    while (
      !signal.aborted &&
      (this.services.runtime.runningSessionIds().length > 0 || this.services.activeTurns.size > 0)
    ) {
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          resolve();
        };
        const timer = setTimeout(done, 50);
        timer.unref?.();
        signal.addEventListener('abort', done, { once: true });
      });
    }
  }
}

// 类型面提示：模块经 AppServerOptions.modules 注入（见 appServerState.ts）。

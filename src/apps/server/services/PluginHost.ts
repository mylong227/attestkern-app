import { NOTIFY } from '@attestkern/app-contracts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppText } from '../../i18n/AppText.ts';
import { AppError } from '../runtime/AppError.ts';
import { Container } from '../../../host/kernel/core.ts';
import { ServiceKeys } from '../../composition/Runtime.ts';
import { PluginManager } from '../../../host/kernel/plugin.ts';
import { PluginLoader } from '../../../host/kernel/plugin.ts';
import { PluginHostPermissions } from './PluginHostPermissions.ts';
import { PluginCapabilityManifest } from './security/PluginCapabilityManifest.ts';
import { PluginCapabilityRegistry } from './security/PluginCapabilityRegistry.ts';
import { PluginProfileStore,
  type PluginProfile,
  type ApplyProfileResult, } from '../../../host/kernel/plugin.ts';
import type { PluginRegistry } from '../../../host/kernel/plugin.ts';
import { jsonRpc } from '../../../host/kernel/runtime.ts';
import type { Transport } from '../../../host/kernel/runtime.ts';
import type { ResolvedConfig } from '../../../host/kernel/contracts.ts';

/** 插件宿主依赖。 */
export interface PluginHostDeps {
  /** 插件安装目录（undefined 表示插件系统未启用）。 */
  readonly pluginsDir: string | undefined;
  /** 基础解析配置（取其标准端口实例装进插件容器）；切换工作区后实时求值。 */
  readonly baseConfig: () => ResolvedConfig;
  /** JSON-RPC 传输（plugin.* 通知）。 */
  readonly transport: Transport;
  /** 插件注册表（未注入则不暴露市场能力）。 */
  readonly registry: PluginRegistry | undefined;
  /** 错误消息提取（复用 server 的统一口径）。 */
  readonly messageOf: (error: unknown) => string;
}

/**
 * 插件宿主：负责插件容器装配、已安装插件加载（幂等）与插件集 Profile 应用。
 *
 * 容器复用与 Agent 相同的标准端口实例，故插件注册进 `port.tools` 即对 Agent 可见。
 * 加载/应用的失败一律降级为 `plugin.loadError` / `profile.error` 通知，不抛出中断启动。
 */
export class PluginHost {
  /** 宿主依赖（插件目录、配置来源、传输、注册表与错误口径）。 */
  private readonly deps: PluginHostDeps;
  /** 插件容器管理器（ensure 后就绪；未启用目录时保持 undefined）。 */
  private pluginManager: PluginManager | undefined;
  /** 宿主保留 RPC 方法集提供器（setReservedRpcProvider 注入；惰性求值）。 */
  private reservedRpcProvider: (() => ReadonlySet<string>) | undefined;
  /** 在飞加载 Promise（并发合流，见 `ensure` 注释）。 */
  private readyPromise: Promise<void> | undefined;
  /** W11 运行时能力注册表：已加载 manifest 的声明、撤销与审计。 */
  private readonly capabilities = new PluginCapabilityRegistry();

  /**
   * @param deps 插件目录、配置来源、传输、注册表与错误口径
   */
  public constructor(deps: PluginHostDeps) {
    this.deps = deps;
  }

  /** 插件管理器；未配置目录或尚未初始化时为 undefined。 */
  public get manager(): PluginManager | undefined {
    return this.pluginManager;
  }

  /** 插件安装目录。 */
  public get dir(): string | undefined {
    return this.deps.pluginsDir;
  }

  /**
   * 重载尚未加载的已安装插件，并登记本次新加载插件的能力声明。
   * @param onError 每个插件加载失败的通知接收器。
   * @returns 本次新加载的插件目录名。
   */
  public async reloadInstalled(onError?: (name: string, error: unknown) => void): Promise<string[]> {
    await this.ensure();
    const pluginsDir = this.deps.pluginsDir;
    const manager = this.pluginManager;
    if (pluginsDir === undefined || manager === undefined) return [];
    const config = this.deps.baseConfig();
    const loaded = await PluginLoader.loadInstalledPlugins(
      manager,
      pluginsDir,
      (name, error) => onError?.(name, error),
      undefined,
      config.workspaceRoot,
    );
    this.reconcileCapabilities(pluginsDir, manager.names());
    return [...loaded];
  }

  /**
   * 宿主统一移除插件：已加载成员由内核守卫拒绝；成功移除磁盘后对账残留能力/审计授予。
   * @param name 插件目录/清单名。
   * @returns 无返回值；失败保持旧文件和原授予。
   */
  public async remove(name: string): Promise<void> {
    await this.ensure();
    const registry = this.deps.registry;
    const pluginsDir = this.deps.pluginsDir;
    if (registry === undefined || pluginsDir === undefined) {
      throw AppError.unavailable(AppText.t('插件系统未初始化（serve 需注入 registry/pluginsDir）'));
    }
    await registry.remove(name, (candidate) => this.pluginManager?.names().includes(candidate) === true);
    this.reconcileCapabilities(pluginsDir, this.pluginManager?.names() ?? []);
  }

  /** 插件运行时能力注册表（宿主/管理面读取状态或执行撤销的唯一入口）。 */
  public get capabilityRegistry(): PluginCapabilityRegistry {
    return this.capabilities;
  }

  /**
   * 撤销插件能力并立即生效：之后该插件贡献的 RPC 调用在下一次分发时被拒绝。
   * @param pluginId 插件目录/清单名。
   * @param permission 缺省撤销全部能力；给定时仅撤销单项。
   */
  public revokePluginCapabilities(
    pluginId: string,
    permission?: Parameters<PluginCapabilityRegistry['revoke']>[1],
  ): void {
    this.capabilities.revoke(pluginId, permission);
  }

  /**
   * 注入「宿主保留 RPC 方法集」提供器（内核/内置模块面；插件 registerRpc 同名即失败）。
   * 必须在 AppServer 注册完内置模块后调用（惰性提供器在插件 apply 期才求值，时序安全）。
   * @param provider 返回当前全部内置方法名的惰性提供器。
   */
  public setReservedRpcProvider(provider: () => ReadonlySet<string>): void {
    this.reservedRpcProvider = provider;
    this.pluginManager?.setReservedRpcProvider(provider);
  }

  /**
   * 查询插件贡献的 RPC 处理器（分发兜底用；管理器未就绪或方法不存在都回 undefined）。
   * @param method RPC 方法名。
   */
  public rpcHandlerOf(
    method: string,
  ): ((params: Record<string, unknown>) => Promise<unknown>) | undefined {
    const handler = this.pluginManager?.rpcHandlerOf(method);
    if (handler === undefined) return undefined;
    const owner = this.pluginManager?.rpcMethods().find((entry) => entry.method === method);
    if (owner === undefined) return undefined;
    // W11：每次分发都重新判定 rpc.register；撤销后下一次调用立即失败（forbidden）。
    const decision = this.capabilities.check(owner.plugin, 'rpc.register');
    if (!decision.allowed) {
      throw AppError.forbidden(
        `Plugin capability denied: ${owner.plugin} -> rpc.register (${decision.reason})`,
      );
    }
    return handler;
  }

  /** 插件贡献的 RPC 方法清单（`rpc.list` 内省用；管理器未就绪为空表）。 */
  public pluginRpcMethods(): readonly { method: string; plugin: string }[] {
    return (this.pluginManager?.rpcMethods() ?? []).filter(
      (entry) => this.capabilities.check(entry.plugin, 'rpc.register').allowed,
    );
  }

  /**
   * 启动阶段加载已安装插件（闭环 G-B：市场安装 → 运行时可用）。
   * @returns 加载完成后 resolve，无载荷（失败降级为 plugin.loadError 通知）。
   */
  public async load(): Promise<void> {
    await this.ensure();
  }

  /**
   * 初始化插件容器并加载已安装插件（幂等）。
   * @returns 就绪后 resolve，无载荷。
   */
  public async ensure(): Promise<void> {
    // 在飞合流（2026-09-26 审计 X1）：原实现先置 `ready = true` 再 await 加载，于是并发的
    // `plugins.list` / `profile.apply` 会在**加载尚未完成**时就看到 `ready` 并读到半加载的系统
    // （插件管理器刚建好、插件还没进来）。改为缓存同一个在飞 Promise：并发调用共享同一次加载，
    // 且都在它 settle 之后才返回。
    this.readyPromise ??= this.loadOnce();
    return this.readyPromise;
  }

  /**
   * 真正执行一次加载（由 {@link PluginHost.ensure} 的在飞 Promise 独占调用）。
   * @returns 加载完成后 resolve，无载荷。
   */
  private async loadOnce(): Promise<void> {
    const pluginsDir = this.deps.pluginsDir;
    if (pluginsDir === undefined) {
      return;
    }
    try {
      const config = this.deps.baseConfig();
      const container = new Container();
      container.register(ServiceKeys.model, config.model);
      container.register(ServiceKeys.tools, config.tools);
      container.register(ServiceKeys.storage, config.storage);
      container.register(ServiceKeys.events, config.events);
      container.register(ServiceKeys.sandbox, config.sandbox);
      container.register(ServiceKeys.approvals, config.approvals);
      // 权限白名单（2026-10-27 审计收口）：默认只授非危险权限；危险能力须
      // ATTESTKERN_PLUGIN_PERMISSIONS 显式授予。声明超白名单的插件在 register 阶段被拒。
      const manager = new PluginManager(container, PluginHostPermissions.resolve());
      // RPC 保留面（2026-11）：内置方法名提供器可能在宿主构造后才登记，惰性注入。
      if (this.reservedRpcProvider !== undefined) {
        manager.setReservedRpcProvider(this.reservedRpcProvider);
      }
      this.pluginManager = manager;
      const loaded = await PluginLoader.loadInstalledPlugins(
        manager,
        pluginsDir,
        (name, error) => this.notifyLoadError({ name, error: this.deps.messageOf(error) }),
        undefined,
        config.workspaceRoot,
      );
      if (loaded.length > 0) {
        this.deps.transport.send(jsonRpc.notify(NOTIFY.plugin.loaded, { names: loaded }));
      }
      this.reconcileCapabilities(pluginsDir, manager.names());
    } catch (error) {
      this.notifyLoadError({ error: this.deps.messageOf(error) });
    }
  }

  /**
   * 把已加载插件的磁盘 manifest 登记进运行时能力注册表。
   * 解析失败或未声明的插件按空能力登记（fail-closed），不影响其余插件。
   * @param pluginsDir 插件根目录。
   * @param names 本次加载成功的插件目录名。
   */
  private registerCapabilities(pluginsDir: string, names: readonly string[]): Set<string> {
    const registeredIds = new Set<string>();
    for (const directoryName of names) {
      let pluginId = directoryName;
      let manifest: PluginCapabilityManifest = PluginCapabilityManifest.empty();
      try {
        const raw: unknown = JSON.parse(readFileSync(this.manifestPathOf(pluginsDir, directoryName), 'utf8'));
        pluginId = this.declaredPluginName(raw, directoryName);
        manifest = PluginCapabilityManifest.parse(raw);
      } catch {
        manifest = PluginCapabilityManifest.empty();
      }
      try {
        // 声明变化且未确认时 registry 抛 conflict：保留旧授予，绝不静默升级授权。
        this.capabilities.install(pluginId, manifest);
      } catch {
        // 非法标识/未确认变更不阻断其余插件；该插件保持原授予或未登记 = 无能力。
      }
      registeredIds.add(pluginId);
    }
    // manager 中实际 owner（meta.name）与目录清单名可能不同：仅对尚无登记的
    // owner 补空能力（拒绝所有能力），不把别的清单授权错配给未知名称。
    for (const managerName of this.pluginManager?.names() ?? []) {
      if (registeredIds.has(managerName)) continue;
      if (this.capabilities.status(managerName).installed) {
        registeredIds.add(managerName);
        continue;
      }
      try {
        this.capabilities.install(managerName, PluginCapabilityManifest.empty());
        registeredIds.add(managerName);
      } catch {
        // 非法/不可登记的 owner 保持未登记 = 所有能力被拒绝。
      }
    }
    return registeredIds;
  }

  /** 登记当前存活插件的能力声明，并卸载已不在管理器内的陈旧授予。 */
  private reconcileCapabilities(pluginsDir: string, names: readonly string[]): void {
    const active = this.registerCapabilities(pluginsDir, names);
    for (const pluginId of this.capabilities.installedIds()) {
      if (!active.has(pluginId)) this.capabilities.uninstall(pluginId);
    }
  }

  /** 插件目录下的 manifest 路径。 */
  private manifestPathOf(pluginsDir: string, directoryName: string): string {
    return join(pluginsDir, directoryName, 'attestkern.plugin.json');
  }

  /**
   * 从不可信 manifest 对象中取出与内核 `PluginRegistry.sanitizeName` 同口径的名称。
   * 缺失/非法（含路径分隔符、过长）回退到目录名；目录名再由 registry 校验。
   */
  private declaredPluginName(raw: unknown, fallback: string): string {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fallback;
    const candidate: unknown = (raw as Record<string, unknown>)['name'];
    if (typeof candidate !== 'string') return fallback;
    return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(candidate) ? candidate : fallback;
  }

  /**
   * 停机：卸载全部插件（含远程 Worker 进程），释放工具与进程。
   * @returns 无返回值。
   */
  public async shutdown(): Promise<void> {
    try {
      await this.pluginManager?.disposeAll();
    } finally {
      this.pluginManager = undefined;
      for (const pluginId of this.capabilities.installedIds()) this.capabilities.uninstall(pluginId);
    }
  }

  /**
   * 应用插件集 Profile（CLI --plugin-profile / 编程入口复用本方法）。
   * @param profile 目标插件集
   * @returns 应用结果（安装/加载/卸载明细）
   */
  public async applyProfile(profile: PluginProfile): Promise<ApplyProfileResult> {
    await this.ensure();
    const registry = this.deps.registry;
    const manager = this.pluginManager;
    const pluginsDir = this.deps.pluginsDir;
    if (registry === undefined || manager === undefined || pluginsDir === undefined) {
      throw AppError.unavailable(AppText.t('插件系统未初始化（serve 需注入 registry/pluginsDir）'));
    }
    try {
      return await PluginProfileStore.applyProfile(manager, pluginsDir, registry, profile, {
        onInstall: (name) => this.notifyProfile('install', name),
        onLoad: (name) => this.notifyProfile('load', name),
        onUnload: (name) => this.notifyProfile('unload', name),
        workspaceRoot: this.deps.baseConfig().workspaceRoot,
        onError: (name, error) =>
          this.deps.transport.send(
            jsonRpc.notify(NOTIFY.profile.error, { name, error: this.deps.messageOf(error) }),
          ),
      });
    } finally {
      // Profile 切换可能加载或卸载插件；即使部分步骤失败也以实际管理器成员对账授权。
      this.reconcileCapabilities(pluginsDir, manager.names());
    }
  }

  /**
   * 发送 plugin.loadError 通知（name 缺省时不带该字段）。
   * @param payload `{ name?, error }` — 出错插件名与错误描述。
   * @returns 无返回值。
   */
  private notifyLoadError(payload: { name?: string; error: string }): void {
    const body: Record<string, string> = { error: payload.error };
    if (payload.name !== undefined) {
      body['name'] = payload.name;
    }
    this.deps.transport.send(jsonRpc.notify(NOTIFY.plugin.loadError, body));
  }

  /**
   * 发送 profile.event 通知。
   * @param type 事件类型（install / load / unload）。
   * @param name 插件名。
   * @returns 无返回值。
   */
  private notifyProfile(type: 'install' | 'load' | 'unload', name: string): void {
    this.deps.transport.send(jsonRpc.notify(NOTIFY.profile.event, { type, name }));
  }
}

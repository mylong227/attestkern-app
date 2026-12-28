import { AppText } from '../../i18n/AppText.ts';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { configFile, type FileConfig } from '../../../host/kernel/config.ts';
import { ConfigError } from '../../../host/kernel/config.ts';
import { PortablePath } from '../../../host/kernel/util.ts';
import { PERSISTABLE_KEYS, SECTION_REPLACE_KEYS, MODEL_IDENTITY_KEYS } from './ConfigPersistKeys.ts';
import { ProviderPresets, type ProviderPreset } from './ProviderPresets.ts';
import { ProviderConfigService } from './ProviderConfigService.ts';
import { RuntimeRootConfigLoader } from './RuntimeRootConfigLoader.ts';
import { UserLevelConfigStore } from './UserLevelConfigStore.ts';
import { AppError } from '../runtime/AppError.ts';
import type { ModelCredentialStore } from './ModelCredentialStore.ts';
import { CredentialBackedModel } from './CredentialBackedModel.ts';
import { ModelRouterCredentials } from './ModelRouterCredentials.ts';

/**
 * 由 config.update 特殊动作**整段构造**的凭据/实例段：按段替换而非深合并。
 *
 * `providerKeys` 是普通对象，`mergeConfigs` 会递归合并 ⇒ 删除实例时 patch 里删掉的 Key
 * 会从旧 overrides 里复活（`config.get` 仍回传、probe/enable 仍可用已删凭据）。这两个段
 * 的 patch 恒由 applyProviderKeyPatch / applyProviderConfigPatch 基于完整现状构造，
 * 整段覆盖是它们的本意。注：落盘侧 providerKeys 走 persistSecrets 整段写，无需改。
 */
const SERVICE_KEY_SEGMENTS: readonly string[] = ['providerKeys', 'providerPresets'];

/**
 * bundle 补丁目录（相对工作区）。
 *
 * 内核 `ConfigFile.bundlePatchFiles` 是私有实现，这里按同一约定定位，仅用于计算缓存指纹；
 * 实际加载仍由内核完成。
 */
const BUNDLE_PATCH_DIR = join('.attestkern', 'bundle-patches');

/** bundle 补丁文件后缀（内核只读取 `.json`）。 */
const BUNDLE_PATCH_SUFFIX = '.json';

/** 配置存储依赖。 */
export interface ServerConfigStoreDeps {
  /** 启动时传入的可读配置摘要（字符串标识）。 */
  readonly displayConfig: Record<string, string>;
  /**
   * 项目级配置路径（`--config` 显式指定或启动时向上查找结果）。
   *
   * 注意语义：这里只是**读取**入口；文件不存在时视为「无项目层」而不是显式 `--config` 写错
   * （见 {@link fileConfig} 的 M53 说明）。写路径恒为用户级（见 {@link persist}）。
   */
  readonly configPath?: string | undefined;
  /** 启动时选中的配置 profile（与 serve 启动路径同一份指纹；缺省不叠加 profile）。 */
  readonly profile?: string | undefined;
  /** 启动标志 --auto-approve。 */
  readonly autoApprove: boolean;
  /** 启用厂商时的实测回调（写探测缓存）；探测失败不阻断启用。 */
  readonly probeProvider: (preset: ProviderPreset, key: string | undefined) => Promise<void>;
  /** 配置变更后回调（用于重建 Agent）。 */
  readonly onChanged: () => void;
  /**
   * 用户级配置的家目录覆盖（缺省 `os.homedir()`）。
   *
   * 存在理由：`fileConfig()` 现在走**分层加载**（见该方法注释），单测必须能在临时目录里造出
   * 「用户级 providerKeys + 项目级 model」两层，否则断言会渗进真实机器上的 `~/.attestkern/`。
   */
  readonly userHomedir?: string | undefined;
  /**
   * 完整归属根（显式 runtimeHome）：直接在该目录读写 `attestkern.json`，不追加 `.attestkern`。
   * 与 `userHomedir` 同时给出时，配置定位以本项为准；路径展开仍使用 `userHomedir`。
   */
  readonly runtimeConfigRoot?: string | undefined;
  /** Unified credential backend; isolated stores omit it and retain legacy file-only behavior. */
  readonly credentials?: ModelCredentialStore | undefined;
}

/**
 * 服务端配置存储：持有 UI 覆盖态（fieldOverrides）、持久化路径与 autoApprove 开关，
 * 对外提供「可读摘要（凭据打码）/ 生效文件配置 / 更新落盘 / 工作区列表与新增」。
 *
 * 所有落盘走 `configFile.save` 的归一化校验（fail-closed：非法枚举/类型直接抛错）。
 * 探测副作用（启用厂商）经注入的 `probeProvider` 回调完成——本类不直接依赖探测实现，
 * 保持「配置」与「模型」两个域的边界。
 */
export class ServerConfigStore {
  /** 存储依赖（摘要 / 初始路径 / autoApprove / 探测与变更回调）。 */
  private readonly deps: ServerConfigStoreDeps;
  /** 用户级配置通道（本机运行态 + 私密凭据的读写，见 {@link UserLevelConfigStore}）。 */
  private readonly userLevel: UserLevelConfigStore;
  /** 仅显式完整归属根需要应用侧用户层定位；普通启动继续走内核 loadLayered。 */
  private readonly runtimeRootConfigs = new RuntimeRootConfigLoader();
  /** 模板化接入配置服务（模板清单 + 实例 patch 计算，无状态）。 */
  private readonly providerConfigs = new ProviderConfigService();
  private readonly credentials: ModelCredentialStore | undefined;
  /** UI 经 config.update 写入的字段覆盖（落盘 + 实时合并进 fileConfig）。 */
  private overrides: Partial<FileConfig> = {};
  /**
   * 分层配置快照：以所有输入源的内容指纹为键。
   *
   * 为什么需要：`configFile.loadLayered` 每次读取用户级配置都会让内核新建 DPAPI 实例，
   * 重新启动 PowerShell 解密每个凭据字段（本机约 0.8s/次）。模型目录 / 配额这类只读路径
   * 每次 RPC 都可能重复读取，同一个同步事件循环里会阻塞其他请求。
   *
   * 缓存的是**分层结果**（不含 overrides）；overrides 每次仍重新合并，因此配置写入后
   * 立即生效。指纹覆盖用户级、项目级、trust、bundle 补丁与环境层，外部改文件也能发现；
   * 指定 profile 时可能经 extends 引入更多文件，直接绕过缓存（正确性优先）。
   */
  private layeredCache: { readonly fingerprint: string; readonly config: FileConfig } | undefined;

  /** 本次 `update` 里被显式清除的键（`persist` 落盘时据此删除，用完即清）。 */
  private clearedKeys: readonly string[] = [];
  /** 最后一次写盘路径（恒为用户级文件；`update` 回传 `saved` 用）。 */
  private path: string | undefined;
  /** 项目级配置的**读取**路径（启动时定位；本仓对项目文件只读不写，见 {@link persist}）。 */
  private readonly projectReadPath: string | undefined;
  /** autoApprove 开关运行态（update 可切换）。 */
  private auto: boolean;
  /**
   * 本次进程内是否改过「模型身份」（adapter / model / baseUrl / 凭据）。
   *
   * 存在理由（2026-12-13 设置全量审计）：启动时按文件配置装配的模型端口已套好
   * 重试/熔断/成本预算装饰链；`ModelCatalogService.resolveOverride()` 为了支持 UI 热切模型，
   * 会另建一个**裸适配器**。若配置其实没变也走裸适配器，用户配的熔断/预算就被静默绕过。
   * 因此只有真的改过模型身份才允许覆盖；重启后启动装配重新套装饰链。
   */
  private modelConfigDirty = false;
  /** Serializes asynchronous DPAPI preparation and persistence of update requests. */
  private updateQueue: Promise<void> = Promise.resolve();

  /** Provider-managed references reachable from one configuration view. */
  private secretReferencesIn(config: Partial<FileConfig>): Set<string> {
    const references = new Set<string>();
    if (CredentialBackedModel.isReference(config.apiKey)) references.add(config.apiKey);
    for (const value of Object.values(config.providerKeys ?? {})) {
      if (CredentialBackedModel.isReference(value)) references.add(value);
    }
    return references;
  }

  /** Replace plaintext candidates with opaque references before any JSON persistence. */
  private async protectModelSecrets(next: Partial<FileConfig>, created: string[]): Promise<void> {
    const credentials = this.credentials;
    if (credentials === undefined) return;
    const providerKeys = next.providerKeys;
    const protectedByPlaintext = new Map<string, string>();
    if (providerKeys !== undefined) {
      const protectedKeys: Record<string, string> = {};
      for (const [id, value] of Object.entries(providerKeys)) {
        if (typeof value !== 'string' || value === '') continue;
        const reference = credentials.isReference(value) ? value : await credentials.create('provider', value);
        if (!credentials.isReference(value)) {
          created.push(reference);
          if (!protectedByPlaintext.has(value)) protectedByPlaintext.set(value, reference);
        }
        Object.defineProperty(protectedKeys, id, { value: reference, enumerable: true, writable: true, configurable: true });
      }
      Object.defineProperty(next, 'providerKeys', { value: protectedKeys, enumerable: true, writable: true, configurable: true });
    }
    if (typeof next.apiKey === 'string' && next.apiKey !== '' && !credentials.isReference(next.apiKey)) {
      const matchingProvider = protectedByPlaintext.get(next.apiKey);
      const reference = matchingProvider ?? await credentials.create('top', next.apiKey);
      if (matchingProvider === undefined) created.push(reference);
      Object.defineProperty(next, 'apiKey', { value: reference, enumerable: true, writable: true, configurable: true });
    }
  }

  /**
   * Include durable user-level secrets that this update did not touch, so a
   * model-only save also migrates legacy plaintext and cannot erase prior keys.
   */
  private seedDurableSecrets(next: Partial<FileConfig>, cleared: readonly string[]): void {
    const durable = this.userLevel.load();
    for (const key of ['apiKey', 'providerKeys'] as const) {
      if (cleared.includes(key) || next[key] !== undefined) continue;
      const value = durable[key];
      if (value !== undefined) {
        Object.defineProperty(next, key, { value, enumerable: true, writable: true, configurable: true });
      }
    }
  }

  /**
   * @param deps 摘要、初始路径、autoApprove、探测回调与变更回调
   */
  public constructor(deps: ServerConfigStoreDeps) {
    this.deps = deps;
    this.projectReadPath = deps.configPath;
    this.auto = deps.autoApprove;
    this.userLevel = new UserLevelConfigStore(deps.userHomedir, deps.runtimeConfigRoot);
    this.credentials = deps.credentials;
  }

  /** 当前 autoApprove 开关（UI「工具全部自动放行」）。 */
  public get autoApprove(): boolean {
    return this.auto;
  }

  /** 模板化接入配置服务（模板清单 / 实例投影的单一入口）。 */
  public get providerConfigService(): ProviderConfigService {
    return this.providerConfigs;
  }

  /**
   * 本进程内是否改过模型身份（adapter / model / baseUrl / 凭据）。
   * @returns 改过为 true；未改（或重启后）为 false
   */
  public modelDirty(): boolean {
    return this.modelConfigDirty;
  }

  /**
   * True when effective configuration contains provider-managed model references.
   * @param file 已读取的生效文件配置；缺省时自行读取，调用方持有快照时可传入避免重复读取
   * @returns 含受管凭据引用时为 true
   */
  public hasManagedCredentials(file: FileConfig = this.fileConfig()): boolean {
    return this.secretReferencesIn(file).size > 0;
  }

  /**
   * UI 覆盖的 modelAdapter（无覆盖时 undefined）。
   * @returns 覆盖的适配器名；无覆盖返回 undefined。
   */
  public adapterOverride(): string | undefined {
    return this.overrides.modelAdapter;
  }

  /**
   * UI 覆盖的审批档位（无覆盖时 undefined）。
   * @returns 覆盖的审批档位名；无覆盖返回 undefined。
   */
  public approvalOverride(): string | undefined {
    return this.overrides.approval;
  }

  /**
   * 可读配置摘要（供 UI 设置面板；实时合并已落盘文件值与 UI 覆盖）。
   * apiKey/providerKeys 一律打码——凭据原文永不回传 UI。
   * @returns 合并后的配置对象（含 `autoApprove`）
   */
  public get(): unknown {
    const merged: Record<string, unknown> = {
      ...this.deps.displayConfig,
      ...this.fileConfig(),
      ...this.overrides,
      autoApprove: this.auto,
    };
    // 工作区必须报**实际运行根**（2026-10-06 第六十二轮真机 UI 跑测实测）：项目配置文件里落盘的
    // `workspace` 是 UI「上次选中工作区」的运行时状态，它会在上面的合并里**盖掉** displayConfig 的
    // 真实根 ⇒ 界面显示的"当前工作区"与实际跑的不是同一个（本机实测：serve 起在仓库，
    // config.get 却回 `D:\work\新项目`）。运行根本身早已被 runServe 钉死（那是第六十轮的修复），
    // 这里补的是**显示侧**——"显示 ≠ 实际"是本仓反复踩过的一类缺陷（2026-09-27 的
    // modelAdapter / reasoning 各一次）。UI 显式切换工作区仍以 overrides 优先（见 `workspace()`）。
    merged['workspace'] = this.workspace();
    if (typeof merged['apiKey'] === 'string' && merged['apiKey'] !== '') {
      merged['apiKey'] = ProviderPresets.maskKey(merged['apiKey']);
    }
    const pk = merged['providerKeys'];
    if (pk !== undefined && typeof pk === 'object' && !Array.isArray(pk)) {
      const masked: Record<string, string> = {};
      for (const [vendor, key] of Object.entries(pk as Record<string, unknown>)) {
        if (typeof key === 'string') masked[vendor] = ProviderPresets.maskKey(key);
      }
      merged['providerKeys'] = masked;
    }
    return merged;
  }

  /**
   * 生效的文件级配置：**分层加载**（用户级 → 项目级 → profile → bundle → 环境变量）+ UI 覆盖。
   *
   * **为什么要分层（2026-10-06 第六十二轮真机 UI 跑测实测的缺陷）**：本方法原先只读**项目级那一份**
   * （`configFile.load(configPath)`），于是用户级 `~/.attestkern/attestkern.json` 里的
   * `providerKeys` 在 RPC 面**完全不可见** ⇒ `model.probe` 与 `ModelCatalogService.resolveOverride()`
   * 在「用户级配 Key、项目级配 model」这种**最常见**的配置下抛
   * 「厂商 DeepSeek 未配置 API Key，无法启用（fail-closed）」，Web UI 一发真模型回合就在流里报错；
   * 而 CLI 执行路径（`execCli.loadDefaults`）与 serve 启动路径（`loadServeConfig`）都走分层、一切正常
   * —— 于是表现为「命令行能用、Web UI 不能用」。
   *
   * 这与 2026-09-27 修过的是**同一类**「用户级被静默忽略」，只是换了条通路（那次修的是启动路径，
   * 这次是 RPC 面）。回归判据见 `上游判据 serverConfigStoreLayering.test.ts（本仓未随迁）`。
   *
   * @returns 合并后的文件级配置。
   */
  public fileConfig(): FileConfig {
    const layered = this.layeredConfig();
    const merged = ConfigError.mergeConfigs(layered, this.overrides);
    this.replaceSections(merged, this.overrides);
    return merged;
  }

  /**
   * 读取分层配置；输入源未变化时复用上次解密后的快照。
   * @returns 内核合并后的文件级配置（不含 UI overrides）
   */
  private layeredConfig(): FileConfig {
    const fingerprint = this.layeredFingerprint();
    if (fingerprint !== undefined && this.layeredCache?.fingerprint === fingerprint) {
      return this.layeredCache.config;
    }
    const loaded = this.loadLayeredConfig();
    this.layeredCache = fingerprint === undefined ? undefined : { fingerprint, config: loaded };
    return loaded;
  }

  /**
   * 实际执行分层加载（缓存未命中时）。
   * @returns 内核分层加载结果
   */
  private loadLayeredConfig(): FileConfig {
    // 2026-11-14（M53 fail-closed 对接）：`configFilePath()` 可能只是「按工作区推断」的目标路径；
    // 项目级文件不存在时必须当作「无项目层」交给内核继续，而不是当显式 `--config` 报错
    //（否则只有用户级配置的机器上 `config.get` 直接失败、setup 全红）。
    const projectPath = this.configFilePath();
    return this.deps.runtimeConfigRoot !== undefined
      ? this.runtimeRootConfigs.load({
          workspace: this.workspace(),
          root: resolve(this.deps.runtimeConfigRoot),
          ...(existsSync(projectPath) ? { configPath: projectPath } : {}),
          ...(this.deps.profile !== undefined ? { profile: this.deps.profile } : {}),
        })
      : configFile.loadLayered({
          workspace: this.workspace(),
          ...(existsSync(projectPath) ? { configPath: projectPath } : {}),
          ...(this.deps.profile !== undefined ? { profile: this.deps.profile } : {}),
          ...(this.deps.userHomedir !== undefined ? { userHomedir: this.deps.userHomedir } : {}),
          // RPC 面与启动路径同一条信任边界：未信任工作区的 approval/sandbox/baseUrl/mcpServers
          // 不能因为「UI 读了一次配置」就重新出现。
          trust: { grant: false },
        });
  }

  /**
   * 计算分层配置的输入源指纹（内容哈希），用于判断快照是否仍可复用。
   * @returns SHA-256 指纹；指定 profile 时返回 undefined（绕过缓存）
   */
  private layeredFingerprint(): string | undefined {
    if (this.deps.profile !== undefined) return undefined;
    const workspace = this.workspace();
    const configuredProjectPath = resolve(this.configFilePath());
    const runtimeRoot = this.deps.runtimeConfigRoot;
    // 与内核 loadLayered 同口径：显式路径存在时用显式路径，否则普通模式从工作区向上查找。
    const projectPath = existsSync(configuredProjectPath)
      ? configuredProjectPath
      : runtimeRoot === undefined
        ? configFile.find(workspace)
        : undefined;
    const userConfigPath = this.userLevel.path();
    const inputs: string[] = [
      runtimeRoot === undefined ? 'host' : `runtime:${resolve(runtimeRoot)}`,
      workspace,
      ServerConfigStore.canonicalPath(workspace),
      configuredProjectPath,
      projectPath === undefined ? '' : resolve(projectPath),
      ServerConfigStore.configFileDigest(userConfigPath),
      JSON.stringify(ConfigError.readEnvConfig()),
      ServerConfigStore.bundlePatchDigest(workspace),
    ];
    if (runtimeRoot === undefined) {
      // 普通模式的项目/工作区层受本机信任状态过滤；trust.json 变化必须让快照失效。
      inputs.push(ServerConfigStore.configFileDigest(join(dirname(userConfigPath), 'trust.json')));
    }
    if (projectPath !== undefined) {
      inputs.push(ServerConfigStore.configFileDigest(projectPath));
    }
    return createHash('sha256').update(inputs.join('\u0000')).digest('hex');
  }

  /**
   * bundle 补丁输入摘要：文件名与原始内容都参与（工作区信任指纹也按同一组输入计算）。
   * @param workspace 当前工作区根
   * @returns 目录/文件内容摘要；目录缺失或不可读时返回可区分状态
   */
  private static bundlePatchDigest(workspace: string): string {
    const directory = join(workspace, BUNDLE_PATCH_DIR);
    let names: string[];
    try {
      names = readdirSync(directory)
        .filter((name) => name.endsWith(BUNDLE_PATCH_SUFFIX))
        .sort();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return `bundle-unreadable:${code ?? 'unknown'}`;
    }
    const digest = createHash('sha256');
    for (const name of names) {
      digest.update(name);
      digest.update('\u0000');
      digest.update(ServerConfigStore.configFileDigest(join(directory, name)));
      digest.update('\u0000');
    }
    return digest.digest('hex');
  }

  /**
   * 规范化路径（解析 symlink/junction）。工作区信任按 realpath 建索引，
   * 因此缓存键必须包含规范路径；路径不存在时回退到 resolve。
   * @param path 待规范化路径
   * @returns realpath 或 resolve 结果
   */
  private static canonicalPath(path: string): string {
    try {
      return realpathSync.native(path);
    } catch {
      return resolve(path);
    }
  }

  /**
   * 配置文件内容摘要；缺失或不可读也作为可区分状态参与指纹。
   * @param path 配置文件绝对路径
   * @returns 内容 SHA-256 或错误码标记
   */
  private static configFileDigest(path: string): string {
    try {
      return createHash('sha256').update(readFileSync(path)).digest('hex');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return `unreadable:${code ?? 'unknown'}`;
    }
  }

  /** 用户配置路径与存在的项目层路径（只读摘要；不包含凭据或解析后的配置值）。 */
  public sourcePaths(): { readonly sources: readonly string[]; readonly userConfigPath: string; readonly projectConfig?: string } {
    const userConfigPath = this.userLevel.path();
    const candidate = this.projectReadPath ?? this.deps.displayConfig['workspace'] ?? process.cwd();
    const discovered = this.projectReadPath !== undefined
      ? resolve(this.projectReadPath)
      : existsSync(join(candidate, configFile.FILE_NAME)) ? resolve(candidate, configFile.FILE_NAME) : undefined;
    const projectConfig = discovered !== undefined && existsSync(discovered) ? discovered : undefined;
    const sources = [userConfigPath, ...(projectConfig === undefined ? [] : [projectConfig])];
    return {
      sources,
      userConfigPath,
      ...(projectConfig === undefined ? {} : { projectConfig }),
    };
  }

  /**
   * 当前生效工作区根目录（UI 覆盖优先，回退启动参数 → cwd）。
   * @returns 工作区根目录路径。
   */
  public workspace(): string {
    const root = this.overrides.workspace ?? this.deps.displayConfig['workspace'] ?? process.cwd();
    return ServerConfigStore.absoluteProjectPath(root, this.deps.userHomedir);
  }

  /**
   * 工作区列表（UI「添加项目」维护）：已落盘列表 ∪ 当前生效工作区，去重保序。
   * @returns `{ current: string; workspaces: string[] }`
   */
  public workspaces(): { current: string; workspaces: string[] } {
    const saved = (this.fileConfig().workspaces ?? []).map((entry) =>
      ServerConfigStore.absoluteProjectPath(entry, this.deps.userHomedir),
    );
    const current = this.workspace();
    return { current, workspaces: [...new Set([current, ...saved])] };
  }

  /**
   * 把配置里的项目路径展开成本机绝对路径。
   *
   * 为什么需要：用户级配置按可移植形态**写作** `~/…`（见 `UserLevelConfigStore.persistLocalState`），
   * 但 `configFile.load` 只做扁平化、不展开模板；不在这里展开的话，列表里的 `~/work/x` 会被
   * `resolve()` 当成「cwd/~/work/x」——切换/移除家目录下的项目会直接报「目录不存在」。
   * @param entry 配置里的路径（`~/…` / `$VAR` / `%VAR%` / 绝对路径）
   * @param userHomedir 用户级家目录覆盖（单测隔离用；缺省 `os.homedir()`）
   * @returns 本机绝对路径
   */
  /** 将调用方或配置给出的项目路径展开为本机绝对路径（与列表返回、落盘匹配同源）。 */
  public projectPath(raw: string): string {
    return ServerConfigStore.absoluteProjectPath(raw, this.deps.userHomedir);
  }

  private static absoluteProjectPath(entry: string, userHomedir: string | undefined): string {
    return resolve(PortablePath.expand(entry, userHomedir));
  }

  /**
   * 更新服务端配置：autoApprove 切换 + 持久化 FileConfig 字段到 attestkern.json。
   * 特殊动作参数（不落盘，消费后即弃）：
   *   setProviderKey: { vendor, key } —— 单厂商 Key 原子合并/清除（UI 只持有打码值，不能整表替换）。
   *   enableProvider: string（配合 model 选模型）—— 一键启用厂商：写 modelAdapter/baseUrl/model/apiKey。
   * @param params RPC 参数
   * @returns `{ ok: true; saved: string|undefined; autoApprove: boolean }`
   */
  public async update(params: Record<string, unknown>): Promise<unknown> {
    const pending = this.updateQueue.then(() => this.applyUpdate(params));
    this.updateQueue = pending.then(() => undefined, () => undefined);
    return pending;
  }

  /** Apply one ordered configuration update; only async updates share DPAPI preparation. */
  private async applyUpdate(params: Record<string, unknown>): Promise<unknown> {
    const aa = params['autoApprove'];
    const patch: Record<string, unknown> = {};
    const cleared: string[] = [];
    for (const key of PERSISTABLE_KEYS) {
      const value = params[key];
      if (value === null) {
        // `null` = **显式清除覆盖**（回落厂商默认/文件配置）。
        // 为什么必须有这条：此前 undefined 是 no-op、空串会被原样写盘并把 `baseUrl` 覆写成 ''
        // （破坏厂商端点拼装）、null 会被持久化成 null（同样炸）⇒ UI 上「清空」根本做不到。
        cleared.push(key);
        continue;
      }
      if (value !== undefined) {
        patch[key] = value;
      }
    }
    this.applyProviderKeyPatch(params, patch);
    this.applyProviderConfigPatch(params, patch, cleared);
    await this.applyEnableProvider(params, patch);
    // 模型身份（adapter/model/baseUrl/凭据）是否在本次更新里变化：只在**落盘成功**后置脏，
    // 落盘失败回滚时不能让运行时误以为模型已变（否则会切到裸适配器、绕过装饰链）。
    const changesModelIdentity =
      MODEL_IDENTITY_KEYS.some((key) => key in patch) ||
      cleared.some((key) => MODEL_IDENTITY_KEYS.includes(key));
    if (Object.keys(patch).length > 0 || cleared.length > 0) {
      // 先构造候选、落盘成功后才提交内存（2026-09-26 审计 S22）：`persist()` 会经
      // `normalizeConfig` 校验并可能抛错，旧实现**先改内存再落盘** ⇒ 抛错时 UI/内存已显示新配置，
      // 而磁盘与在跑的 Agent 仍是旧配置（且 clearedKeys 残留到下次写入），形成静默不一致。
      const previousReferences = this.secretReferencesIn(this.userLevel.load());
      const next = this.mergeUpdateCandidate(patch, cleared);
      if (this.credentials !== undefined) this.seedDurableSecrets(next, cleared);
      const createdReferences: string[] = [];
      let protectedSecrets:
        | { readonly apiKey: string | undefined; readonly providerKeys: Record<string, string> | undefined }
        | undefined;
      try {
        if (this.credentials !== undefined) {
          await this.protectModelSecrets(next, createdReferences);
          protectedSecrets = { apiKey: next.apiKey, providerKeys: next.providerKeys };
        }
        // Preserve synchronous workspace mutations that completed during DPAPI preparation.
        const committed = this.mergeUpdateCandidate(patch, cleared);
        if (protectedSecrets !== undefined) {
          for (const key of ['apiKey', 'providerKeys'] as const) {
            const value = protectedSecrets[key];
            if (value === undefined) delete committed[key];
            else Object.defineProperty(committed, key, { value, enumerable: true, writable: true, configurable: true });
          }
        }
        const previousOverrides = this.overrides;
        const previousCleared = this.clearedKeys;
        this.overrides = committed;
        this.clearedKeys = cleared;
        try {
          // 路由条目保存闸门（与 CLI 启动装配共用 ModelRouterCredentials）：内核路由适配器
          // 只接收构造期明文字符串，受管凭据引用（modelcred.*）会在下次 serve 启动时
          // fail-closed。必须针对**分层生效配置**（含用户级 providerKeys）预检，而非仅
          // 本次覆盖补丁；只在触及路由或模型凭据时预检，避免历史遗留坏路由卡住无关设置
          // 的保存（用户仍可经 modelRouter: null 停来自救）。
          // `modelRouter: null` 走 cleared（不进 patch），因此停用天然跳过闸门。
          const touchesRouterOrCredentials =
            patch.modelRouter !== undefined ||
            'apiKey' in patch ||
            'providerKeys' in patch;
          if (touchesRouterOrCredentials) {
            const effective = this.fileConfig();
            if (effective.modelRouter !== undefined) {
              ModelRouterCredentials.materialize(effective.modelRouter, effective);
            }
          }
          this.persist();
        } catch (error) {
          this.overrides = previousOverrides;
          this.clearedKeys = previousCleared;
          throw error;
        }
      } catch (error) {
        await this.credentials?.discard(createdReferences);
        throw error;
      }
      // Only durable user-level references can be retired. A reference from a
      // lower config layer or one left in the file by an unrelated update stays readable.
      const remainingReferences = this.secretReferencesIn(this.userLevel.load());
      const retired = [...previousReferences].filter((reference) => !remainingReferences.has(reference));
      await this.credentials?.discard(retired);
      if (changesModelIdentity) this.modelConfigDirty = true;
    }
    if (aa === true || aa === false) this.auto = aa;
    this.clearedKeys = [];
    AppText.setLocale(this.fileConfig().locale ?? 'zh');
    this.deps.onChanged();
    return { ok: true, saved: this.path, autoApprove: this.auto };
  }

  /** Build the plain candidate patch; async secret protection is overlaid before commit. */
  private mergeUpdateCandidate(patch: Record<string, unknown>, cleared: readonly string[]): Partial<FileConfig> {
    const next = ConfigError.mergeConfigs(this.overrides, patch as Partial<FileConfig>);
    for (const key of cleared) delete (next as Record<string, unknown>)[key];
    // 结构化段按段替换（见 SECTION_REPLACE_KEYS）：深合并会保留旧嵌套键，
    // 使「清空 cacheGuard.hitRateFloor」这类操作静默失效。
    this.replaceSections(next, patch as Partial<FileConfig>);
    // 接入配置的凭据段由特殊动作（setProviderKey / add/delete ProviderConfig）整段构造：
    // providerKeys 是普通对象，mergeConfigs 会递归深合并 ⇒ 删除的实例 Key 在旧 overrides
    // 里残留，config.get 仍回传（打码）、probe/enable 仍可能用已删凭据。这里按整段覆盖。
    if (SERVICE_KEY_SEGMENTS.some((key) => key in patch)) {
      for (const key of SERVICE_KEY_SEGMENTS) {
        if (key in patch) (next as Record<string, unknown>)[key] = patch[key];
      }
    }
    return next;
  }

  /**
   * 校验候选路径为存在目录并返回绝对路径；fail-closed：不存在/非目录直接抛错回 RPC。
   * @param raw 候选路径（未知类型）
   * @returns 绝对路径
   */
  public requireDirectory(raw: unknown): string {
    const candidate = typeof raw === 'string' ? raw.trim() : '';
    if (candidate === '') {
      throw AppError.validation(AppText.t('路径不能为空'));
    }
    const root = resolve(candidate);
    if (!existsSync(root) || !statSync(root).isDirectory()) {
      throw AppError.notFound(AppText.t('目录不存在或不是文件夹: ') + root);
    }
    return root;
  }

  /**
   * 「添加项目」：校验目录后并入 workspaces 列表并持久化。
   * @param raw 候选路径
   * @returns 最新工作区列表
   */
  public addWorkspace(raw: unknown): unknown {
    const root = this.requireDirectory(raw);
    const list = this.savedProjects();
    if (!list.includes(root)) {
      this.commitWorkspaceOverrides({ ...this.overrides, workspaces: [...list, root] });
    }
    return this.workspaces();
  }

  /**
   * 配置里已保存的项目路径（本机绝对形态；见 {@link absoluteProjectPath}）。
   * @returns 项目路径数组
   */
  private savedProjects(): string[] {
    const list = this.localState().workspaces ?? this.fileConfig().workspaces ?? [];
    return list.map((entry) => ServerConfigStore.absoluteProjectPath(entry, this.deps.userHomedir));
  }

  /**
   * 「移除项目」（2026-11-28 右键菜单）：只把路径从 workspaces 列表移除并持久化——
   * **不删文件、不动会话存档**。不校验目录存在性：目录已被外部删除的项目同样要能移除
   * （这正是最常见的移除理由之一）。不在列表时幂等返回（重复移除零副作用）。
   * @param raw 候选路径（与 {@link addWorkspace} 同款 resolve 归一后精确匹配）
   * @returns 最新工作区列表
   */
  public removeWorkspace(raw: unknown): { current: string; workspaces: string[] } {
    const root =
      typeof raw === 'string'
        ? ServerConfigStore.absoluteProjectPath(raw, this.deps.userHomedir)
        : '';
    const list = this.savedProjects();
    // Windows 路径大小写不敏感：精确匹配之外补一手小写兜底（列表条目来自历史 resolve，形态可能漂移）。
    const isTarget = (entry: string): boolean =>
      entry === root || (process.platform === 'win32' && entry.toLowerCase() === root.toLowerCase());
    const next = list.filter((entry) => !isTarget(entry));
    if (next.length !== list.length) {
      this.commitWorkspaceOverrides({ ...this.overrides, workspaces: next });
    }
    return this.workspaces();
  }

  /**
   * 提交工作区切换：把新根写入覆盖并持久化，旧当前工作区一并收编进列表
   * （它此前可能只是启动参数、从未入列表），防止切走后从面板消失。
   * @param root 新工作区根
   * @param previous 切换前的工作区根
   * @returns 最新工作区列表
   */
  public commitWorkspaceSwitch(
    root: string,
    previous: string,
  ): { current: string; workspaces: string[] } {
    // 写基取**本机运行态**那份（用户级）：项目文件不再承载项目列表，若拿它当基会把列表写回项目文件。
    // 回退也走**过滤后**的 fileConfig：未信任项目的 workspaces 不能被 UI 添加/切换动作收编进用户级。
    const saved = this.savedProjects();
    this.commitWorkspaceOverrides({
      ...this.overrides,
      workspace: root,
      workspaces: [...new Set([previous, ...saved, root])],
    });
    return this.workspaces();
  }

  /** 工作区状态先落盘再提交到内存；写盘失败时保持原列表与当前根。 */
  private commitWorkspaceOverrides(next: Partial<FileConfig>): void {
    const previous = this.overrides;
    this.overrides = next;
    try {
      this.persist();
    } catch (error) {
      this.overrides = previous;
      throw error;
    }
  }

  /**
   * 把覆盖配置合并进**用户级**配置文件并写盘（目录不存在自动创建）。
   *
   * **写路径只有一个：`~/.attestkern/attestkern.json`**（2026-10-13 用户口径："都固定保存到该
   * 目录下"）。此前写目标随启动工作区漂（项目级 attestkern.json），重启换工作区就读到另一份
   * ⇒ 「设置被重置」；先改凭据、本轮起**全部设置**都固定落用户级——分层加载先读用户级，重启后
   * 无论解析到哪个工作区都恒可见。项目级 `attestkern.json` 退化为**只读覆盖层**（手写的仍生效），
   * 本仓不再写它。
   *
   * 本方法写「其余设置」（model/approval/permission 等）；本机运行态走
   * {@link UserLevelConfigStore.persistLocalState}、私密凭据走 {@link UserLevelConfigStore.persistSecrets}
   * ——三者都合并写进**同一份**用户级文件，先来后到互不覆盖。
   * @returns 无返回值。
   */
  public persist(): void {
    // 写盘会改变分层输入；事务未完成也应让下一次读取重新加载，避免复用旧快照。
    this.layeredCache = undefined;
    const path = this.userLevel.path();
    const existing = configFile.load(path);
    // 本机运行态与凭据各有专属写通道（persistLocalState / persistSecrets），此处不碰。
    const excluded = [
      ...UserLevelConfigStore.LOCAL_STATE_KEYS,
      ...UserLevelConfigStore.SECRET_KEYS,
    ];
    const settings = Object.fromEntries(
      Object.entries(this.overrides).filter(([key]) => !excluded.includes(key)),
    );
    const merged = ConfigError.mergeConfigs(existing, settings) as Record<string, unknown>;
    // 被显式清除的键必须从**落盘结果**里删掉：`mergeConfigs` 只做覆盖不做删除，
    // 否则「清除 base-url」会被旧文件里的值悄悄复活（UI 显示清了、实际没清）。
    // 凭据键的删除在 persistSecrets 里处理，此处不碰。
    for (const key of this.clearedKeys) {
      if (!UserLevelConfigStore.SECRET_KEYS.includes(key)) delete merged[key];
    }
    this.replaceSections(merged, this.overrides);
    configFile.save(path, merged as Partial<FileConfig>);
    this.path = path;
    this.userLevel.persistLocalState(this.overrides, this.clearedKeys);
    this.userLevel.persistSecrets(this.overrides, this.clearedKeys);
  }

  /**
   * 用来源层的整段值覆盖目标层里的结构化段（`SECTION_REPLACE_KEYS`）。
   *
   * `ConfigError.mergeConfigs` 对普通对象递归合并：来源段缺某个嵌套键时，目标层里的旧值
   * 会被保留——「清空一个嵌套项」因此无法表达。UI 提交的段恒为**完整段**（由当前配置
   * 合并而来），所以这里按段整体覆盖；来源层没有该段时不动目标（未编辑的段保持原样）。
   * @param target 待覆盖的合并结果（原地修改）
   * @param source 本次编辑来源（UI 补丁 / 覆盖态）
   * @returns 无返回值
   */
  private replaceSections(target: FileConfig, source: Partial<FileConfig>): void {
    const whole = target as Record<string, unknown>;
    const layer = source as Record<string, unknown>;
    for (const key of SECTION_REPLACE_KEYS) {
      const value = layer[key];
      if (value !== undefined) whole[key] = value;
    }
  }

  /**
   * 用户级配置内容（本机运行态：当前项目 / 项目列表）。
   * @returns 用户级配置（文件不存在时为空配置）。
   */
  private localState(): FileConfig {
    return this.userLevel.load();
  }

  /**
   * 项目级配置的**读取**路径：显式 configPath 优先，否则按 displayConfig.workspace 推断。
   *
   * 只供分层加载的项目层（{@link fileConfig}）读用——未信任工作区的项目层会被工作区信任闸过滤；
   * **写路径已全部固定到用户级**（见 {@link persist}，2026-10-13 用户口径），项目文件在本仓只读不写。
   * @returns 配置文件绝对路径。
   */
  private configFilePath(): string {
    return (
      this.projectReadPath ??
      join(this.deps.displayConfig['workspace'] ?? process.cwd(), configFile.FILE_NAME)
    );
  }

  /**
   * 合并 setProviderKey 动作进 patch（单厂商 Key 原子合并/清除）。
   * @param params RPC 原始参数（读取 setProviderKey）。
   * @param patch 待应用的覆盖补丁（原地写入 providerKeys）。
   * @returns 无返回值（非法厂商 / 参数时静默跳过）。
   */
  private applyProviderKeyPatch(
    params: Record<string, unknown>,
    patch: Record<string, unknown>,
  ): void {
    const setKey = params['setProviderKey'];
    if (setKey === undefined || typeof setKey !== 'object' || setKey === null) return;
    const vendor = (setKey as Record<string, unknown>)['vendor'];
    const key = (setKey as Record<string, unknown>)['key'];
    if (
      typeof vendor !== 'string' ||
      ProviderPresets.providerPresetOf(vendor, this.fileConfig().providerPresets) === undefined
    )
      return;
    // 合并基准优先**用户级**（Key 的新家，见 SECRET_KEYS 注释）；项目级只作遗留回退——老版本把
    // Key 落过项目文件，此处借「再存一个厂商」的时机把它们收编进用户级（运行时项目层仍可读到旧值，
    // 收编不丢数据）。
    //
    // 2026-10-22 信任闸评审：基线必须是**过滤后**的 fileConfig，而不是 persistedConfig；否则未信任
    // 工作区可以在项目文件里塞 providerKeys，借一次 UI 写操作把它们复制进用户级、跨工作区持久化。
    const merged = {
      ...(this.fileConfig().providerKeys ?? {}),
      ...(this.localState().providerKeys ?? {}),
    };
    if (typeof key === 'string' && key.length > 0) {
      merged[vendor] = key;
    } else {
      delete merged[vendor]; // 空 Key = 清除该厂商凭据
    }
    patch.providerKeys = merged;
  }

  /**
   * 合并模板化接入配置的增删动作进 patch：整段写 providerPresets + providerKeys。
   *
   * 两个动作互斥（一次 update 只处理一个）；实例本体写入 providerPresets 覆盖段，
   * Key 合并进 providerKeys，随后 persist() 经内核 normalizeConfig 逐条校验（fail-closed）。
   * 删除「当前生效实例」时还要显式清除 enableProvider 提升到顶层的身份字段，
   * 否则删完后运行时仍用已删实例的 Key / 端点发请求（幽灵配置）。
   * @param params RPC 原始参数（读取 addProviderConfig / deleteProviderConfig）。
   * @param patch 待应用的覆盖补丁（原地写入两段）。
   * @param cleared 本次显式清除的键（删除生效实例时追加顶层身份字段）。
   * @returns 无返回值。
   */
  private applyProviderConfigPatch(
    params: Record<string, unknown>,
    patch: Record<string, unknown>,
    cleared: string[],
  ): void {
    const add = params['addProviderConfig'];
    const del = params['deleteProviderConfig'];
    const file = this.fileConfig();
    if (add !== undefined && typeof add === 'object' && add !== null) {
      const a = add as Record<string, unknown>;
      const result = this.providerConfigs.add(file, {
        id: typeof a['id'] === 'string' ? a['id'] : '',
        label: typeof a['label'] === 'string' ? a['label'] : '',
        templateId: typeof a['templateId'] === 'string' ? a['templateId'] : '',
        adapter: typeof a['adapter'] === 'string' ? a['adapter'] : '',
        baseUrl: typeof a['baseUrl'] === 'string' ? a['baseUrl'] : '',
        needsKey: a['needsKey'] === true,
        ...(typeof a['key'] === 'string' ? { key: a['key'] } : {}),
      });
      patch.providerPresets = result.presets;
      patch.providerKeys = result.keys;
      return;
    }
    if (typeof del === 'string' && del !== '') {
      const result = this.providerConfigs.remove(file, del);
      patch.providerPresets = result.presets;
      patch.providerKeys = result.keys;
      // 删除的是当前生效实例时，必须一并清掉 enableProvider 提升到顶层的身份字段：
      // 不清的话 ModelCatalogService.resolveOverride() 会用已删实例的 Key / 端点建裸适配器，
      // catalog().active 也会继续指向那个已删端点（幽灵配置 + 凭据残留）。
      // 判定与 activePreset 同口径：baseUrl 精确匹配 + adapter 一致；需要 Key 的实例
      // 再要求顶层 apiKey 就是该实例保存的 Key，避免误清手配的顶层凭据。
      // 两道护栏：同批参数带 enableProvider 时不清（后者会重新写这些字段）；
      // 已被显式写进 patch 的字段不清（调用方明确要保留本次写入）。
      const enabling = typeof params['enableProvider'] === 'string';
      const preset = ProviderPresets.providerPresetOf(del, file.providerPresets);
      if (
        !enabling &&
        preset !== undefined &&
        file.baseUrl === preset.baseUrl &&
        file.modelAdapter === preset.adapter
      ) {
        const keyMatches =
          !preset.needsKey ||
          (typeof file.apiKey === 'string' &&
            file.apiKey !== '' &&
            file.apiKey === file.providerKeys?.[del]);
        if (keyMatches) {
          for (const key of ['apiKey', 'baseUrl', 'modelAdapter', 'model']) {
            if (!(key in patch) && !cleared.includes(key)) cleared.push(key);
          }
        }
      }
    }
  }

  /**
   * 处理「一键启用厂商」：写适配器/端点/模型/Key，并触发一次实测缓存。
   * @param params RPC 原始参数（读取 enableProvider 与可选 model）。
   * @param patch 待应用的覆盖补丁（原地写入厂商相关字段）。
   * @returns 处理完成后 resolve，无载荷（未知厂商静默跳过，缺 Key 抛错）。
   */
  private async applyEnableProvider(
    params: Record<string, unknown>,
    patch: Record<string, unknown>,
  ): Promise<void> {
    const enable = params['enableProvider'];
    if (typeof enable !== 'string') return;
    const preset = ProviderPresets.providerPresetOf(enable, this.fileConfig().providerPresets);
    if (preset === undefined) return;
    const keys = this.fileConfig().providerKeys ?? {};
    const key = keys[enable];
    if (preset.needsKey && key === undefined) {
      throw AppError.conflict(`厂商 ${preset.label} 尚未保存 API Key，请先填写并保存`);
    }
    patch.modelAdapter = preset.adapter;
    patch.baseUrl = preset.baseUrl;
    const chosen = params['model'];
    patch.model = typeof chosen === 'string' && chosen.length > 0 ? chosen : preset.defaultModel;
    if (key !== undefined) {
      patch.apiKey = key; // 运行时构造优先取顶层 apiKey，启用即同步
    }
    await this.deps.probeProvider(preset, key);
  }
}

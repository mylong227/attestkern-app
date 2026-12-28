import { RuntimeConfig } from '../../config/RuntimeConfig.ts';
import type { FileConfig } from '../../../host/kernel/config.ts';
import type { ModelPort } from '../../../host/kernel/contracts.ts';
import { CredentialBackedModel } from './CredentialBackedModel.ts';
import type { SecretProvider } from './security/SecretProvider.ts';
import { ProviderPresets, providerPresets, type ProviderPreset } from './ProviderPresets.ts';
import { ModelEffortTable } from './ModelEffortTable.ts';
import { ProviderProbe } from './ProviderProbe.ts';
import { ProviderConfigService, projectConfigs } from './ProviderConfigService.ts';
import { SsrfPolicy } from '../../../host/kernel/security.ts';
import { AppText } from '../../i18n/AppText.ts';
import { AppError } from '../runtime/AppError.ts';
import { PROVIDER_PROBE_SOURCE } from '@attestkern/app-contracts';
import type { ProviderProbeResult } from './ProviderProbe.ts';

/** 单厂商实测缓存项。 */
export interface ProviderProbeCacheEntry {
  readonly ok: boolean;
  readonly models: readonly string[];
}

/** 模型目录服务依赖。 */
export interface ModelCatalogDeps {
  /** 生效的文件级配置（含 UI 覆盖）。 */
  readonly fileConfig: () => FileConfig;
  /** UI 覆盖的 modelAdapter（优先于配置文件）。 */
  readonly adapterOverride: () => string | undefined;
  /**
   * 本进程内是否真的改过模型身份（adapter/model/baseUrl/凭据）。
   *
   * 缺省 `() => true` 保持既有「总是覆盖」语义（单测/嵌入方）；serve 注入真实判定：
   * 配置没变时返回 undefined，让运行时继续用启动装配的**带装饰链**模型端口
   * （重试/熔断/成本预算）。否则 UI 只要打开过设置页，熔断与预算就被裸适配器绕过。
   */
  readonly modelDirty?: (() => boolean) | undefined;
  /** Shared credential boundary used for short-lived model-key handles. */
  readonly secrets?: SecretProvider | undefined;
  /**
   * 当前生效配置是否含受管凭据引用（`modelcred.*`）；设置页据此预挡 modelRouter。
   * 缺省 `() => false` 保持既有单测/嵌入方行为。
   * @param file 调用方已读取的生效文件配置（同一请求内复用，避免重复加载分层配置）
   */
  readonly managedCredentials?: ((file: FileConfig) => boolean) | undefined;
}

/**
 * 模型目录 / 厂商探测服务（#模型接入页）：
 *   - `probe`：对 providerKeys 中已配 Key 的厂商与/或指定厂商发起真实 `/models` 请求，
 *     返回实测状态与模型清单，并把结果写入内部 probeCache 供下拉复用。
 *   - `catalog`：返回预设清单 + 当前厂商与其**真实可用**模型（只回实测清单，不回退预设兜底，
 *     避免 UI 展示未经检测的假列表）。
 *   - `resolveOverride`：按 UI 覆盖 / 落盘配置构造运行时模型适配器（Key 缺失 fail-closed）。
 *
 * probeCache 由本类独占持有；外部（配置启用厂商时）经 `cacheProbe` 写入，保证单一写入路径。
 */
export class ModelCatalogService {
  /** 生效的文件级配置读取器（providerKeys / modelAdapter / baseUrl / apiKey 的来源）。 */
  private readonly fileConfig: () => FileConfig;
  /** UI 覆盖的 modelAdapter 读取器（优先于配置文件；未覆盖时为 undefined）。 */
  private readonly adapterOverride: () => string | undefined;
  /** 模型身份是否被本进程改过（未改则继续用启动装配的装饰模型）。 */
  private readonly modelDirty: () => boolean;
  private readonly secrets: SecretProvider | undefined;
  /** 当前配置是否含受管凭据引用（路由适配器的禁用信号）。 */
  private readonly managedCredentials: (file: FileConfig) => boolean;
  /**
   * 探测结果缓存：厂商 id → 实测连通状态与真实模型清单。
   * 「检测」按钮与「启用此厂商」时填充；model.catalog 用它把 Composer 下拉
   * 换成当前厂商真实可用的模型（而非预设兜底清单）。
   */
  private readonly probeCache = new Map<string, ProviderProbeCacheEntry>();
  /** 模板化接入配置服务（模板清单 + 实例投影，无状态）。 */
  private readonly providerConfigs = new ProviderConfigService();

  /**
   * 探测缓存条目上限（2026-10-02 补齐：原实现**无上限**）。
   *
   * 厂商预设清单本身有界，故历史风险低；但若厂商 id 由配置或未来插件动态引入，
   * `probe()` 每命中一个新 id 就永久留一条 ⇒ 进程常驻只增不删。取 64 作硬上界，
   * 淘汰最早插入的一条（Map 保持插入顺序）。淘汰只影响「下拉框少一个缓存的可用模型列表」，
   * 下次探测会重新填充，**不影响任何正确性**。
   */
  private static readonly MAX_PROBE_CACHE = RuntimeConfig.server.probeCacheMax;

  /**
   * @param deps 配置读取器（生效文件配置 + UI 适配器覆盖）
   */
  public constructor(deps: ModelCatalogDeps) {
    this.fileConfig = deps.fileConfig;
    this.adapterOverride = deps.adapterOverride;
    this.modelDirty = deps.modelDirty ?? (() => true);
    this.secrets = deps.secrets;
    this.managedCredentials = deps.managedCredentials ?? (() => false);
  }

  /**
   * 探测厂商连通性：对指定厂商或全部已配 Key 厂商发起真实 /models 请求。
   * @param params `{ provider?: string }`
   * @returns `{ providers: ProviderProbeResult[] }`
   */
  public async probe(params: Record<string, unknown>): Promise<unknown> {
    const requested = typeof params['provider'] === 'string' ? params['provider'] : undefined;
    const file = this.fileConfig();
    const keys: Record<string, string> = { ...(file.providerKeys ?? {}) };
    const presets = this.effectivePresets(file).filter(
      (p) => requested === undefined || p.id === requested,
    );
    const results = [];
    for (const preset of presets) {
      let key = Object.prototype.hasOwnProperty.call(keys, preset.id) ? keys[preset.id] : undefined;
      // 活动厂商走顶层 apiKey（兼容老配置：modelAdapter+apiKey 直配）。
      if (
        key === undefined &&
        preset.needsKey &&
        file.modelAdapter === preset.adapter &&
        typeof file.apiKey === 'string'
      ) {
        key = file.apiKey;
      }
      const probed = await this.probeWithKey(
        preset,
        key,
        SsrfPolicy.resolveSsrfPolicy(file.ssrfPolicy),
      );
      results.push(probed);
      this.rememberProbe(preset.id, { ok: probed.ok, models: probed.models });
    }
    return { providers: results };
  }

  /** 写入探测缓存并在超上限时淘汰最早的一条。
   * @param id 厂商 preset id。
   * @param entry 探测结果。
   * @returns 无返回值。
   */
  private rememberProbe(id: string, entry: ProviderProbeCacheEntry): void {
    this.probeCache.set(id, entry);
    while (this.probeCache.size > ModelCatalogService.MAX_PROBE_CACHE) {
      const oldest = this.probeCache.keys().next();
      if (oldest.done === true) {
        return;
      }
      this.probeCache.delete(oldest.value);
    }
  }

  /**
   * 厂商目录 RPC：返回预设清单（无凭据）+ 当前厂商与其可用模型（UI 模型下拉按此过滤）。
   * 当前厂商判定：baseUrl 精确匹配预设 → 否则按 modelAdapter 匹配的第一个预设。
   * @returns `{ providers: readonly ProviderPreset[]; active?: {...} }`
   */
  public catalog(): unknown {
    const file = this.fileConfig();
    const adapter = this.adapterOverride() ?? file.modelAdapter;
    const providers = this.effectivePresets(file);
    const active = this.activePreset(file.baseUrl, adapter, providers);
    // 模板化接入配置：模板清单（只读）+ 用户已添加实例（打码 Key + 实测状态）。
    // 与旧 `providers` 网格并存——旧视图/判据仍读 providers，新配置列表读 configList。
    const templates = this.providerConfigs.templates();
    const configList = this.configList(file);
    const routerBlockedByManagedCredentials = this.managedCredentials(file);
    if (active === undefined) {
      return {
        providers,
        templates,
        configs: configList,
        active: undefined,
        routerBlockedByManagedCredentials,
      };
    }
    const probed = this.probeCache.get(active.id);
    // 模型清单的单一真源：已保存且实测连通的**配置实例**（用户加一条就多一组模型，
    // 删掉即从下拉消失）。没有已连接实例时回落当前预设的探测缓存，兼容旧的 Key 直配模式。
    const connected = configList.flatMap((c) => c.models);
    const realModels = connected.length > 0 ? connected : probed?.ok === true ? probed.models : [];
    const models = Array.from(new Set([file.model ?? '', ...realModels].filter(Boolean)));
    return {
      providers,
      templates,
      configs: configList,
      routerBlockedByManagedCredentials,
      active: {
        id: active.id,
        label: active.label,
        defaultModel: active.defaultModel,
        model: file.model ?? active.defaultModel,
        // 只返回真实可用模型：有实测缓存用真实清单，否则只保留当前值（不 fallback 到预设兜底）。
        models,
        // 推理强度档位（#B6 扩展，2026-09-08；2026-12-18 统一 4 档）：厂商原始档
        // （deepseek 7 档 / openai 5 档）先收敛为弱/中/强/极强四档，杜绝 none/minimal/max
        // 从 reasoningOptions fallback 缝漏进聊天框。
        reasoningEffort: ModelEffortTable.downstreamVendorEfforts(active.reasoningEffort),
        // 每模型档位（2026-12-18「统一 4 档」口径）：任何模型都写同样四档，不按模型身份
        // 隐藏强度——聊天框对所有模型都直接可调节。
        effortsByModel: ModelEffortTable.mapForModels(models, active.id, active.reasoningEffort),
      },
    };
  }

  /**
   * 模板化接入配置列表：打码 Key + probeCache 实测状态/模型投影成 UI 配置行。
   * @param file 生效文件配置（providerKeys 原文在服务端打码后下发）
   * @returns 配置实例列表（仅用户添加、带模板标记的实例）
   */
  private configList(file: FileConfig) {
    const masked: Record<string, string> = {};
    for (const [id, key] of Object.entries(file.providerKeys ?? {})) {
      if (typeof key === 'string' && key !== '') {
        Object.defineProperty(masked, id, {
          value: ProviderPresets.maskKey(key),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    const probeState: Record<string, { ok: boolean; models: string[]; error?: string }> = {};
    for (const [id, entry] of this.probeCache) {
      Object.defineProperty(probeState, id, {
        value: { ok: entry.ok, models: [...entry.models] },
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return projectConfigs(file, masked, probeState, this.providerConfigs);
  }

  /**
   * UI 覆盖的运行时模型（agent 重建用）：仅当显式设置了 modelAdapter 时生效。
   * mock 保持启动时模型不动；其余按覆盖字段构造真适配器。
   *
   * Key 缺失时返回 undefined（而不是抛错）：启动期已用「未配置凭据」占位模型保证应用能开，
   * 这里若抛错，用户一点发送就会在建 Agent 阶段失败，错误还发生在生成之前；返回 undefined
   * 让占位模型接手，抛出带「设置 → 模型接入」指引的可读错误。保存 Key 后下回合即恢复真适配器。
   * @returns 模型端口；mock/llamacpp/未配置/缺 Key 时为 undefined
   */
  public resolveOverride(): ModelPort | undefined {
    // 模型身份未变：继续用启动装配的装饰链模型（重试/熔断/成本预算），不要为了「可能热切」
    // 反而把用户设置绕过去。只有本进程真的改过 adapter/model/baseUrl/凭据才走裸适配器。
    if (!this.modelDirty()) {
      return undefined;
    }
    // 适配器来源：UI 覆盖优先，回退落盘配置（修复「serve 以 mock 启动后，配置文件里
    // 已启用真模型但运行时仍用 mock」的断裂——磁盘配置此前只在重启时才被读到）。
    const file = this.fileConfig();
    const adapter = this.adapterOverride() ?? file.modelAdapter;
    if (adapter === undefined || adapter === 'mock' || adapter === 'llamacpp') {
      return undefined;
    }
    const presets = this.effectivePresets(file);
    // 厂商选择必须与 catalog 同口径：baseUrl 精确匹配优先，否则才按 adapter 取第一个。
    // 旧实现直接 `filter(adapter)[0]`——openai 兼容适配器下预设表首位是 DeepSeek，
    // 于是「配了 OpenAI Key + baseUrl=api.openai.com」会按 DeepSeek 预设找 key 并失败，
    // 静默回落到启动模型（真实的「切换厂商不生效」形态）。
    const preset = this.activePreset(file.baseUrl, adapter, presets);
    if (preset === undefined) {
      return undefined;
    }
    const providerKeys = file.providerKeys;
    const providerKey =
      providerKeys !== undefined && Object.prototype.hasOwnProperty.call(providerKeys, preset.id)
        ? providerKeys[preset.id]
        : undefined;
    const apiKey =
      file.apiKey ??
      providerKey ??
      (adapter === 'anthropic' ? process.env.ANTHROPIC_API_KEY : process.env.OPENAI_API_KEY);
    const effectivePreset =
      file.baseUrl !== undefined ? { ...preset, baseUrl: file.baseUrl } : preset;
    if (CredentialBackedModel.isReference(apiKey)) {
      return this.secrets === undefined ? undefined : new CredentialBackedModel(
        this.secrets,
        apiKey,
        effectivePreset.adapter,
        effectivePreset.baseUrl,
        file.model !== undefined && file.model.length > 0 ? file.model : effectivePreset.defaultModel,
      );
    }
    if (preset.needsKey && (apiKey === undefined || apiKey === '')) {
      return undefined;
    }
    return ProviderProbe.buildModelForProvider(effectivePreset, apiKey ?? undefined, file.model);
  }

  /**
   * 探测单一厂商并把结果写入有界 probeCache（「启用此厂商」时调用；探测失败不抛错）。
   * @param preset 目标厂商预设
   * @param key 该厂商 API Key（免 Key 厂商可为 undefined）
   * @returns 无返回值。
   */
  public async cacheProbe(preset: ProviderPreset, key: string | undefined): Promise<void> {
    // 启用即实测：探测真实 /models 清单进缓存，Composer 下拉立即显示真实可用模型。
    // 探测失败不阻断启用（fail-open 到预设清单），错误由下次「检测」刷新。
    const probed = await this.probeWithKey(
      preset,
      key,
      SsrfPolicy.resolveSsrfPolicy(this.fileConfig().ssrfPolicy),
    );
    this.rememberProbe(preset.id, { ok: probed.ok, models: probed.models });
  }

  /**
   * Resolve one managed reference only while its network probe is in flight.
   * A missing/unavailable reference is an unavailable credential, never an
   * anonymous probe or an error that aborts the rest of the provider list.
   */
  private async probeWithKey(
    preset: ProviderPreset,
    key: string | undefined,
    ssrfPolicy: SsrfPolicy,
  ): Promise<ProviderProbeResult> {
    if (!CredentialBackedModel.isReference(key)) {
      return ProviderProbe.probeProvider(preset, key, ssrfPolicy);
    }
    if (this.secrets === undefined) return this.unavailableCredential(preset);
    let handle: Awaited<ReturnType<SecretProvider['issueHandle']>>;
    try {
      handle = await this.secrets.issueHandle(key);
    } catch (error) {
      if (error instanceof AppError) return this.unavailableCredential(preset);
      throw error;
    }
    try {
      return await handle.use(async (secret) => {
        try {
          return await ProviderProbe.probeProvider(preset, secret, ssrfPolicy);
        } catch (error) {
          if (error instanceof AppError) return this.unavailableCredential(preset);
          throw error;
        }
      });
    } catch (error) {
      if (error instanceof AppError) return this.unavailableCredential(preset);
      throw error;
    } finally {
      handle.dispose();
    }
  }

  /** Fixed probe failure for stored credentials that cannot be resolved; never include the reference or backend error. */
  private unavailableCredential(preset: ProviderPreset): ProviderProbeResult {
    return {
      id: preset.id,
      label: preset.label,
      configured: true,
      ok: false,
      models: preset.models,
      source: PROVIDER_PROBE_SOURCE.none,
      error: AppText.t('受管模型凭据暂不可用，请重新保存 API Key'),
    };
  }

  /**
   * 生效厂商目录：内建目录（`defaults/providers.json`）+ 配置文件 `providerPresets` 覆盖。
   * 单一来源在 `config/providerPresets.ts`——UI 必须看到自建/私有化厂商，否则「配了却选不到」。
   * @param file 已读取的生效文件配置
   * @returns 生效的厂商预设清单
   */
  private effectivePresets(file: FileConfig): readonly ProviderPreset[] {
    return providerPresets.resolve(file.providerPresets);
  }

  /**
   * 当前厂商：baseUrl 精确匹配优先，否则 modelAdapter 匹配的第一个预设。
   * @param baseUrl 当前配置的 baseUrl（与预设精确比对）
   * @param adapter 当前生效适配器名（UI 覆盖优先，回退配置文件）
   * @param presets 生效厂商目录（由调用方传入，保证与 `catalog` 用的是同一份）
   * @returns 匹配到的厂商预设；两者都无匹配时为 undefined
   */
  private activePreset(
    baseUrl: string | undefined,
    adapter: string | undefined,
    presets: readonly ProviderPreset[],
  ): ProviderPreset | undefined {
    const byUrl = presets.find((p) => baseUrl !== undefined && baseUrl === p.baseUrl);
    if (byUrl !== undefined) return byUrl;
    return presets.filter((p) => p.adapter === adapter)[0];
  }
}

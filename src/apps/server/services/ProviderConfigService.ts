/**
 * 模板化接入配置服务：标准模板（只读） + 配置实例（增删查）。
 *
 * 数据落点沿用内核既有单一来源，不引入新的配置段：
 *   - 实例本体 → `attestkern.json` 的 `providerPresets`（按 id 追加/整条替换，内核逐条校验）；
 *   - 凭据     → `providerKeys[实例 id]`（服务端打码，不回传原文）；
 *   - 模型清单 → `ModelCatalogService` 的 probeCache（连通检测后实测写入）。
 *
 * 内核 preset 校验有两个硬约束（已实测）：
 *   1. 不允许未知字段——所以「来源模板」不能作为独立字段，编码进允许的 `notes` 标记；
 *   2. `defaultModel` 必须非空——用占位符 `auto`（启用时总是带实测模型，此值仅兜底）。
 * 用户实例与随包内建预设靠 `notes` 标记区分：列表只显示用户添加的配置。
 */

import type { FileConfig } from '../../../host/kernel/config.ts';
import { PROVIDER_CONFIG_STATUS, type ProviderConfigStatus } from '@attestkern/app-contracts';
import { AppText } from '../../i18n/AppText.ts';
import { AppError } from '../runtime/AppError.ts';

/**
 * 标准模板的 UI 投影（与 contracts `ProviderTemplate` 逐字段同形；后端不跨 workbench
 * 边界 import UI 类型，这里就地声明以保持内核边界洁净）。
 */
export interface ProviderTemplateView {
  readonly id: string;
  readonly label: string;
  readonly adapter: string;
  readonly defaultBaseUrl: string;
  readonly needsKey: boolean;
  readonly hint: string;
}

/** 实例列表项的 UI 投影（与 contracts `ProviderConfig` 逐字段同形）。 */
export interface ProviderConfigView {
  readonly id: string;
  readonly label: string;
  readonly templateId: string;
  readonly adapter: string;
  readonly baseUrl: string;
  readonly needsKey: boolean;
  readonly maskedKey?: string | undefined;
  readonly status: ProviderConfigStatus;
  readonly models: string[];
}

/** notes 字段里的实例标记前缀（后接模板 id）。 */
const CONFIG_MARKER = 'attestkern-provider-config:';

/** 实例字段（去掉 UI 展示用的打码 Key / 状态）。 */
export interface ProviderConfigInput {
  readonly id: string;
  readonly label: string;
  readonly templateId: string;
  readonly adapter: string;
  readonly baseUrl: string;
  readonly needsKey: boolean;
  readonly key?: string | undefined;
}

/** 配置段 patch（交给 ServerConfigStore 落盘）。 */
export interface ProviderConfigPatch {
  /** providerPresets 整段（覆盖写，避免深合并残留已删实例）。 */
  readonly presets: readonly Record<string, unknown>[];
  /** providerKeys 整段（Key 原子替换）。 */
  readonly keys: Record<string, string>;
}

/** 模板 → 实例的命名/端点缺省。 */
interface TemplateDefaults {
  readonly label: string;
  readonly adapter: string;
  readonly baseUrl: string;
  readonly needsKey: boolean;
  readonly hint: string;
}

/**
 * 标准接入模板（只读目录）：四类对齐用户设计——OpenAI 兼容 / Anthropic / 本地 / 自定义。
 * adapter 取自内核允许的 openai / anthropic（实测 preset 校验只收 openai/anthropic/responses）。
 */
const TEMPLATE_DEFAULTS: Readonly<Record<string, TemplateDefaults>> = {
  'openai-compatible': {
    label: 'OpenAI 兼容',
    adapter: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    needsKey: true,
    hint: 'Chat Completions · DeepSeek / Kimi / 自建',
  },
  anthropic: {
    label: 'Anthropic',
    adapter: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    needsKey: true,
    hint: 'Messages 协议 · Claude 系列',
  },
  local: {
    label: '本地模型',
    adapter: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    needsKey: false,
    hint: '免 Key · Ollama / llama.cpp',
  },
  custom: {
    label: '自定义端点',
    adapter: 'openai',
    baseUrl: '',
    needsKey: true,
    hint: '完整 URL + 适配器 · 自建网关',
  },
};

/** 模板 id 顺序（UI 选项卡顺序固定，避免对象键顺序漂移）。 */
const TEMPLATE_ORDER: readonly string[] = ['openai-compatible', 'anthropic', 'local', 'custom'];

/** 模板 id → UI 展示对象。 */
function toTemplate(id: string): ProviderTemplateView | undefined {
  if (!Object.prototype.hasOwnProperty.call(TEMPLATE_DEFAULTS, id)) return undefined;
  const d = TEMPLATE_DEFAULTS[id];
  if (d === undefined) return undefined;
  return {
    id,
    label: d.label,
    adapter: d.adapter,
    defaultBaseUrl: d.baseUrl,
    needsKey: d.needsKey,
    hint: d.hint,
  };
}

/**
 * 模板化接入配置服务（无状态：只做模板查询与 patch 计算，落盘由调用方完成）。
 */
export class ProviderConfigService {
  /** @returns 四个标准模板（只读清单） */
  public templates(): readonly ProviderTemplateView[] {
    return TEMPLATE_ORDER.map((id) => toTemplate(id)).filter(
      (t): t is ProviderTemplateView => t !== undefined,
    );
  }

  /**
   * 按 id 查模板。
   * @param id 模板标识
   * @returns 命中模板；未知 id 返回 undefined
   */
  public templateOf(id: string): ProviderTemplateView | undefined {
    return toTemplate(id);
  }

  /**
   * 计算「新增一条实例」后的配置段 patch（fail-closed）。
   * @param file 当前生效文件配置（含用户覆盖）
   * @param input 实例字段（含可选 Key）
   * @returns 待落盘的 presets / keys 整段
   */
  public add(file: FileConfig, input: ProviderConfigInput): ProviderConfigPatch {
    const tpl = this.templateOf(input.templateId);
    if (tpl === undefined) {
      throw AppError.validation(AppText.t('未知接入模板：{id}', { id: input.templateId }));
    }
    const id = input.id.trim();
    if (id === '') throw AppError.validation(AppText.t('配置 id 不能为空'));
    const baseUrl = input.baseUrl.trim();
    if (baseUrl === '' || (!baseUrl.startsWith('http://') && !baseUrl.startsWith('https://'))) {
      throw AppError.validation(AppText.t('端点必须是 http(s) 地址'));
    }
    const presets = this.allPresets(file);
    if (presets.some((p) => p['id'] === id)) {
      throw AppError.validation(AppText.t('配置 id 已存在：{id}', { id }));
    }

    const nextPresets = [
      ...presets,
      {
        id,
        label: input.label.trim() === '' ? tpl.label : input.label.trim(),
        adapter: tpl.adapter,
        baseUrl,
        defaultModel: 'auto',
        needsKey: tpl.needsKey,
        models: [],
        reasoningEffort: [],
        notes: CONFIG_MARKER + tpl.id,
      },
    ];
    const nextKeys: Record<string, string> = { ...(file.providerKeys ?? {}) };
    if (input.key !== undefined && input.key !== '') {
      Object.defineProperty(nextKeys, id, {
        value: input.key,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return { presets: nextPresets, keys: nextKeys };
  }

  /**
   * 计算「删除一条实例」后的配置段 patch（幂等）。
   * @param file 当前生效文件配置
   * @param id 目标实例 id
   * @returns 待落盘的 presets / keys 整段
   */
  public remove(file: FileConfig, id: string): ProviderConfigPatch {
    const presets = this.allPresets(file).filter((p) => p['id'] !== id);
    const nextKeys: Record<string, string> = { ...(file.providerKeys ?? {}) };
    delete nextKeys[id];
    return { presets, keys: nextKeys };
  }

  /**
   * 从文件配置取出全部 providerPresets 覆盖条目（含手工写入的无标记项），增删时整段保留。
   * @param file 生效文件配置
   * @returns 全部预设覆盖记录
   */
  private allPresets(file: FileConfig): Record<string, unknown>[] {
    const raw = file.providerPresets;
    if (raw === undefined || !Array.isArray(raw)) return [];
    return (raw as readonly unknown[])
      .filter((e): e is Record<string, unknown> => typeof e === 'object' && e !== null)
      .map((e) => ({ ...e }));
  }

  /**
   * 从文件配置取出「用户接入实例」：只认带配置标记的预设，与内建预设区分。
   * @param file 生效文件配置
   * @returns 用户实例预设记录（含 notes 标记）
   */
  public userPresets(file: FileConfig): Record<string, unknown>[] {
    const raw = file.providerPresets;
    if (raw === undefined || !Array.isArray(raw)) return [];
    return (raw as readonly unknown[])
      .filter((e): e is Record<string, unknown> => typeof e === 'object' && e !== null)
      .filter((e) => {
        const notes = e['notes'];
        return typeof notes === 'string' && notes.startsWith(CONFIG_MARKER);
      })
      .map((e) => ({ ...e }));
  }
}

/**
 * 把实例预设 + 打码 Key + 探测状态投影成 UI 配置列表项。
 * @param file 生效文件配置
 * @param maskedKeys 打码 Key 映射（来自 config.get）
 * @param probeState 探测状态：id → { ok, models, error }
 * @param service 模板服务
 * @returns UI 配置列表
 */
export function projectConfigs(
  file: FileConfig,
  maskedKeys: Record<string, string>,
  probeState: Record<string, { ok: boolean; models: string[]; error?: string }>,
  service: ProviderConfigService,
): ProviderConfigView[] {
  return service.userPresets(file).map((e) => {
    const id = String(e['id'] ?? '');
    const notes = String(e['notes'] ?? '');
    const templateId = notes.slice(CONFIG_MARKER.length);
    const probe = Object.prototype.hasOwnProperty.call(probeState, id) ? probeState[id] : undefined;
    const status: ProviderConfigStatus =
      probe === undefined
        ? PROVIDER_CONFIG_STATUS.warn
        : probe.ok
          ? PROVIDER_CONFIG_STATUS.ok
          : PROVIDER_CONFIG_STATUS.err;
    return {
      id,
      label: String(e['label'] ?? id),
      templateId,
      adapter: String(e['adapter'] ?? 'openai'),
      baseUrl: String(e['baseUrl'] ?? ''),
      needsKey: e['needsKey'] === true,
      ...(Object.prototype.hasOwnProperty.call(maskedKeys, id) && typeof maskedKeys[id] === 'string'
        ? { maskedKey: maskedKeys[id] }
        : {}),
      status,
      models: probe !== undefined && probe.ok ? probe.models : [],
    };
  });
}

/** 供判据断言模板表顺序。 */
export const PROVIDER_CONFIG_TEMPLATE_IDS = TEMPLATE_ORDER;

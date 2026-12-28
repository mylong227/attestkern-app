// 设置页「模型与厂商」栏的目录取数：model.catalog 单一请求 → 模板 / 配置实例 / 当前生效项。
//
// 2026-12 精简：旧版这里还带着厂商网格的 Key 草稿、探测缓存、模型手选、编辑抽屉等
// 六组状态与动作（2026-11-02 从 SettingsSurface 抽出）。设计改为「标准模板 + 配置实例」
// 后这些字段已无消费者——配置实例自己的写动作在 `UseProviderConfigs.ts`。本文件只保留
// 目录装载（含失败原因 + 重试）与两条视图都要用的 activeId，避免两份目录互相打架。

import * as React from 'react';
import type { SettingsTabKey } from '../../models/SettingsModel.ts';
import type { AppContextValue } from '../../Context.ts';
import { useSessionResource } from '../../hooks/UseSessionResource.ts';
import type { Config, ProviderPreset, ProviderTemplate, ProviderConfig } from '../../../types/Models.ts';
import { useProviderConfigs, type ProviderConfigsState } from './UseProviderConfigs.ts';

/** 目录装载态：把「读取中 / 读取失败 / 目录真的为空」分开。 */
export type CatalogStatus = 'idle' | 'loading' | 'ready' | 'error';

/** 模型页要用到的目录状态与动作。 */
export interface ProviderCatalogState {
  /** 标准模板 + 配置实例列表（「模型接入」新视图）。 */
  configs: ProviderConfigsState;
  /** 服务端下发的预设清单（兼容旧消费者 / 目录诊断）。 */
  providers: ProviderPreset[];
  /** 当前生效配置 id（model.catalog 的 active.id 单一真源；undefined = 目录未就绪）。 */
  activeId: string | undefined;
  /** 目录装载态。 */
  catalogStatus: CatalogStatus;
  /** 目录读取失败原因（空串＝无）。 */
  catalogError: string;
  /** 重新拉目录。 */
  reloadProviders: () => void;
}

/** 设置页传给目录 hook 的依赖。 */
export interface ProviderCatalogOptions {
  /** 服务端客户端。 */
  api: AppContextValue['api'];
  /** 当前设置页（只有模型页会触发目录装载）。 */
  tab: SettingsTabKey;
  /** 提示通道。 */
  toast: AppContextValue['toast'];
  /** 配置实例写动作后刷新聊天框模型下拉。 */
  refreshModelCatalog: AppContextValue['refreshModelCatalog'];
  /** 配置实例写动作后通知壳层推进配置身份（配额等派生视图重取）。 */
  notifyConfigChanged?: AppContextValue['notifyConfigChanged'];
  /** 写动作后重拉设置快照。 */
  onReloadSettings: () => Promise<void>;
  /** 当前服务端配置（未装载时为 null）。 */
  cfg: Config | null;
}

/** 目录装载 hook 的返回值。 */
interface CatalogLoad {
  /** 标准模板清单。 */
  templates: readonly ProviderTemplate[];
  /** 用户已添加的配置实例。 */
  configRows: readonly ProviderConfig[];
  /** 服务端预设清单。 */
  providers: ProviderPreset[];
  /** 当前生效配置 id。 */
  activeId: string | undefined;
  /** 装载态与失败原因。 */
  catalogStatus: CatalogStatus;
  /** 失败原因。 */
  catalogError: string;
  /** 重新拉目录。 */
  reloadProviders: () => void;
}

/**
 * 拉厂商目录（W5：目录流收编进 useSessionResource，票号/错误/清空语义单源）。
 *
 * 失败**不静默**：写进 status/error，由模型页显示原因 + 重试；刷新失败保留上一帧卡片。
 * @param api 服务端客户端
 * @param tab 当前设置页
 * @returns 目录数据与重试入口
 */
function useCatalogLoad(api: AppContextValue['api'], tab: SettingsTabKey): CatalogLoad {
  const loadCatalog = React.useCallback(() => api.config.modelCatalog(), [api]);
  const catalog = useSessionResource({
    enabled: tab === 'model',
    load: loadCatalog,
    followTick: false,
  });
  /** 三态映射：error 优先，其次「有数据 = ready」，首取中 = loading。 */
  const catalogStatus: CatalogStatus =
    catalog.error !== null
      ? 'error'
      : catalog.data !== null
        ? 'ready'
        : catalog.loading
          ? 'loading'
          : 'idle';
  return {
    templates: catalog.data?.templates ?? [],
    configRows: catalog.data?.configs ?? [],
    providers: catalog.data?.providers ?? [],
    activeId: catalog.data?.active?.id,
    catalogStatus,
    catalogError: catalog.error ?? '',
    reloadProviders: catalog.refresh,
  };
}

/**
 * 模型页的目录状态与配置实例动作。
 * @param options 依赖（api / toast / 当前页 / 配置 / 重拉回调）
 * @returns 目录状态与动作
 */
export function useProviderCatalog(options: ProviderCatalogOptions): ProviderCatalogState {
  const load = useCatalogLoad(options.api, options.tab);
  const configs = useProviderConfigs({
    api: options.api,
    toast: options.toast,
    templates: load.templates,
    configs: load.configRows,
    cfg: options.cfg,
    reloadProviders: load.reloadProviders,
    refreshModelCatalog: options.refreshModelCatalog,
    notifyConfigChanged: options.notifyConfigChanged,
    onReloadSettings: options.onReloadSettings,
  });
  return {
    configs,
    providers: load.providers,
    activeId: load.activeId,
    catalogStatus: load.catalogStatus,
    catalogError: load.catalogError,
    reloadProviders: load.reloadProviders,
  };
}

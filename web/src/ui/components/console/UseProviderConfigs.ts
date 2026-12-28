// 设置页「模型接入」配置列表的取数与动作：模板 / 实例清单 / 添加 / 删除 / 检测 / 设默认。
//
// 与旧 `UseProviderCatalog` 的分工：旧 hook 管内建厂商网格（Key 草稿 / 抽屉），本 hook 管
// 「标准模板 + 配置实例」新列表。两者共用 `modelCatalog()` 的同一份响应——模板与实例由
// 服务端随 providers 一起下发，不另起一路请求，避免两份目录互相打架。
//
// 动作口径（设计稿 docs/design/provider-config-redesign/index.html）：
//   · 添加走 `config.update({ addProviderConfig })`，保存后立刻探测，实测模型进 probeCache；
//   · 删除走行内二次确认，确认后 `config.update({ deleteProviderConfig })`；
//   · 列表不手填模型，模型由服务端实测后供聊天框选择器消费；
//   · 一次只跑一个动作（共用 busyId），失败原因如实 toast，不静默。

import * as React from 'react';
import { t } from '../../i18n/I18n.ts';
import type { AppContextValue } from '../../Context.ts';
import type { Config, ProviderConfig, ProviderTemplate } from '../../../types/Models.ts';
import type { ProviderConfigDraft } from '../settings/ProviderConfigModal.tsx';

/** 配置列表的状态与动作（SettingsModelPane 直接消费）。 */
export interface ProviderConfigsState {
  /** 只读标准模板。 */
  templates: readonly ProviderTemplate[];
  /** 用户已添加的配置实例。 */
  configs: readonly ProviderConfig[];
  /** 添加面板是否打开。 */
  addOpen: boolean;
  /** 等待二次确认的配置 id（null = 无）。 */
  pendingDelete: string | null;
  /** 形如 `<id>:<action>` 的忙碌标记（空串 = 空闲）。 */
  busyId: string;
  /** 打开添加面板。 */
  openAdd: () => void;
  /** 关闭添加面板。 */
  closeAdd: () => void;
  /** 保存配置并立即探测。 */
  add: (draft: ProviderConfigDraft) => Promise<void>;
  /** 请求删除（进入行内确认）。 */
  askDelete: (id: string) => void;
  /** 取消删除确认。 */
  cancelDelete: () => void;
  /** 确认删除（void 包装，供列表直接绑定）。 */
  remove: (id: string) => void;
  /** 重新探测（void 包装）。 */
  probe: (id: string) => void;
  /** 设为默认（void 包装）。 */
  setDefault: (id: string) => void;
}

/** hook 入参。 */
export interface ProviderConfigsOptions {
  /** 服务端客户端。 */
  api: AppContextValue['api'];
  /** 提示通道。 */
  toast: AppContextValue['toast'];
  /** 目录下发的模板清单。 */
  templates: readonly ProviderTemplate[];
  /** 目录下发的配置实例清单。 */
  configs: readonly ProviderConfig[];
  /** 当前服务端配置（设默认时作为模型回落）。 */
  cfg: Config | null;
  /** 重新拉目录与打码 Key。 */
  reloadProviders: () => void;
  /** 刷新聊天框模型下拉。 */
  refreshModelCatalog: AppContextValue['refreshModelCatalog'];
  /** 配置实例写动作后通知壳层推进配置身份（配额等派生视图重取）。 */
  notifyConfigChanged?: AppContextValue['notifyConfigChanged'];
  /** 重拉设置快照。 */
  onReloadSettings: () => Promise<void>;
}

/**
 * 稳定且可读的实例 id：模板 id + 毫秒时间戳（36 进制），同一模板可加多条。
 * @param templateId 模板 id
 * @returns 实例 id
 */
function nextId(templateId: string): string {
  return `pc-${templateId}-${Date.now().toString(36)}`;
}

/** 动作执行器：统一忙碌标记与失败提示。 */
interface ActionRunner {
  /** 当前忙碌标记。 */
  busyId: string;
  /** 在忙碌标记下执行一段异步动作。 */
  run: (id: string, kind: string, action: () => Promise<void>) => Promise<void>;
}

/**
 * 单一动作执行器：配置列表一次只跑一个动作，避免并发写同一份配置段。
 * @param toast 提示通道
 * @returns 忙碌标记与执行器
 */
function useActionRunner(toast: AppContextValue['toast']): ActionRunner {
  const [busyId, setBusyId] = React.useState<string>('');
  const run = async (id: string, kind: string, action: () => Promise<void>): Promise<void> => {
    setBusyId(`${id}:${kind}`);
    try {
      await action();
    } catch (e) {
      toast(t('操作失败：{msg}', { msg: (e as Error).message }), 'err');
    } finally {
      setBusyId('');
    }
  };
  return { busyId, run };
}

/** 不带忙碌标记的探测本体（供「添加」串接复用）。 */
type ProbeBody = (id: string, label: string) => Promise<void>;

/**
 * 配置写动作集合（均不含忙碌标记，由外层 run 包）。
 */
interface ConfigActions {
  /** 保存并探测。 */
  add: (draft: ProviderConfigDraft) => Promise<void>;
  /** 删除。 */
  remove: (id: string) => Promise<void>;
  /** 探测。 */
  probe: ProbeBody;
  /** 设为默认。 */
  setDefault: (id: string) => Promise<void>;
}

/**
 * 组装四类写动作。
 * @param options hook 入参
 * @param refresh 动作后的统一刷新入口
 * @param closeAdd 关闭添加面板
 * @param cancelDelete 取消删除确认
 * @returns 动作集合
 */
function useConfigActions(
  options: ProviderConfigsOptions,
  refresh: () => void,
  closeAdd: () => void,
  cancelDelete: () => void,
): ConfigActions {
  const probe: ProbeBody = async (id, label) => {
    const result = (await options.api.config.probeModels(id)).providers[0];
    if (result === undefined) throw new Error(t('厂商未返回结果'));
    if (!result.ok) throw new Error(result.error ?? t('未知原因'));
    options.toast(
      t('{name} 连通（{count} 个模型）', { name: label, count: result.models.length }),
      'ok',
    );
    refresh();
  };

  const add = async (draft: ProviderConfigDraft): Promise<void> => {
    const tpl = options.templates.find((item) => item.id === draft.templateId);
    if (tpl === undefined || draft.baseUrl.trim() === '') return;
    const id = nextId(tpl.id);
    const label = draft.label.trim() !== '' ? draft.label.trim() : tpl.label;
    await options.api.config.updateConfig({
      addProviderConfig: {
        id,
        label,
        templateId: tpl.id,
        adapter: tpl.adapter,
        baseUrl: draft.baseUrl.trim(),
        needsKey: tpl.needsKey,
        key: draft.key,
      },
    });
    closeAdd();
    options.toast(t('{name} 配置已保存', { name: label }), 'ok');
    refresh();
    await probe(id, label);
  };

  const remove = async (id: string): Promise<void> => {
    const hit = options.configs.find((c) => c.id === id);
    await options.api.config.updateConfig({ deleteProviderConfig: id });
    cancelDelete();
    options.toast(t('{name} 配置已删除', { name: hit?.label ?? id }), 'ok');
    refresh();
    await options.onReloadSettings();
  };

  const setDefault = async (id: string): Promise<void> => {
    const cfg = options.configs.find((c) => c.id === id);
    const model = cfg?.models[0] ?? (options.cfg?.model !== '' ? options.cfg?.model : undefined);
    if (cfg === undefined || model === undefined || model === '') {
      options.toast(t('没有可用模型，请先检测'), 'err');
      return;
    }
    await options.api.config.updateConfig({ enableProvider: id, model });
    options.toast(
      t('{name} 已设为默认（模型 {model}），下一条消息即生效', { name: cfg.label, model }),
      'ok',
    );
    refresh();
    await options.onReloadSettings();
  };

  return { add, remove, probe, setDefault };
}

/**
 * 模型接入配置列表的完整状态与动作。
 * @param options hook 入参
 * @returns 列表状态与动作
 */
export function useProviderConfigs(options: ProviderConfigsOptions): ProviderConfigsState {
  const [addOpen, setAddOpen] = React.useState<boolean>(false);
  const [pendingDelete, setPendingDelete] = React.useState<string | null>(null);
  const runner = useActionRunner(options.toast);
  const refresh = React.useCallback((): void => {
    options.reloadProviders();
    options.refreshModelCatalog?.();
    options.notifyConfigChanged?.();
  }, [options.reloadProviders, options.refreshModelCatalog, options.notifyConfigChanged]);
  const actions = useConfigActions(
    options,
    refresh,
    () => setAddOpen(false),
    () => setPendingDelete(null),
  );

  const add = async (draft: ProviderConfigDraft): Promise<void> => {
    await runner.run(draft.templateId, 'add', () => actions.add(draft));
  };
  const remove = (id: string): void => {
    void runner.run(id, 'delete', () => actions.remove(id));
  };
  const probe = (id: string): void => {
    const label = options.configs.find((c) => c.id === id)?.label ?? id;
    void runner.run(id, 'probe', () => actions.probe(id, label));
  };
  const setDefault = (id: string): void => {
    void runner.run(id, 'default', () => actions.setDefault(id));
  };

  return {
    templates: options.templates,
    configs: options.configs,
    addOpen,
    pendingDelete,
    busyId: runner.busyId,
    openAdd: () => setAddOpen(true),
    closeAdd: () => setAddOpen(false),
    add,
    askDelete: setPendingDelete,
    cancelDelete: () => setPendingDelete(null),
    remove,
    probe,
    setDefault,
  };
}

// 设置页「模型与厂商」栏：模型接入配置列表（标准模板 + 实例）+ 默认模型与端点。
//
// 2026-12 重设计：旧版是「内建厂商网格 + 编辑抽屉」——厂商模块写死在预设表里，
// 每接一家就得改代码。新版按用户口径改为「标准模板 + 配置实例」：站点只提供四类
// 协议模板，用户点「添加配置」后生成实例，实例列表可测试 / 设默认 / 删除；可选模型
// 由服务端实测拉取，不出现在配置列表，只在聊天框选择器里呈现。
//
// 「默认模型与端点」「模型角色路由」两张卡保持不变；目录读取失败仍显示原因 + 重试
// （不静默），成功但无配置时由列表自身给出引导。

import { LOAD_STATE, STATUS } from '@attestkern/app-contracts';
import { t } from '../../i18n/I18n.ts';
import type { SettingsModel } from '../../models/SettingsModel.ts';
import { ConsoleCard, ConsoleSettingRow } from './ConsoleUI.tsx';
import { ModelRouterCard } from './ModelRouterCard.tsx';
import { ProviderConfigModal } from '../settings/ProviderConfigModal.tsx';
import { ProviderConfigList } from '../settings/ProviderConfigList.tsx';
import { fieldsOf } from './SettingsFields.ts';
import type { CatalogStatus, ProviderCatalogState } from './UseProviderCatalog.ts';
import type { Config } from '../../../types/Models.ts';
import Button from 'antd/es/button';

/** 目录提示条的入参。 */
interface CatalogNoticeProps {
  /** 目录装载态。 */
  status: CatalogStatus;
  /** 读取失败原因。 */
  error: string;
  /** 配置列表是否为空（只有空清单才显示「读取中 / 目录为空」）。 */
  empty: boolean;
  /** 重试回调。 */
  onRetry: () => void;
}

/**
 * 目录提示条：失败原因 + 重试 / 读取中。
 * @param props 组件入参
 * @returns 提示条；无需提示时为 null
 */
function CatalogNotice(props: CatalogNoticeProps): ReactElement | null {
  if (props.status === LOAD_STATE.error) {
    return (
      <div className="sp-load-error" role="alert">
        <span>{t('读取厂商目录失败：{msg}', { msg: props.error })}</span>
        <Button onClick={props.onRetry}>
          {t('重试')}
        </Button>
      </div>
    );
  }
  if (!props.empty) return null;
  if (props.status === STATUS.ready) return null;
  return <p className="csl-empty">{t('读取厂商目录…')}</p>;
}

/** 「模型与厂商」栏的入参（只包含这一栏真正用到的字段）。 */
export interface SettingsModelPaneProps {
  /** 厂商目录状态与动作。 */
  catalog: ProviderCatalogState;
  /** 当前服务端配置（用于模型路由卡与默认模型展示）。 */
  cfg: Config | null;
  /** 设置模型（字段行读写通道）。 */
  settings: SettingsModel;
}

/**
 * 「模型与厂商」栏：模型接入列表 + 默认模型与端点 + 角色路由。
 * @param props 组件入参
 * @returns 模型页节点
 */
export function SettingsModelPane(props: SettingsModelPaneProps): ReactElement {
  const { catalog } = props;
  const configs = catalog.configs;
  return (
    <>
      <ConsoleCard
        title={t('模型接入')}
        meta={configs.configs.length === 0 ? undefined : t('{n} 条配置', { n: configs.configs.length })}
        description={t('点击「添加配置」选择标准模板；保存后自动获取可选模型，聊天框即时可用。')}
        actions={
          <>
            <Button onClick={catalog.reloadProviders}>
              {t('刷新')}
            </Button>
            <Button type="primary" onClick={configs.openAdd}>
              {t('＋ 添加配置')}
            </Button>
          </>
        }
      >
        <CatalogNotice
          status={catalog.catalogStatus}
          error={catalog.catalogError}
          empty={configs.configs.length === 0}
          onRetry={catalog.reloadProviders}
        />
        <ProviderConfigList
          configs={configs.configs}
          templates={configs.templates}
          activeId={catalog.activeId}
          busyId={configs.busyId}
          pendingDelete={configs.pendingDelete}
          onAskDelete={configs.askDelete}
          onCancelDelete={configs.cancelDelete}
          onDelete={configs.remove}
          onProbe={configs.probe}
          onSetDefault={configs.setDefault}
        />
      </ConsoleCard>
      <ConsoleCard
        title={t('默认模型与端点')}
        description={t('默认模型用于新会话；自定义端点留空即回落厂商默认端点。')}
      >
        {fieldsOf('model').map((field) => (
          <ConsoleSettingRow key={String(field.key)} field={field} model={props.settings} />
        ))}
      </ConsoleCard>
      <ModelRouterCard cfg={props.cfg} settings={props.settings} />
      <ProviderConfigModal
        open={configs.addOpen}
        templates={configs.templates}
        onClose={configs.closeAdd}
        onSave={configs.add}
      />
    </>
  );
}

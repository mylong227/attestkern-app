// 「模型接入」配置列表：圆角列表行（厂商 / 协议 / 端点 / 状态 / 操作），可测试 / 设默认 / 删除。
//
// 对应设计稿 docs/design/provider-config-redesign/index.html。关键口径：
//   · 列表项不显示「可选模型」（模型只在聊天框选择器里出现）；
//   · 端点等宽并单行省略，不撑高行；
//   · 删除走行内二次确认（取消 / 删除），防误删。

import Button from 'antd/es/button';
import { PROVIDER_CONFIG_STATUS } from '@attestkern/app-contracts';
import { icon } from '../../kit/Icon.tsx';
import type { ProviderConfig, ProviderTemplate } from '../../../types/Models.ts';
import { t } from '../../i18n/I18n.ts';

/** ProviderConfigList 的入参。 */
export interface ProviderConfigListProps {
  /** 配置实例。 */
  configs: readonly ProviderConfig[];
  /** 模板清单（协议列展示用）。 */
  templates: readonly ProviderTemplate[];
  /** 当前生效实例 id（单一真源）。 */
  activeId: string | undefined;
  /** 正在忙碌的实例 id（形如 `<id>:<action>`）。 */
  busyId: string;
  /** 待删除确认的实例 id。 */
  pendingDelete: string | null;
  /** 请求删除确认。 */
  onAskDelete: (id: string) => void;
  /** 取消删除。 */
  onCancelDelete: () => void;
  /** 确认删除。 */
  onDelete: (id: string) => void;
  /** 连通检测。 */
  onProbe: (id: string) => void;
  /** 设为默认。 */
  onSetDefault: (id: string) => void;
}

/** 状态点的文案与色调。 */
function statusOf(cfg: ProviderConfig): { glyph: string; text: string; tone: string } {
  if (cfg.status === PROVIDER_CONFIG_STATUS.ok) {
    return { glyph: '●', text: t('已连接 · {n}', { n: cfg.models.length }), tone: 'ok' };
  }
  if (cfg.status === PROVIDER_CONFIG_STATUS.err) {
    return { glyph: '!', text: t('检测失败'), tone: 'err' };
  }
  return { glyph: '○', text: t('待检测'), tone: '' };
}

/**
 * 配置列表（圆角行 + 列对齐）。
 * @param props 组件入参
 * @returns 列表节点
 */
export function ProviderConfigList(props: ProviderConfigListProps): ReactElement {
  const {
    configs,
    templates,
    activeId,
    busyId,
    pendingDelete,
    onAskDelete,
    onCancelDelete,
    onDelete,
    onProbe,
    onSetDefault,
  } = props;
  if (configs.length === 0) {
    return <p className="pcl-empty">{t('还没有任何配置。点击「＋ 添加配置」接入第一个厂商。')}</p>;
  }
  return (
    <div className="pcl">
      <div className="pcl-head" aria-hidden="true">
        <span>{t('厂商')}</span>
        <span>{t('协议')}</span>
        <span>{t('端点')}</span>
        <span>{t('状态')}</span>
        <span style={{ textAlign: 'right' }}>{t('操作')}</span>
      </div>
      {configs.map((cfg) => {
        const st = statusOf(cfg);
        const tpl = templates.find((x) => x.id === cfg.templateId);
        const isActive = cfg.id === activeId;
        const busy = busyId.startsWith(`${cfg.id}:`);
        return (
          <div key={cfg.id} className="pcl-row">
            <div className="pcl-name">
              <span className={'pcl-dot ' + st.tone} aria-hidden="true" />
              <b title={cfg.label}>{cfg.label}</b>
            </div>
            <div className="pcl-cell">{t(tpl?.label ?? cfg.adapter)}</div>
            <div className="pcl-cell mono" title={cfg.baseUrl}>
              {cfg.baseUrl}
            </div>
            <div className={'pcl-cell pcl-state ' + st.tone}>
              <span aria-hidden="true">{st.glyph}</span> {st.text}
            </div>
            <div className="pcl-ops">
              {pendingDelete === cfg.id ? (
                <>
                  <span className="pcl-confirm">{t('删除此配置？')}</span>
                  <Button size="small" onClick={onCancelDelete}>
                    {t('取消')}
                  </Button>
                  <Button size="small" danger onClick={() => onDelete(cfg.id)}>
                    {t('删除')}
                  </Button>
                </>
              ) : (
                <>
                  <Button size="small" disabled={busy} onClick={() => onProbe(cfg.id)}>
                    {t('测试')}
                  </Button>
                  <button
                    type="button"
                    className={'pcl-radio' + (isActive ? ' on' : '')}
                    onClick={() => onSetDefault(cfg.id)}
                    disabled={busy}
                  >
                    <i aria-hidden="true" />
                    {t('默认')}
                  </button>
                  <Button
                    size="small"
                    className="pcl-del"
                    aria-label={t('删除 {name}', { name: cfg.label })}
                    icon={icon('x', { size: 12 })}
                    onClick={() => onAskDelete(cfg.id)}
                  />
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

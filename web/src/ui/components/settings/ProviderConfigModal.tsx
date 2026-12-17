// 「添加配置」弹面板：选标准模板 → 带出默认端点 → 填名称/Key → 保存（保存后由检测拉取模型）。
//
// 对应设计稿 docs/design/provider-config-redesign/index.html。关键口径：
//   · 模板只读（协议 + 默认端点），同一模板可加多条，用名称区分；
//   · 「可选模型」是只读说明——模型在保存后由厂商实测拉取，不在本面板手填；
//   · Key 服务端打码，界面只提交一次明文，不回显。

import Modal from 'antd/es/modal';
import Button from 'antd/es/button';
import Input from 'antd/es/input';
import * as React from 'react';
import type { ProviderTemplate } from '../../../types/Models.ts';
import { t } from '../../i18n/I18n.ts';

/** 一条待保存的配置实例（面板产出）。 */
export interface ProviderConfigDraft {
  /** 稳定 id（调用方生成）。 */
  id: string;
  /** 实例名称（留空用模板名）。 */
  label: string;
  /** 来源模板 id。 */
  templateId: string;
  /** 端点。 */
  baseUrl: string;
  /** API Key（本地模板可空）。 */
  key: string;
}

/** ProviderConfigModal 的入参。 */
export interface ProviderConfigModalProps {
  /** 弹层是否打开。 */
  open: boolean;
  /** 标准模板清单。 */
  templates: readonly ProviderTemplate[];
  /** 关闭回调。 */
  onClose: () => void;
  /** 保存回调（由 hook 落盘 + 触发检测）。 */
  onSave: (draft: ProviderConfigDraft) => Promise<void>;
}

/**
 * 添加配置弹面板。
 * @param props 组件入参
 * @returns 弹层节点
 */
export function ProviderConfigModal(props: ProviderConfigModalProps): ReactElement {
  const { open, templates, onClose, onSave } = props;
  const [selected, setSelected] = React.useState<string>('');
  const [label, setLabel] = React.useState('');
  const [baseUrl, setBaseUrl] = React.useState('');
  const [key, setKey] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  // 打开时重置为第一张模板（选中即带出默认端点）。用 ref 钉住「本次打开已初始化」：
  // 目录在后台刷新会换掉 templates 数组引用，若直接依赖它重跑，用户正在填的名称/Key
  // 会被无声清空。关闭时清标记，下次打开重新初始化。
  const initialized = React.useRef<boolean>(false);
  React.useEffect(() => {
    if (!open) {
      initialized.current = false;
      return;
    }
    if (initialized.current) return;
    const first = templates[0];
    if (first === undefined) return;
    initialized.current = true;
    setSelected(first.id);
    setLabel('');
    setBaseUrl(first.defaultBaseUrl);
    setKey('');
  }, [open, templates]);

  const pickTemplate = (tpl: ProviderTemplate): void => {
    setSelected(tpl.id);
    setBaseUrl(tpl.defaultBaseUrl);
  };

  const current = templates.find((t) => t.id === selected);
  const submit = async (): Promise<void> => {
    if (current === undefined || baseUrl.trim() === '') {
      return;
    }
    setBusy(true);
    try {
      await onSave({
        id: '', // 由 hook 生成（模板 + 时间戳），面板不关心命名规则
        label: label.trim(),
        templateId: current.id,
        baseUrl: baseUrl.trim(),
        key,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={t('添加配置')}
      footer={null}
      destroyOnHidden
      width={560}
    >
      <p style={{ color: 'var(--faint)', fontSize: 12, margin: '0 0 14px' }}>
        {t('选中模板即带出默认端点；同一模板可添加多次，用名称区分不同端点。')}
      </p>

      <div className="pcm-field">
        <div className="pcm-label">{t('协议模板')}</div>
        <div className="pcm-tpls">
          {templates.map((tpl) => (
            <button
              type="button"
              key={tpl.id}
              className={'pcm-tpl' + (selected === tpl.id ? ' on' : '')}
              onClick={() => pickTemplate(tpl)}
            >
              <b>{t(tpl.label)}</b>
              <span>{t(tpl.hint)}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="pcm-field">
        <div className="pcm-label">
          {t('名称')}
          <small>{t('留空则用模板名')}</small>
        </div>
        <Input
          aria-label={t('配置名称')}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder={current?.label ?? ''}
        />
      </div>

      <div className="pcm-field">
        <div className="pcm-label">{t('端点')}</div>
        <Input
          aria-label={t('端点')}
          className="mono"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="https://api.example.com/v1"
        />
      </div>

      <div className="pcm-field">
        <div className="pcm-label">
          {t('API Key')}
          <small>{t('服务端打码存储')}</small>
        </div>
        <Input.Password
          aria-label={t('API Key')}
          className="mono"
          visibilityToggle={false}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={current?.needsKey === false ? t('本地模型可留空') : ''}
        />
      </div>

      <div className="pcm-field">
        <div className="pcm-label">
          {t('可选模型')}
          <small>{t('无需填写')}</small>
        </div>
        <div className="pcm-auto">
          <span aria-hidden="true">⟳</span>
          {t('保存后自动从厂商拉取固定可选清单')}
        </div>
      </div>

      <div className="pcm-foot">
        <span>{t('模型由厂商自动提供，配置成功即写入列表')}</span>
        <div>
          <Button onClick={onClose}>{t('取消')}</Button>
          <Button
            type="primary"
            loading={busy}
            disabled={busy || baseUrl.trim() === ''}
            onClick={() => void submit()}
          >
            {t('保存并测试')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

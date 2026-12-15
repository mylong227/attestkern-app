// 表单原件：字段标签、输入控件、分节、复选框行、弹窗骨架。
//
// 为什么要单独一层：交付功能的弹窗有 18 种，字段样式、可选标记、帮助文案和焦点态必须
// **一处定义**。此前每个弹窗用内联 label/input 拼，正是「浅色下输入框看不见」的根因——
// 字段边框用了 1.2:1 的容器发丝线，而不是承担 WCAG 1.4.11 的控件边界色。

import * as React from 'react';
import Button from 'antd/es/button';
import Modal from 'antd/es/modal';
import { t } from '../../i18n/I18n.ts';

/** 弹窗层级：必须高于聚焦工作台（1050），否则从工作台打开的弹窗会被工作区整块盖住。 */
const COLLAB_MODAL_Z_INDEX = 1200;

/** 字段标签 + 控件 + 帮助文案。 */
export function FormField({
  label,
  optional = false,
  hint,
  mono = false,
  children,
}: {
  label: string;
  optional?: boolean;
  hint?: string;
  mono?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <label className={'collab-field' + (mono ? ' is-mono' : '')}>
      <span className="collab-field-label">
        {label}
        {optional ? <em>{t('可选')}</em> : null}
      </span>
      {children}
      {hint !== undefined ? <small className="collab-field-hint">{hint}</small> : null}
    </label>
  );
}

/** 单行输入。 */
export function TextInput({
  value,
  onChange,
  placeholder,
  type = 'text',
  readOnly = false,
  inputMode,
  min,
  max,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: string;
  readOnly?: boolean;
  inputMode?: 'text' | 'numeric' | 'decimal';
  min?: string;
  max?: string;
}): React.ReactElement {
  return (
    <input
      className="collab-input"
      type={type}
      value={value}
      readOnly={readOnly}
      inputMode={inputMode}
      min={min}
      max={max}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
      autoComplete={type === 'password' ? 'new-password' : 'off'}
    />
  );
}

/** 多行输入。 */
export function TextArea({
  value,
  onChange,
  placeholder,
  rows = 3,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
}): React.ReactElement {
  return (
    <textarea
      className="collab-input collab-textarea"
      value={value}
      rows={rows}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** 下拉选择（原生 select，选项由调用方给）。 */
export function SelectInput({
  value,
  onChange,
  children,
}: {
  value: string;
  onChange: (value: string) => void;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <select
      className="collab-input collab-select"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {children}
    </select>
  );
}

/** 复选行：标题 + 可选说明。 */
export function CheckRow({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
}): React.ReactElement {
  return (
    <label className="collab-check">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="collab-check-text">
        {label}
        {description !== undefined ? <small>{description}</small> : null}
      </span>
    </label>
  );
}

/** 分节：序号 + 标题 + 说明 + 双列网格。 */
export function FormSection({
  step,
  title,
  description,
  children,
}: {
  step?: string;
  title: string;
  description?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <section className="collab-section">
      <header className="collab-section-head">
        {step !== undefined ? <span className="collab-step">{step}</span> : null}
        <div>
          <h4>{title}</h4>
          {description !== undefined ? <p>{description}</p> : null}
        </div>
      </header>
      <div className="collab-grid">{children}</div>
    </section>
  );
}

/** 跨两列的单元格包装。 */
export function Span({ children }: { children: React.ReactNode }): React.ReactElement {
  return <div className="collab-span">{children}</div>;
}

/** 弹窗骨架属性。 */
export interface CollabModalProps {
  readonly open: boolean;
  readonly title: string;
  readonly subtitle?: string;
  readonly width: number;
  readonly busy: boolean;
  readonly error: string | null;
  readonly submitLabel: string;
  readonly footerNote?: string;
  /** 是否显示主提交按钮（纯结果类弹窗只看不回填）。 */
  readonly showSubmit?: boolean;
  readonly secondaryActions?: React.ReactNode;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
  readonly children: React.ReactNode;
}

/**
 * 交付功能统一弹窗：标题区 + 可滚动正文 + 固定底栏。
 * @param props 见 CollabModalProps
 * @returns 模态框
 */
export function CollabModal(props: CollabModalProps): React.ReactElement {
  const {
    open,
    title,
    subtitle,
    width,
    busy,
    error,
    submitLabel,
    footerNote,
    showSubmit = true,
    secondaryActions,
    onSubmit,
    onCancel,
    children,
  } = props;

  // Esc 只关闭本弹窗。控制台面板自身在 window 上监听 Esc（关闭整个面板），
  // 因此在捕获阶段拦下：先关弹窗，不再冒泡到控制台。
  const cancelRef = React.useRef(onCancel);
  const bodyRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    cancelRef.current = onCancel;
  }, [onCancel]);
  React.useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancelRef.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open]);

  return (
    <Modal
      open={open}
      width={width}
      className="collab-modal"
      zIndex={COLLAB_MODAL_Z_INDEX}
      style={{ top: '6vh' }}
      afterOpenChange={(isOpen) => {
        // 打开后把焦点交给第一个字段，而不是右上角关闭按钮：表单是主任务。
        if (!isOpen) return;
        const first = bodyRef.current?.querySelector<HTMLElement>(
          'input:not([type="checkbox"]), textarea, select',
        );
        first?.focus();
      }}
      onCancel={onCancel}
      title={
        <div className="collab-modal-heading">
          <h3>{title}</h3>
          {subtitle !== undefined ? <p>{subtitle}</p> : null}
        </div>
      }
      footer={
        <div className="collab-modal-foot">
          <span className="collab-modal-foot-note">{footerNote}</span>
          <div className="collab-modal-foot-actions">
            {secondaryActions}
            <Button onClick={onCancel}>{showSubmit ? t('取消') : t('关闭')}</Button>
            {showSubmit ? (
              <Button type="primary" loading={busy} onClick={onSubmit}>
                {submitLabel}
              </Button>
            ) : null}
          </div>
        </div>
      }
    >
      {error !== null ? (
        <div role="alert" className="collab-error">
          {error}
        </div>
      ) : null}
      <div className="collab-modal-body" ref={bodyRef}>
        {children}
      </div>
    </Modal>
  );
}

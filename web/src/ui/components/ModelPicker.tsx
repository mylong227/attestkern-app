// 模型选择弹窗（把「模型」与「推理强度」合到一处）
//
// 为什么合并（2026-10-17 用户要求）：
//   输入区原先并排两个下拉——「推理强度」与「模型」——各占一格，加在一起是输入行里
//   最宽的两块 chrome，而它们其实是**同一个决定的两半**：换模型往往就要跟着调强度。
//   合并后输入行少一个控件，且"模型 + 它的强度"在同一个面板里一次看完。
//
// 为什么档位改成进度条（而不是继续用列表）：
//   强度是一维的**有序量**，列表却把它表达成并列的 5 个词（极简/弱/中/强/极强），
//   读数要靠把词翻译成序。进度条把这个序直接画出来——填充比例就是强度，
//   一眼可读、可盲点（点第 4 段就是"强"），且与单色体系天然相容（只用明度表达）。
//
// 无障碍口径：模型是 `listbox + option`（点击即选），档位是 `radiogroup + radio`
// （每段是可聚焦的 radio，方向键切换）。两处都不靠颜色区分，符合 DESIGN_SYSTEM §2.4。
//
// 2026-10-17 二次调整：删除了模型**筛选框**。模型清单通常只有个位数（真实厂商 3–10 个），
// 筛选框却让每次打开都多出一次"忽略它 / 先输字"的决策，还占掉列表上方一整行。
// 清单长到需要筛选时再加回来——那时它才有存在理由。

import * as React from 'react';
import { icon } from '../kit/Icon.tsx';
import { ComposerOptions } from '../models/ComposerOptions.ts';
import { MenuFocusModel } from '../models/MenuFocusModel.ts';
import { ActivationKeys } from '../models/ActivationKeys.ts';
import { usePopoverMenu } from './UsePopoverMenu.ts';
import { t } from '../i18n/I18n.ts';

/** 本弹层在互斥控制器里的身份。 */
const POPOVER_ID = 'model';

/** ModelPicker 组件的入参。 */
export interface ModelPickerProps {
  /** 当前模型值。 */
  model: string;
  /** 可用模型清单（服务端下发优先）。 */
  modelOptions?: readonly string[];
  /** 当前推理强度。 */
  reasoning: string;
  /** 该厂商合法的强度档位（决定进度条有几段）。 */
  reasoningOptions?: readonly string[];
  /** 每模型推理档位表（adaptive-reasoning）：优先于厂商档，模型级 [] = 确证不支持。 */
  effortsByModel?: Record<string, string[]>;
  /** 厂商展示名（可选，用于标题后缀）。 */
  providerLabel?: string;
  /** 选中模型。 */
  onModelChange: (m: string) => void;
  /** 选中强度。 */
  onReasoningChange: (v: string) => void;
}

/**
 * 推理强度进度条：分段可点选 + 方向键连续调档。
 *
 * 从 `ModelPicker` 抽出（2026-10-28）：组件体已逼近 `check.mjs` 的函数体上限，
 * 而这段是自成一体的子职责（有序量的刻度 + 键盘步进）。
 * @param props 档位、当前值与回调
 * @returns 分隔线 + 标题 + 进度条
 */
function ModelPickerLadder(props: {
  readonly ladder: ReturnType<typeof ComposerOptions.ladder>;
  readonly step: number;
  readonly currentLabel: string;
  readonly current: string;
  readonly onReasoningChange: (value: string) => void;
}): ReactElement {
  const { ladder, step, currentLabel, current, onReasoningChange } = props;
  /**
   * 方向键切档位：进度条是有序量，用户预期左右键能连续调（而不是必须 Tab 到某一段）。
   * @param e 键盘事件
   */
  const onLadderKey = (e: React.KeyboardEvent): void => {
    if (ladder.length === 0) return;
    const forward = e.key === 'ArrowRight' || e.key === 'ArrowUp';
    const backward = e.key === 'ArrowLeft' || e.key === 'ArrowDown';
    if (!forward && !backward) return;
    e.preventDefault();
    e.stopPropagation();
    const next = Math.min(ladder.length - 1, Math.max(0, step + (forward ? 1 : -1)));
    const item = ladder[next];
    if (item !== undefined && item.value !== current) onReasoningChange(item.value);
  };
  return (
    <>
      <div className="mp-sep" />
      <div className="mp-head">
        <span className="mp-head-title">{t('推理强度')}</span>
        <span className="mp-head-value">{currentLabel}</span>
      </div>
      <div className="mp-ladder" role="radiogroup" aria-label={t('推理强度')} onKeyDown={onLadderKey} tabIndex={0}>
        {ladder.map((o, i) => {
          const isCurrent = o.value === current;
          return (
            <button
              key={o.value}
              type="button"
              className={'mp-step' + (i <= step ? ' on' : '') + (isCurrent ? ' current' : '')}
              role="radio"
              aria-checked={isCurrent ? 'true' : 'false'}
              // 每段都可单独点选：进度条同时是"刻度"与"目标"
              aria-label={t('推理强度 {name}', { name: o.label })}
              title={o.label}
              onClick={() => onReasoningChange(o.value)}
            >
              <span className="mp-step-fill" />
              <span className="mp-step-name">{o.label}</span>
            </button>
          );
        })}
      </div>
    </>
  );
}

/**
 * 可用模型列表。
 * @param props 模型清单、当前值、焦点与选择回调。
 * @returns 列表节点。
 */
function ModelList(props: {
  models: string[];
  model: string;
  activeItem: number;
  onFocusItem: (index: number) => void;
  onPick: (value: string) => void;
}): ReactElement {
  return (
    <div className="mp-list" role="listbox" aria-label={t('可用模型')}>
      {props.models.map((m, index) => (
        <div
          key={m}
          className={'mp-item' + (m === props.model ? ' active' : '')}
          role="option"
          aria-selected={m === props.model ? 'true' : 'false'}
          data-menu-item
          tabIndex={MenuFocusModel.tabIndexFor(index, props.activeItem)}
          onFocus={() => props.onFocusItem(index)}
          onClick={() => props.onPick(m)}
          onKeyDown={(e: React.KeyboardEvent) => {
            ActivationKeys.activate(e, () => props.onPick(m));
          }}
        >
          <span className="mp-item-name">{m}</span>
          {m === props.model ? <span className="mp-item-mark">{t('当前')}</span> : null}
        </div>
      ))}
    </div>
  );
}

/**
 * 模型选择触发器（含可访问名与展开态）。
 * @param props 触发文案、开合态、回调与菜单内容。
 * @returns 触发器节点。
 */
function ModelTrigger(props: {
  open: boolean;
  label: string;
  reasoningLabel: string;
  providerLabel?: string | undefined;
  toggle: (e: React.MouseEvent) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
  triggerRef: React.RefObject<HTMLDivElement | null>;
  children: React.ReactNode;
}): ReactElement {
  const { open, label, reasoningLabel, providerLabel, toggle, onKeyDown, triggerRef } = props;
  return (
    <div
      className="mp"
      title={`${label}${providerLabel !== undefined && providerLabel !== '' ? ' · ' + providerLabel : ''}`}
      role="button"
      aria-haspopup="listbox"
      aria-expanded={open ? 'true' : 'false'}
      aria-label={
        reasoningLabel !== ''
          ? t('模型与推理强度 · {name}', { name: `${label} ${reasoningLabel}` })
          : t('模型与推理强度 · {name}', { name: label })
      }
      onClick={toggle}
      onKeyDown={onKeyDown}
      tabIndex={0}
      ref={(el: HTMLDivElement | null) => {
        triggerRef.current = el;
      }}
    >
      <span className="mp-ico">{icon('brain', { size: 14 })}</span>
      <span className="mp-label">{label}</span>
      {reasoningLabel !== '' ? <span className="mp-sub">{reasoningLabel}</span> : null}
      <span className="mp-caret">▾</span>
      {props.children}
    </div>
  );
}

/**
 * 触发按钮上的两段文案。
 *
 * 强度只在"该**模型**确实有档位"且"当前值非空"时才显示（adaptive-reasoning 起按模型判定：
 * hasLadder 已含"模型级确证不支持 ⇒ 隐藏"的分支）：本地/未知厂商的 `reasoningEffort`
 * 可能是空数组（providers.json 里 Ollama 就是"空数组让 UI 显示无推理档位"），
 * 那时显示一个空强度会让按钮读起来像坏了。模型名缺失（未接入）则回落到「模型」占位。
 * @param model 当前模型值
 * @param reasoning 当前强度值
 * @param hasLadder 该模型是否渲染档位进度条
 * @returns 触发按钮文案
 */
function triggerTexts(
  model: string,
  reasoning: string,
  hasLadder: boolean,
): { label: string; reasoningLabel: string } {
  return {
    label: model !== '' ? model : t('模型'),
    reasoningLabel: reasoning !== '' && hasLadder ? ComposerOptions.reasoningLabel(reasoning) : '',
  };
}

/**
 * 组合选择器：模型清单 + 推理强度进度条。
 * @param props 组件入参
 * @returns 弹窗节点
 */
export function ModelPicker(props: ModelPickerProps): ReactElement {
  const { model, modelOptions, reasoning, reasoningOptions, effortsByModel, providerLabel, onModelChange, onReasoningChange } = props;
  const { open, setOpen, triggerRef, menu, toggle, stopBubble, onTriggerKeyDown } =
    usePopoverMenu(POPOVER_ID);

  // 2026-10-17：**筛选框已删除**（用户要求）。理由不只是"多余"——厂商可用模型通常只有个位数
  // （夹具 2 个、真实厂商 3–10 个），而筛选框让"打开弹窗"多出一次"要么忽略它、要么先输字"的
  // 决策成本，还占掉列表上方一整行高度。清单长到需要筛选时再加回来（那时它才有存在理由）。
  const models = ComposerOptions.models(model, modelOptions);
  // 档位源按**当前模型**解析（2026-12-17 起以模型身份为真源）：服务端下发的空数组一律
  // 表示“该模型没有可选强度”，进度条整条隐藏；未下发（旧服务端）才回落内置兜底。
  // 模型只显示它实际能设置的档位——越界的旧值不占一段，而是钳到最近合法档显示。
  const efforts = ComposerOptions.effortsFor(model, effortsByModel, reasoningOptions);
  const ladder = efforts !== undefined && efforts.length === 0 ? [] : ComposerOptions.ladder(efforts);
  const allowed = ladder.map((o) => o.value);
  const shown =
    allowed.length === 0 || reasoning === ''
      ? ''
      : allowed.includes(reasoning)
        ? reasoning
        : ComposerOptions.closestLevel(allowed, reasoning);
  const step = Math.max(0, allowed.indexOf(shown));
  const currentLabel = shown !== '' ? ComposerOptions.reasoningLabel(shown) : '';
  const hasLadder = ladder.length > 0;
  const { label, reasoningLabel } = triggerTexts(model, shown, hasLadder);

  return (
    <ModelTrigger
      open={open}
      label={label}
      reasoningLabel={reasoningLabel}
      {...(providerLabel !== undefined ? { providerLabel } : {})}
      toggle={toggle}
      onKeyDown={onTriggerKeyDown}
      triggerRef={triggerRef}
    >
      {open ? (
        <div
          className="mp-menu"
          onClick={stopBubble}
          onKeyDown={menu.onMenuKeyDown}
          ref={(el: HTMLDivElement | null) => {
            menu.menuRef.current = el;
          }}
        >
          <div className="mp-head">
            <span className="mp-head-title">{t('模型')}</span>
            {providerLabel !== undefined && providerLabel !== '' ? (
              <span className="mp-head-sub">{providerLabel}</span>
            ) : null}
          </div>
          <ModelList
            models={models}
            model={model}
            activeItem={menu.activeItem}
            onFocusItem={menu.setActiveItem}
            onPick={(value) => {
              onModelChange(value);
              setOpen(false);
            }}
          />

          {hasLadder ? (
            <ModelPickerLadder
              ladder={ladder}
              step={step}
              currentLabel={currentLabel}
              current={shown}
              onReasoningChange={onReasoningChange}
            />
          ) : null}
        </div>
      ) : null}
    </ModelTrigger>
  );
}


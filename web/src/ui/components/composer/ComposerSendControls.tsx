// 发送区按钮：按任务态给「开始任务 / 发送 / 加入队列 / 插话 / 准备中 / 停止」。
//
// 文案（图标 / aria-label / title）来自 composerLabels.busySendOf，按聊天模式区分；
// 新任务大输入区用可见文字的「开始任务 ↑」主按钮（空内容时禁用并给说明）。

import { t } from '../../i18n/I18n.ts';
import { busySendOf } from './ComposerLabels.ts';
import type { ChatMode } from '@attestkern/app-contracts';

/** 发送区按钮的入参。 */
export interface ComposerSendControlsProps {
  /** 是否有回合在跑（决定是「入队/插话 + 停止」还是单纯发送）。 */
  readonly busy: boolean | undefined;
  /** 当前聊天模式（决定 busy 态按钮语义）。 */
  readonly mode: ChatMode | undefined;
  /** 空闲态是否禁用发送（回合不可用时由上层传入）。 */
  readonly disabled: boolean | undefined;
  /** 新任务大号态：可见文字的「开始任务 ↑」主按钮。 */
  readonly variant?: 'new' | 'docked';
  /** 是否有可发送内容（空文本且无附件 ⇒ 禁用，可读说明）。 */
  readonly canSend?: boolean;
  /** 已提交、等待受理（准备中）：主按钮禁点 + 旁边独立「取消发送」。 */
  readonly preparing?: boolean;
  /** 用户已请求停止、取消尚未确认：停止按钮禁用并显示停止中。 */
  readonly stopPending?: boolean;
  /** 取消发送（准备中阶段）。 */
  readonly onCancelSend?: () => void;
  /** 发送 / 入队 / 插话（同一上抛，路由在 ComposerController）。 */
  readonly onSend: () => void;
  /** 停止在跑回合。 */
  readonly onStop: (() => void) | undefined;
}

/**
 * 发送区按钮：busy 态给「入队 / 插话」+ 停止，空闲态给发送。
 * @param props 组件入参
 * @returns 按钮节点
 */
export function ComposerSendControls(props: ComposerSendControlsProps): ReactElement {
  const variant = props.variant ?? 'docked';
  if (props.preparing === true) {
    return (
      <>
        <button className="send round send--preparing" disabled aria-label={t('准备中')} title={t('正在建立任务…')}>
          {variant === 'new' ? t('准备中…') : <span className="send-spinner" aria-hidden="true" />}
        </button>
        {props.onCancelSend === undefined ? null : (
          <button type="button" className="send-cancel" onClick={props.onCancelSend}>
            {t('取消发送')}
          </button>
        )}
      </>
    );
  }
  if (props.busy === true) {
    const busySend = busySendOf(props.mode);
    const stopping = props.stopPending === true;
    return (
      <>
        <button
          className={'send round' + (variant === 'new' ? ' send--labeled' : '')}
          // 与空闲态一致：无内容 / 无项目时禁点，避免「按钮亮着可点却什么也不发」。
          disabled={props.disabled === true || props.canSend === false}
          aria-label={busySend.label}
          title={busySend.title}
          onClick={props.onSend}
        >
          {variant === 'new' ? busySend.label + ' ' + busySend.glyph : busySend.glyph}
        </button>
        <button
          className="stop round"
          aria-label={stopping ? t('正在停止') : t('停止生成')}
          title={stopping ? t('正在停止本轮…') : t('停止生成')}
          disabled={stopping}
          onClick={() => {
            props.onStop?.();
          }}
        >
          ■
        </button>
      </>
    );
  }
  const cannotSend = props.disabled === true || props.canSend === false;
  if (variant === 'new') {
    return (
      <button
        type="button"
        // `send` 类是稳定契约：BrowserHarness / E2E 探针都靠 `button.send` 找主发送按钮，
        // 新任务首屏的「开始任务」就是发送按钮，不能让基建的选择器落空。
        // 视觉不受影响：`.send` 的淡底/描边规则被更高特异性的 `.btn-primary.start-task` 全覆盖。
        className="btn-primary start-task send"
        disabled={cannotSend}
        aria-disabled={cannotSend ? 'true' : 'false'}
        aria-label={t('开始任务')}
        title={cannotSend ? t('写下目标后开始') : t('开始任务（Enter）')}
        onClick={props.onSend}
      >
        {t('开始任务')} ↑
      </button>
    );
  }
  return (
    <button
      className="send round send--labeled"
      disabled={props.disabled}
      aria-label={t('发送任务')}
      title={t('发送（Enter）')}
      onClick={props.onSend}
    >
      {t('发送')} ↑
    </button>
  );
}

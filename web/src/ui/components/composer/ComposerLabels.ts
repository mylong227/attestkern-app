// 输入区文案与常量：占位符 / busy 态发送按钮三件文案 / 附件错误条样式。
//
// 抽成模块级纯函数是为了守住组件函数体的行数基线（check.mjs）：纯文案、无状态，
// 与聊天模式（队列 / 插话）同源，便于单测与复用。

import { t } from '../../i18n/I18n.ts';
import type { ChatMode } from '@attestkern/app-contracts';

/** FilePicker 错误条的固定外边距（原 Composer 内的 PICKER_ERR_BOX）。 */
export const PICKER_ERR_BOX: Record<string, string> = { margin: '6px 14px 0' };

/** busy 态发送按钮的三件文案（图标 / 可访问名 / 悬浮说明）。 */
export interface BusySendLabel {
  /** 按钮字形。 */
  readonly glyph: string;
  /** aria-label（可访问名）。 */
  readonly label: string;
  /** title（悬浮说明）。 */
  readonly title: string;
}

/**
 * 输入框占位符（随聊天模式变化：队列=入队，插话=并入/开新任务）。
 * @param busy 是否有回合在跑
 * @param mode 当前聊天模式（undefined 时按队列文案）
 * @returns 已本地化的占位符
 */
export function placeholderOf(busy: boolean | undefined, mode: ChatMode | undefined): string {
  if (busy !== true) return t('发消息或创建任务，/ 调用技能，@ 文件或对话');
  return mode === 'steer'
    ? t('任务进行中：Enter 插话；无关内容会中断并转新任务')
    : t('任务进行中：Enter 加入队列，结束后依次发送');
}

/** 任务态占位/辅助文案推导入参（设计 §7.2 状态矩阵）。 */
export interface TaskPlaceholderInput {
  /** 新任务大号态。 */
  readonly isNewTask: boolean;
  readonly busy: boolean;
  readonly mode: ChatMode | undefined;
  readonly preparing: boolean;
  readonly stopPending: boolean;
  /** 失败回执（null = 无失败）。 */
  readonly failure: { readonly retryable?: boolean; readonly unknown?: boolean } | null;
  /** 任务结果未知（needs_reconciliation / 超时）。 */
  readonly unknown: boolean;
  /** 有已提交内容（已完成/停止后）。 */
  readonly hasTask: boolean;
}

/**
 * 指令台占位文案：按任务态矩阵选一条（设计 §7.2）。
 * @param input 任务态事实
 * @returns 占位文案
 */
export function taskPlaceholderOf(input: TaskPlaceholderInput): string {
  if (input.preparing) return t('正在建立任务…');
  if (input.stopPending) return t('正在停止本轮…');
  if (input.busy) {
    if (input.mode === 'steer') return t('相关内容会并入当前任务；否则会中断并转新任务');
    return t('继续输入，发送后会排在当前任务之后');
  }
  if (input.failure !== null) {
    if (input.failure.unknown === true || input.unknown) {
      return t('结果可能仍待核对；刷新状态，不要重复发送');
    }
    return input.failure.retryable === true
      ? t('可重试本轮，或编辑后重发')
      : t('查看证据；编辑后重发需确认可能重复副作用');
  }
  if (input.isNewTask) return t('把目标说清楚：要改什么、哪里算完成。');
  if (input.hasTask) return t('继续追问，或开始新任务');
  return placeholderOf(false, input.mode);
}

/**
 * busy 态发送按钮的三件文案（图标 / 可访问名 / 悬浮说明），按聊天模式区分。
 * @param mode 当前聊天模式（undefined 时按队列）
 * @returns 按钮属性
 */
export function busySendOf(mode: ChatMode | undefined): BusySendLabel {
  return mode === 'steer'
    ? { glyph: '↪', label: t('插话'), title: t('插话（Enter 发送，下一步生效）') }
    : {
        glyph: '＋',
        label: t('加入队列'),
        title: t('加入队列（Enter 发送，当前任务结束后依次发出）'),
      };
}

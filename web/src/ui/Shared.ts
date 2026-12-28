// 组件层共享的 UI 状态类型（与后端协议无关，仅描述前端渲染所需的结构）。

import type { ToolStatus } from '@attestkern/app-contracts';

import type { ToastKind } from '../core/ToastService.ts';

import type { FileAttachment } from '../types/Models.ts';
import type { ImageAttachment } from './models/ChatMessageQueue.ts';
import type { AttachmentDraft } from './models/AttachmentIcon.ts';

export interface ToolItem {
  callId: string;
  name: string;
  status: ToolStatus;
}

export interface SessionEntry {
  id: string;
  label: string;
  /** 创建时的工作区（session_meta 标记；历史会话可能没有 → 归「更早会话」组）。 */
  workspace?: string;
  updatedAt?: string;
  turns?: number;
  /** 有效时长（ms，服务端已剔除 >5 分钟的挂机间隔；历史会话可能没有）。 */
  activeMs?: number;
  /** 被剔除的空闲间隔个数（用户离开后再回来）。 */
  idleGaps?: number;
  /** 是否 mock/演示会话（服务端默认已过滤，显式 includeMock 时可能出现在列表里）。 */
  mock?: boolean;
  /** 创建会话时的模型名（服务端新存档才有）。 */
  model?: string;
  /** 服务端真实运行态（runTurn 进行中）；缺省视为空闲。 */
  running?: boolean;
  /** 是否已置顶（服务端侧车 sessions.pinned.json；跨设备共享，2026-11-06 起）。 */
  pinned?: boolean;
  /** 是否已归档（侧车标记）：归档会话在左栏折叠到「已归档」组，可随时恢复。 */
  archived?: boolean;
}

export interface FileView {
  title: string;
  meta: string;
  content: string;
  /** 语言 id（'js'|'ts'|'json'|...），空串表示未知 → 纯文本展示。右侧文件面板据此做语法高亮。 */
  lang?: string;
  /** 服务端判定为二进制文件（内容只是占位提示，不参与文本/草图渲染）。 */
  isBinary?: boolean;
  /** 服务端已在读取层截断（内容不完整，草图不得按完整源文本渲染）。 */
  truncated?: boolean;
}

/** 工具结果视图：事件流里内联展示的成功/失败与输出文本。 */
export interface ToolResultView {
  text: string;
  ok: boolean;
}

/**
 * 右栏「网页」标签的状态（内置浏览器，2026-10-19）。
 *
 * 与文件标签共享右栏容器，但**不共享** FileView：网页有地址、需要重载、可以没有内容；
 * 把两者塞进一个联合类型会让文件标签的合并/回落规则（FileTabs）被迫理解 iframe 语义。
 */
export interface BrowserView {
  /** 网页标签是否存在（关闭标签后为 false，地址保留以便再次打开）。 */
  open: boolean;
  /** 当前右栏显示的是网页还是文件（文件标签点击会把这里置 false）。 */
  active: boolean;
  /** iframe 当前地址（空串 = 还没导航，显示空态引导）。 */
  url: string;
  /** 标签标题（主机名或工作区文件名；只在展示层用）。 */
  title: string;
  /** 重载计数器：变化即重建 iframe（跨源页面无法调用其 history/reload）。 */
  reloadKey: number;
  /** 最近一次导航失败的可读原因（成功为空串）。 */
  error: string;
}

export interface ToastState {
  message: string;
  kind: ToastKind;
  visible: boolean;
  /** 单调自增序号：定时器只隐藏自己那一条（相同文案连弹两次时不会被提前熄灭）。 */
  seq: number;
}

export interface LiveInput {
  id: string;
  name: string;
  partial: string;
}

/**
 * 输入框回填指令（F4「编辑重发」）：把末条用户消息填回底部输入框。
 * nonce 单调递增，保证「文本与上一次相同」时也能触发一次新的回填。
 */
export interface ComposerSeed {
  /** 待回填文本。 */
  text: string;
  /** 回填序号：变化即触发一次回填。 */
  nonce: number;
  /** 已有草稿时追加到末尾（起点示例用）；缺省为整段替换。 */
  append?: boolean;
  /** 一并回填的附件草稿：undefined=不动当前附件，空数组=清空（失败编辑回填用）。 */
  attachments?: readonly AttachmentDraft[];
}

/**
 * 即时任务卡（设计 §4.3 / §6.2）：提交后、服务端 user 事件到达前的本地快照。
 * phase='failed' 表示提交尚未受理就失败（任务卡保留 + 错误块给出重试/编辑）。
 */
export interface PendingPrompt {
  /** 用户原话。 */
  text: string;
  /** 图片附件数（仅用于展示）。 */
  images: number;
  /** 文件附件名。 */
  files: string[];
  /** 提交时刻（ms）。 */
  at: number;
  /** submitting=等待受理；failed=未受理即失败。 */
  phase: 'submitting' | 'failed';
}

/** 任务级结果形态（设计 §6.2 outcome）。 */
export type TaskOutcome =
  | 'completed'
  | 'stopped'
  | 'canceled'
  | 'interrupted'
  | 'failed'
  | 'unknown';

/**
 * 任务内持久失败回执（设计 §6.2 failure）：覆盖会话直到重载或下一次提交。
 * scope='submit' 表示尚无 operationId（复用原 start 幂等键重试）；
 * scope='turn' 表示操作已受理（安全重试只能走 operations.retry(id)）。
 */
export interface TaskFailure {
  scope: 'submit' | 'turn';
  /** 结果未知（网络/超时/needs_reconciliation）：只给刷新状态与查看证据，不提供重试。 */
  unknown?: boolean;
  /** 可读原因。 */
  message: string;
  /** 技术详情（可展开）。 */
  detail?: string;
  /** 是否允许安全重试。 */
  retryable: boolean;
  /** 已受理操作的 id（scope='turn' 时用于 retry / get）。 */
  operationId?: string;
  /** 原始提交内容（回填 / 重试用）。 */
  prompt?: string;
  /** 原始图片附件（提交级失败的重试要原样重发，不丢附件）。 */
  images?: ImageAttachment[];
  /** 原始文件附件（同上；File 对象仅内存引用，AppState 不落盘）。 */
  files?: FileAttachment[];
  /** 失败时刻（ms）。 */
  at: number;
}

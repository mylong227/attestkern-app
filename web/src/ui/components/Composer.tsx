// 底部输入区（本实现风格）：多模态粘贴/拖拽/选择（图片·视频·文件）+ 模型切换 + 推理强度切换
// + AI 权限等级切换 + @mention 文件引用 + 语音输入。
// 附件随消息经 turns.run 的 images / files 字段送入后端，开关经 config.update 持久化。
//
// ## 结构（S2 长函数清偿后）
//
// 本文件只留「组合 + 工具条」两件事：
// - `Composer`：薄组合（函数体 ~50 行，上限 80）——建 textarea ref、接三个 hook、渲染输入卡片与两个弹窗；
// - `ComposerToolbar`：控制行（AddMenu / 权限 / 模型·强度 / 语音 / 发送）。
//
// 其余下沉到 `./composer/`：
// - 纯逻辑：`composerCompletions`（两类补全的态与文本改写）、`composerFiles`（剪贴板/拖拽/拆分）、
//   `composerLabels`（占位符与 busy 发送文案）、`composerKeyboard`（方向键/Enter 接管）；
// - hooks：`useComposerCompletions`（@ 与 / 的状态与拉取）、`useComposerAttachments`（附件与发送）、
//   `useComposerVoice`（语音识别）；
// - 展示：`ComposerInput`（正文 + 补全弹层）、`ComposerAttachments`（附件条）、
//   `ComposerSendControls`（发送 / 停止）。
//
// 函数组件范式保持不变：交互字段各一个 useState（在 hooks 内），文本域与识别器各一个 useRef，
// 卸载时停录音的清理由空依赖 effect 承接。

import * as React from 'react';
import { ModelPicker } from './ModelPicker.tsx';
import { FilePicker } from './FilePicker.tsx';
import { AddMenu } from './AddMenu.tsx';
import { PermissionPicker } from './PermissionPicker.tsx';
import type { ChatQueueView } from '../models/ChatMessageQueue.ts';
import { icon } from '../kit/Icon.tsx';
import { SpeechRecognitionFactory } from '../models/SpeechTranscript.ts';
import type { FileAttachment } from '../../types/Models.ts';
import type { ComposerSeed } from '../Shared.ts';
import type { ApiClient } from '../../core/ApiClient.ts';
import { t } from '../i18n/I18n.ts';
import { ComposerDraftStore } from '../models/ComposerDraftStore.ts';
import { composerHistory } from '../models/ComposerHistory.ts';
import { PICKER_ERR_BOX, placeholderOf } from './composer/ComposerLabels.ts';
import { ComposerAttachments } from './composer/ComposerAttachments.tsx';
import { ComposerInput } from './composer/ComposerInput.tsx';
import { ComposerSendControls } from './composer/ComposerSendControls.tsx';
import { useComposerCompletions, useComposerSeed } from './composer/UseComposerCompletions.ts';
import {
  useComposerAttachments,
  type ComposerAttachmentsApi,
} from './composer/UseComposerAttachments.ts';
import { useComposerVoice, type ComposerVoiceApi } from './composer/UseComposerVoice.ts';
import type { ApplyOutcome, ToastKind } from '@attestkern/app-contracts';

/** Composer 组件的入参。 */
export interface ComposerProps {
  model: string;
  /** 当前厂商可用模型清单（服务端 model.catalog 下发；缺省时只保留当前值，无离线兜底）。 */
  modelOptions?: string[];
  /** 当前厂商展示名（下拉标题显示「模型 · DeepSeek」）。 */
  providerLabel?: string;
  reasoning: string;
  /** 当前厂商合法的 reasoning_effort 档位（三态语义见 ComposerOptions.reasoning / ladder）。 */
  reasoningOptions?: string[];
  /** 每模型推理档位表（adaptive-reasoning）：ModelPicker 按当前模型取档位源。 */
  effortsByModel?: Record<string, string[]>;
  permission: string;
  /** 当前会话 id（目标 / 计划 / 绘图模式按会话持久化；上下文容量报告维度）。 */
  threadId?: string | null;
  /**
   * 队列模式的排队消息坞（2026-10-31）：内含当前聊天模式、排队项与删除/置顶/清空回调。
   * 缺省（undefined）时不渲染坞——测试与无队列场景无需构造它。
   */
  queue?: ChatQueueView;
  /**
   * 输入框回填指令（F4「编辑重发」）：nonce 变化即把 text 写回输入框并聚焦。
   * 组件保持非受控，回填由 effect 直接写 DOM 值（见 ComposerDraft）。
   */
  seed?: ComposerSeed | null;
  /** 应用会话模式（转发给 AddMenu；控制器决定立即落盘还是暂存）。 */
  onApplyMode?: (patch: {
    goal?: string;
    planMode?: boolean;
    sketchMode?: boolean;
  }) => Promise<ApplyOutcome>;
  /** 轻提示（AddMenu / 容量面板加载失败等）。 */
  onToast?: (msg: string, kind?: ToastKind) => void;
  /** 跳到右侧某面板（AddMenu 点插件时打开「插件」页）。 */
  onOpenTab?: (key: string) => void;
  /** 打开文件（AddMenu 搜索命中为文件时）。 */
  onOpenFile?: (path: string) => void;
  /** 加载历史会话（AddMenu 搜索命中为聊天时）。 */
  onLoadThread?: (id: string) => void;
  onModelChange: (v: string) => void;
  onReasoningChange: (v: string) => void;
  onPermissionChange: (v: string) => void;
  onSend: (
    prompt: string,
    images: { url?: string; data?: string; mediaType?: string }[],
    files: FileAttachment[],
  ) => void;
  /** 停止在跑回合（busy 时由停止按钮触发，业界常见的 stop）。 */
  onStop?: () => void;
  /** ApiClient（附件 FilePicker 走 attach.read 读 base64 用）。 */
  api: ApiClient;
  disabled?: boolean;
  /** 回合进行中（agent 正在干活）——显示工作状态条。 */
  busy?: boolean;
  /** 当前正在调用的工具名（无则显示"思考中"）。 */
  activeTool?: string | null;
  /** 新任务大号态（首屏大输入区） / 停靠态（底部固定输入）。 */
  variant?: 'new' | 'docked';
  /** 任务态占位文案（由 StreamView 按 §7.2 状态矩阵给出；缺省走旧的 busy/mode 口径）。 */
  placeholder?: string;
  /** 已提交、等待受理（准备中）：主按钮禁点 + 取消发送。 */
  preparing?: boolean;
  /** 用户已请求停止、取消尚未确认。 */
  stopPending?: boolean;
  /** 取消发送（准备中阶段）。 */
  onCancelSend?: () => void;
}

/** 输入区工具条（控制行）的入参。 */
interface ComposerToolbarProps {
  /** 组件属性（模型 / 权限 / 回调等整体透传）。 */
  readonly props: ComposerProps;
  /** 附件接口（「+」菜单要打开 FilePicker）。 */
  readonly attachments: ComposerAttachmentsApi;
  /** 语音接口（麦克风按钮的开关与态）。 */
  readonly voice: ComposerVoiceApi;
  /** 是否有可发送内容（空文本且无附件 ⇒ 主按钮禁用）。 */
  readonly hasContent: boolean;
}

/**
 * 控制行：左侧「+」与会话模式、权限档位；右侧模型·强度、语音、发送 / 停止。
 * @param p 组件入参
 * @returns 控制行节点
 */
function ComposerToolbar(p: ComposerToolbarProps): ReactElement {
  const c = p.props;
  return (
    <div className="composer-bar">
      <div className="composer-bar-left">
        <AddMenu
          threadId={c.threadId ?? ''}
          api={c.api}
          onAttach={p.attachments.openPicker}
          onToast={(m, k) => c.onToast?.(m, k)}
          onApplyMode={c.onApplyMode}
          onOpenTab={(key) => c.onOpenTab?.(key)}
          onOpenFile={(path) => c.onOpenFile?.(path)}
          onLoadThread={(id) => c.onLoadThread?.(id)}
        />
        <PermissionPicker permission={c.permission} onPick={c.onPermissionChange} api={c.api} />
      </div>
      <div className="composer-bar-right">
        {/* 容量入口已于 2026-10-28 移入控制台「上下文」面板（用户：不要挤输入区）。
            这里只留"要动手"的控件：权限 / 模型 / 语音 / 发送。 */}
        {/* 模型与推理强度合并为一个入口（2026-10-17）：强度不再是输入行里并排的第二个下拉，
            而是弹窗内的进度条——两者本就是同一个决定的两半，且强度是有序量。
            原先这里有两个 Dropdown（"推理强度" + "模型"），是输入行最宽的两块 chrome。 */}
        <ModelPicker
          model={c.model}
          {...(c.modelOptions !== undefined ? { modelOptions: c.modelOptions } : {})}
          reasoning={c.reasoning}
          {...(c.reasoningOptions !== undefined ? { reasoningOptions: c.reasoningOptions } : {})}
          {...(c.effortsByModel !== undefined ? { effortsByModel: c.effortsByModel } : {})}
          {...(c.providerLabel ? { providerLabel: c.providerLabel } : {})}
          onModelChange={c.onModelChange}
          onReasoningChange={c.onReasoningChange}
        />
        {SpeechRecognitionFactory.supported() ? (
          <button
            className={'iconbtn mic' + (p.voice.listening ? ' listening' : '')}
            title={p.voice.listening ? t('停止语音输入') : t('语音输入（中文）')}
            aria-label={p.voice.listening ? t('停止语音输入') : t('开始语音输入')}
            onClick={p.voice.toggle}
          >
            {icon(p.voice.listening ? 'x' : 'mic', { size: 15 })}
          </button>
        ) : null}
        <ComposerSendControls
          busy={c.busy}
          mode={c.queue?.mode}
          disabled={c.disabled}
          {...(c.variant === undefined ? {} : { variant: c.variant })}
          {...(p.hasContent === undefined ? {} : { canSend: p.hasContent })}
          preparing={c.preparing === true}
          stopPending={c.stopPending === true}
          {...(c.onCancelSend === undefined ? {} : { onCancelSend: c.onCancelSend })}
          onSend={p.attachments.send}
          onStop={c.onStop}
        />
      </div>
    </div>
  );
}

/**
 * 输入区组件。
 * @param props 组件属性。
 * @returns 输入区节点。
 */
export function Composer(props: ComposerProps): ReactElement {
  const taRef = React.useRef<HTMLTextAreaElement | null>(null);
  const completions = useComposerCompletions({ api: props.api, taRef });
  /** 是否有可发送内容（空文本时禁用主按钮并给可读说明；附件另计）。 */
  const [hasText, setHasText] = React.useState(false);
  /** 草稿是否真的已落盘（300ms 防抖写入完成后才置真）：「已保存在本机」标注必须跟事实走，不超前。 */
  const [draftSaved, setDraftSaved] = React.useState(false);
  // 会话草稿（2026-11-17 粘性批次）：换会话时旧稿落盘、新稿回填；输入防抖落盘；发送清场。
  const threadKeyRef = React.useRef<string | null>(props.threadId ?? null);
  const draftTimerRef = React.useRef(0);
  /** 是否已完成首次挂载回填（打开控制台会卸载整棵 StreamView，重挂必须读回草稿）。 */
  const draftLoadedRef = React.useRef(false);
  React.useEffect(() => {
    const key = props.threadId ?? null;
    const firstMount = !draftLoadedRef.current;
    // 首次挂载即使 key 相同也要读一次：Composer 被卸载（设置/控制台面板）后重挂，
    // ref 是全新的，早退会让已落盘草稿永远回不来。
    if (!firstMount && threadKeyRef.current === key) return;
    draftLoadedRef.current = true;
    window.clearTimeout(draftTimerRef.current);
    const prev = threadKeyRef.current;
    threadKeyRef.current = key;
    const ta = taRef.current;
    if (ta === null) return;
    if (!firstMount) ComposerDraftStore.write(prev, ta.value);
    const draft = ComposerDraftStore.read(key);
    ta.value = draft;
    setHasText(draft.trim() !== '');
    // 读回的草稿本来就来自盘上——「已保存」标注可以直接为真。
    setDraftSaved(draft.trim() !== '');
    // 回填不抢焦点：用户刚点的是侧栏会话，焦点留在原地（键盘导航不被打断）。
    if (typeof ta.setSelectionRange === 'function') ta.setSelectionRange(draft.length, draft.length);
  }, [props.threadId]);
  // 卸载兜底：组件万一带稿卸载（布局重构 / 面板切换），草稿不丢。
  React.useEffect(
    () => () => {
      window.clearTimeout(draftTimerRef.current);
      const ta = taRef.current;
      if (ta !== null) ComposerDraftStore.write(threadKeyRef.current, ta.value);
    },
    [],
  );
  const onTextInput = React.useCallback((value: string): void => {
    composerHistory.break();
    setHasText(value.trim() !== '');
    // 键入即标注「未落盘」：300ms 防抖窗口内杀进程草稿会丢，标注不能抢跑。
    setDraftSaved(false);
    window.clearTimeout(draftTimerRef.current);
    const key = threadKeyRef.current;
    draftTimerRef.current = window.setTimeout(() => {
      ComposerDraftStore.write(key, value);
      setDraftSaved(true);
    }, 300);
  }, []);
  const onSent = React.useCallback((prompt: string): void => {
    composerHistory.push(prompt);
    setHasText(false);
    setDraftSaved(false);
    // 先取消在途的 300ms 防抖：否则发送后定时器会把刚发出的文本写回草稿，切走再回来“复活”。
    window.clearTimeout(draftTimerRef.current);
    ComposerDraftStore.clear(threadKeyRef.current);
  }, []);
  const attachments = useComposerAttachments({
    api: props.api,
    taRef,
    seed: props.seed,
    onSend: props.onSend,
    clearSuggest: completions.clearSuggest,
    onSent,
  });
  const voice = useComposerVoice(taRef);
  useComposerSeed(props.seed, taRef, completions.clearSuggest);
  React.useEffect(() => {
    if (props.seed === null || props.seed === undefined) return;
    // seed 回填（编辑重发 / 起点示例）直接写 DOM，不经过 onTextInput——若不在这里落盘，
    // 300ms 防抖永远不会触发：草稿要等切会话/卸载才写入，「已保存在本机」标注也永不出现。
    // 同时清掉在途防抖：否则旧的 value 定时器会覆盖刚回填的内容。
    const ta = taRef.current;
    if (ta === null) return;
    const value = ta.value;
    window.clearTimeout(draftTimerRef.current);
    ComposerDraftStore.write(threadKeyRef.current, value);
    setHasText(value.trim() !== '');
    // 已写入 store，标注可以如实为真；空文本（理论上不出现）则两者都关。
    setDraftSaved(value.trim() !== '');
  }, [props.seed]);

  const variant = props.variant ?? 'docked';
  const hasContent = hasText || attachments.attachments.length > 0;
  return (
    <div
      className={'composer composer--' + variant}
      role="region"
      aria-label={t('任务输入区')}
      onDragOver={(e: React.DragEvent) => e.preventDefault()}
      onDrop={attachments.onDrop}
    >
      {/* 输入卡片：正文在上、控制行在下（截图式 Composer 的版式）。 */}
      <div className="composer-box">
        <ComposerInput
          taRef={taRef}
          placeholder={props.placeholder ?? placeholderOf(props.busy, props.queue?.mode)}
          completions={completions}
          onPaste={attachments.onPaste}
          onSubmit={attachments.send}
          history={composerHistory}
          onTextInput={onTextInput}
        />
        <ComposerAttachments
          attachments={attachments.attachments}
          onRemove={attachments.removeAt}
        />
        <ComposerToolbar props={props} attachments={attachments} voice={voice} hasContent={hasContent} />
      </div>
      {variant === 'new' ? (
        <div className="composer-hintline">
          <span><kbd>Enter</kbd> {t('开始')}</span>
          <span><kbd>Shift + Enter</kbd> {t('换行')}</span>
          <span><kbd>@</kbd> {t('引用文件')}</span>
          <span><kbd>/</kbd> {t('调用技能')}</span>
          {/* 「已保存在本机」只在防抖写入完成后显示——文案不许超前于事实。 */}
          {hasText && draftSaved ? <span className="composer-draft-saved">{t('草稿已保存在本机')}</span> : null}
        </div>
      ) : null}

      {attachments.pickerErr ? (
        <div className="fp-err" style={PICKER_ERR_BOX}>
          {attachments.pickerErr}
        </div>
      ) : null}
      {attachments.filePickerOpen ? (
        <FilePicker
          api={props.api}
          onCancel={attachments.closePicker}
          onPick={attachments.pickFiles}
        />
      ) : null}
    </div>
  );
}

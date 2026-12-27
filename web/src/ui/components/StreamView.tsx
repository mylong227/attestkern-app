// 中栏：实时事件流 + 工具调用内联结果 + 流式参数占位 + 底部输入框。
//
// 事件按类型渲染，工具调用卡片聚合 args 与 result；点击任意事件卡触发钻取。
// 回合内「过程类」事件（reasoning/tool_call/tool_result）默认折叠成 <details>，
// summary 显示步数与工具分布；busy 时展开便于观察，结束后收起聚焦结果。
//
// 组件分层（2026-11-02 S2 长函数清偿；原 `StreamView` 体 437 行）：
//   · 本文件：props 契约 + 事件分派（renderEventNode / renderBlockNode）+ 滚动锚定接线；
//   · `stream/StreamFeed`：`.stream` 滚动容器、虚拟窗口内的块铺排、空态；
//   · `stream/StreamBottom`：输入区挂件（常驻状态栏已移除，连接态主住址在左栏底）；
//   · `stream/StreamLiveRow`：流式参数占位行；
//   · `stream/useSessionClock` / `stream/useStreamModel`：时钟与渲染模型（缓存单例）。
//
// **为什么滚动锚定（useStreamScroll / useBlockMeasurements）仍留在本文件**：
// `web/test/streamThreadSwitch.test.ts` 与 `web/test/streamWindowAnchor.test.ts` 是**源码级
// 接线守卫**，它们直接读本文件文本，钉住「切会话复位 stickyRef/scrollTop/holeBoost」「空洞修复
// 只加渲不写回 scrollTop」这两条契约。这两段逻辑一搬走，守卫就失去观测点（会假红），
// 故在本文件内拆成两个模块级 hook，而不是下沉到独立文件。
//
// 函数组件范式：无实例字段（lastUserId/lastAssistantId 来自缓存模型，渲染期局部量）；
// 滚动锚定由依赖 [events, liveInputs, streamText] 的 effect 承接（兼作挂载即滚动）；
// 事件 / 流式行的渲染分派为模块级纯函数（避免组件体膨胀）。
//
// 长会话虚拟化（StreamWindow）：只渲染可视窗口 + 上下 overscan 的块，未渲染区域用占位高度顶上，
// 于是 DOM 节点数与总条数**不成正比**（数百条会话依旧只挂几十个块节点）。
// 贴底策略：只在「此前处于底部」时才把新事件拉到屏内；用户上滚后一律保持 scrollTop 不变。
// 可断言信号：根节点 data-virtual / data-rendered-count / data-total-count / data-event-count。

import { CONNECTION_STATE } from '@attestkern/app-contracts';
import type { ApplyOutcome, ConnectionState, ToastKind } from '@attestkern/app-contracts';
import * as React from 'react';
import { icon } from '../kit/Icon.tsx';
import { t } from '../i18n/I18n.ts';
import { ChatHeader } from './ChatHeader.tsx';
import type { ChatViewKind } from './ChatHeader.tsx';
import { TraceView } from './TraceView.tsx';
import type { DisplayBlock } from '../TextUtils.ts';
import { DEFAULT_ITEM_HEIGHT, StreamWindow } from '../models/StreamWindow.ts';
import type { StreamWindowMetrics } from '../models/StreamWindow.ts';
import { BlockHeightIndex } from '../models/BlockHeightIndex.ts';
import type { TraceRow } from '../models/TraceFilter.ts';
import { EventFields } from '../models/EventFields.ts';
import type { StreamModel } from '../models/StreamModelCache.ts';
import { ToolCallCard } from './stream/ToolCallCard.tsx';
import { ReasoningStep, ThinkingTrail } from './stream/ThinkingTrail.tsx';
import { AssistantCard } from './stream/AssistantCard.tsx';
import { UserCard } from './stream/UserCard.tsx';
import { TurnSummaryCard } from './stream/TurnSummaryCard.tsx';
import { StreamFeed } from './stream/StreamFeed.tsx';
import { StreamBottom } from './stream/StreamBottom.tsx';
import { NewTaskIntro, NewTaskStarters } from './stream/NewTaskLaunch.tsx';
import { LoadErrorBanner } from './stream/TaskCards.tsx';
import { FolderPicker } from './FolderPicker.tsx';
import { useWorkspaceChangeBrief } from './workbench/UseWorkspaceChangeBrief.ts';
import { TaskState, TASK_PHASE } from '../models/TaskState.ts';
import { taskPlaceholderOf } from './composer/ComposerLabels.ts';
import { useSessionClock } from './stream/UseSessionClock.ts';
import { useStreamModel } from './stream/UseStreamModel.ts';
import type { ThreadEvent, FileAttachment, QuestionRequest, QuestionAnswerSubmission, GraphRunState } from '../../types/Models.ts';
import type { ComposerSeed, LiveInput, PendingPrompt, TaskFailure, TaskOutcome } from '../Shared.ts';
import type { ChatQueueView } from '../models/ChatMessageQueue.ts';
import type { ApiClient } from '../../core/ApiClient.ts';
import type { ToolResultView } from '../Shared.ts';
import {
  renderAuditGroup,
  renderPlanNode,
  renderQuestionNode,
  renderStandaloneToolResult,
  renderSystemNode,
  renderTodoNode,
  renderUnknownNode,
  type EventCtx,
} from './stream/EventNodeRenderers.tsx';

/** 兼容旧引用路径：本类型已下沉到 shared，此处保留再导出。 */
export type { ToolResultView };

/** StreamView 组件的入参。 */
export interface StreamViewProps {
  events: ThreadEvent[];
  /** 是否还有更早历史可补拉（分页）。 */
  historyHasMore?: boolean;
  /** 正在补拉更早历史。 */
  historyLoading?: boolean;
  /** 补拉更早历史（顶部按钮）。 */
  onLoadEarlier?: () => void;
  toolResults: Record<string, ToolResultView>;
  liveInputs: LiveInput[];
  /** 本回合已累积的流式正文（`thread.text_delta` 增量拼接）。非空即在末尾渲染生成中的助手卡片。 */
  streamText?: string;
  /** 已被 assistant 事件收口的流式文本（用于免掉最终卡片的重复揭示动画）。 */
  finalizedStreamText?: string;
  /** 输入框回填指令（F4「编辑重发」）：透传给 Composer，把末条用户消息填回输入框。 */
  composerSeed?: ComposerSeed | null;
  /** 队列模式的排队消息坞（2026-10-31）：空队列时 Composer 不渲染任何东西。 */
  queue?: ChatQueueView;
  /** 打开设置（移动端顶栏入口；桌面走左栏页脚）。 */
  onOpenSettings?: () => void;
  onEventClick: (ev: ThreadEvent) => void;
  /** 点击助手回复中的文件路径链接时，在右侧文件面板打开（而不是跳外链）。 */
  onOpenFile?: (path: string) => Promise<boolean> | boolean | void;
  /** 只查文件是否存在（回合结果卡过滤已删除的临时产物）。 */
  onCheckFile?: (path: string) => Promise<boolean> | boolean;
  /**
   * 在右栏网页标签打开一个地址（助手消息里的本地 dev server URL / 预览链接）。
   * 只对回环地址显示入口（见 ExternalLinkCards）。
   */
  onOpenUrl?: (url: string) => void;
  onSend: (
    prompt: string,
    images: { url?: string; data?: string; mediaType?: string }[],
    files: FileAttachment[],
  ) => void;
  /** 停止在跑回合（busy 时由 Composer 停止按钮触发）。 */
  onStop?: () => void;
  /** 重新生成（最后一条助手消息挂载）。 */
  onRegenerate?: () => void;
  /** 编辑重发（最后一条用户消息挂载）：把该消息填回底部输入框。 */
  onEditUser?: () => void;
  /** 引用追问：把任意一条 user / assistant 消息以引用块填回输入框。 */
  onQuote?: (ev: ThreadEvent) => void;
  /** 导出工具轨迹（TraceView 筛选后的行上抛；格式化与下载在控制器）。 */
  onExportTrace?: (
    rows: readonly TraceRow[],
    meta: { readonly filtered: boolean; readonly filterLabel: string },
  ) => void;
  /** 历史用户消息「从此处重开」：服务端事件流回退到该消息（最后一条走编辑重发）。 */
  onRewindUser?: (ev: ThreadEvent) => void;
  /** 当前模型（驱动 Composer 的切换器）。 */
  model: string;
  /** 当前厂商可用模型清单（缺省时 Composer 只保留当前值，无离线兜底）。 */
  modelOptions?: string[];
  /** 当前厂商展示名（模型下拉标题用）。 */
  providerLabel?: string;
  reasoning: string;
  /**
   * 当前模型可选的推理强度档位（G11/W1 补：官方类型把"App 传了、这里没声明"这件事故暴露出来了）。
   *
   * **修的是真缺陷**：`App` 一直在给 `StreamView` 传 `reasoningOptions`，而这里既没声明、渲染 `Composer`
   * 时也没转发 ⇒ 会话实际的推理档位清单被**静默丢弃**，Composer 的推理选择器只能退回内置兜底列表。
   * 旧的手写类型垫片给未知属性留了索引签名逃生舱，于是这件事在类型层完全看不见。
   */
  reasoningOptions?: string[];
  /** 每模型推理档位表（adaptive-reasoning）：转发给 Composer → ModelPicker 按当前模型渲染。 */
  effortsByModel?: Record<string, string[]>;
  permission: string;
  /** 当前会话 id（AddMenu / 上下文容量面板维度）。 */
  threadId?: string | null;
  /** 应用会话模式（转发给 Composer → AddMenu；控制器决定立即落盘还是暂存）。 */
  onApplyMode?: (patch: {
    goal?: string;
    planMode?: boolean;
    sketchMode?: boolean;
  }) => Promise<ApplyOutcome>;
  /** 轻提示（AddMenu / 容量面板加载失败等）。 */
  onToast?: (msg: string, kind?: ToastKind) => void;
  /** 跳到右侧某面板（AddMenu 点插件时打开「插件」页）。 */
  onOpenTab?: (key: string) => void;
  /** 加载历史会话（AddMenu 搜索命中为聊天时）。 */
  onLoadThread?: (id: string) => void;
  /**
   * 把一段文本填进底部输入框（空态「快速开始」示例用；实现见 `ComposerController.seedDraft`）。
   *
   * 刻意**不是** `onSend`：示例是给人改的模板，且直接发送会立刻消耗真实额度——
   * 第一次点按钮就花钱，对客户是惊吓不是引导。缺省时示例区不渲染（组件仍可用）。
   */
  onUseStarter?: (text: string) => void;
  /** 回合进行中——为真时显示思考/工具过程，结束后隐藏只留结果。 */
  busy?: boolean;
  /** 当前正在调用的工具名（无则显示"思考中"），透传给 Composer 状态条。 */
  activeTool?: string | null;
  /**
   * 待作答的提问（服务端 `question.request` 上行）：渲染在输入框正上方的可作答提问卡。
   *
   * 为什么挂在输入框上方而不是塞进对话流：提问是「要用户现在做一件事」，必须与输入框
   * 同屏（对话流可能被滚走、也可能根本没有对应的 question 事件）。
   */
  question?: QuestionRequest | null;
  /** 提交提问作答（透传给 QuestionCard → AppController.answerQuestion）。 */
  onAnswerQuestion?: (answers: QuestionAnswerSubmission[]) => Promise<void>;
  /** 提问等待到期（透传给 QuestionCard；服务端会按「未作答」继续）。 */
  onQuestionExpired?: (requestId: string) => void;
  /** ApiClient（给 Composer 附件 FilePicker 走 attach.read 用）。 */
  api: ApiClient;
  onModelChange: (v: string) => void;
  onReasoningChange: (v: string) => void;
  onPermissionChange: (v: string) => void;
  disabled?: boolean;
  /** 当前会话标题（中栏头；空串显示「新会话」）。 */
  sessionTitle?: string;
  /** 当前项目绝对路径（中栏「项目 / 线程」面包屑；空串不渲染项目段）。 */
  workspacePath?: string;
  /**
   * 新任务页头的项目 chip 切换（设计 §4.2）：提供后页头项目 chip 可点、无项目时显示
   * 「未选择项目」入口；内部走 add+switch 工作区与 onWorkspaceSwitched 收口。
   * 仅新任务态使用；返回 false（切换失败）时选择器保持打开以便重试。
   */
  onPickProject?: (path: string) => Promise<boolean>;
  /** 当前会话服务端有效时长（ms；undefined 表示历史会话没有该字段）。 */
  sessionActiveMs?: number;
  /** SSE 三态（透传给状态栏的连接口径；缺省不显示状态栏右段）。 */
  streamState?: ConnectionState;
  /** 模型适配器摘要（状态栏左段，如 `openai · gpt-4o`）。 */
  adapter?: string;
  /**
   * 编排运行态（可选）：有「已结束但未成功」的运行时，状态栏会出现一键续跑芯片。
   *
   * 放在状态栏而不是只放「编排」面板里，是为了降低学习成本（2026-10-08 用户反馈）：
   * 用户不必先学会「全部面板 → 编排」这套导航，低头就能看见「有东西没跑完 + 一键续跑」。
   */
  graphRuns?: Record<string, GraphRunState>;
  /** 续跑回调（与「编排」面板卡片共用同一实现 `GraphController.resumeRun`）。 */
  onGraphResume?: (runId: string, name: string) => void;
  /** 打开左栏抽屉（仅窄屏渲染的汉堡按钮）。 */
  onToggleLeft?: () => void;
  /** 切换右栏（桌面=收起/展开面板；移动=抽屉）。 */
  onToggleRight?: () => void;
  /** 右栏当前是否收起（中栏头切换按钮的高亮态）。 */
  rightCollapsed?: boolean;
  /** 是否处于专注模式（中栏头按钮的按压态）。 */
  focusMode?: boolean;
  /** 进入 / 退出专注模式（中栏头按钮与快捷键共用）。 */
  onToggleFocus?: () => void;
  /** 即时任务卡（设计 §4.3）：提交后、服务端 user 事件到达前。 */
  pendingPrompt?: PendingPrompt | null;
  /** 任务结果形态（设计 §6.2）。 */
  outcome?: TaskOutcome | null;
  /** 用户已点停止、取消尚未确认。 */
  stopPending?: boolean;
  /** 任务内持久失败回执。 */
  failure?: TaskFailure | null;
  /** 历史读取失败原因。 */
  loadError?: string | null;
  /** 是否正在等待审批（挂起审批槽；与 waiting_input 取并集）。 */
  approvalPending?: boolean;
  /** 重命名当前任务（任务头 h1 可重命名）。 */
  onRenameSession?: (title: string) => void;
  /** 重试本轮/重试发送（提交级失败复用原幂等键；已受理走 operations.retry）。 */
  onRetryTask?: () => void;
  /** 刷新结果未知状态（只读最新快照，不承诺终态）。 */
  onRefreshTaskState?: () => void;
  /** 失败后「编辑后重发」：把原提交回填指令台。 */
  onEditFailure?: () => void;
  /** 取消发送（准备中阶段尚未受理）。 */
  onCancelSend?: () => void;
  /** 重新加载当前会话（历史读取失败的重试）。 */
  onReloadThread?: () => void;
  /** 打开工作区变更面板（收束事实行「工作区有 N 个未提交文件」→ 右旁注）。 */
  onOpenChanges?: () => void;
  /** 项目身份代数（收束事实行的变更计数随项目切换重取）。 */
  workspaceEpoch?: number;
  /** 切换中栏阅读层（对话 / 证据）。 */
  onViewChange?: (view: ChatViewKind) => void;
  /** 指令台版式（StreamView 计算后透传给 Composer；调用方不必传）。 */
  composerVariant?: 'new' | 'docked';
  /** 指令台占位文案（StreamView 按状态矩阵计算；调用方不必传）。 */
  composerPlaceholder?: string;
  /** 已提交等待受理（准备中）。 */
  preparing?: boolean;
}

/**
 * 判断一条 assistant 事件的内容是否正是本轮已被流式渲染过的文本。
 *
 * 命中时跳过最终卡片的渐进揭示动画，避免「逐字已显示完 → 归入正式卡片时又从零重播」的视觉回跳。
 * @param p 事件载荷（含 content）
 * @param finalized 已收口的流式文本
 * @returns 已流过则 true
 */
function wasStreamed(p: Record<string, unknown>, finalized: string): boolean {
  if (finalized === '') return false;
  return ((p.content as string) || '') === finalized;
}

/**
 * 单事件渲染分派。返回 null 表示该类型不在对话流中展示（如 session_meta / model）。
 * @param ev 事件
 * @param ctx 渲染上下文
 * @returns 事件节点；不展示时为 null
 */
function renderEventNode(ev: ThreadEvent, ctx: EventCtx): React.ReactElement | null {
  const p = ev.payload || {};
  const node = (inner: React.ReactElement): React.ReactElement => (
    <div className={'ev clickable ' + ev.type} key={ev.id} onClick={() => ctx.onEventClick(ev)}>
      {inner}
      {/* 卡片点击是鼠标捷径；键盘用户需要一个真实按钮才能打开详情（2026-11-15 可达性）。 */}
      <button
        type="button"
        className="ev-open"
        aria-label={t('查看事件详情')}
        title={t('查看事件详情')}
        onClick={(e: React.MouseEvent) => {
          e.stopPropagation();
          ctx.onEventClick(ev);
        }}
      >
        {icon('ellipsis', { size: 14 })}
      </button>
    </div>
  );

  switch (ev.type) {
    case 'user':
      return node(
        <UserCard
          ev={ev}
          busy={ctx.busy}
          canEdit={ev.id === ctx.lastUserId}
          turnDurationMs={ctx.turnDurations.get(ev.id)}
          onEdit={() => ctx.onEditUser?.()}
          onQuote={ctx.onQuote === undefined ? undefined : () => ctx.onQuote?.(ev)}
          onRewind={
            ev.id === ctx.lastUserId || ctx.onRewindUser === undefined
              ? undefined
              : () => ctx.onRewindUser?.(ev)
          }
        />,
      );
    case 'assistant':
      return node(
        <AssistantCard
          ev={ev}
          busy={ctx.busy}
          onOpenFile={ctx.onOpenFile}
          onOpenUrl={ctx.onOpenUrl}
          animate={!wasStreamed(p, ctx.finalizedStreamText)}
          onRegenerate={ev.id === ctx.lastAssistantId && ctx.busy !== true ? ctx.onRegenerate : undefined}
          onQuote={ctx.onQuote === undefined ? undefined : () => ctx.onQuote?.(ev)}
        />,
      );
    case 'reasoning':
      // 正常路径由 ThinkingTrail 直接渲染（同一条轨迹里带状态与展开）；
      // 这里是裸 reasoning 块的兜底（历史/异常切片），保证内容不以 JSON 露出来。
      return <ReasoningStep key={ev.id} ev={ev} />;
    case 'tool_call': {
      const callId = EventFields.callId(ev);
      return (
        <ToolCallCard
          key={ev.id}
          ev={ev}
          res={ctx.toolResults[callId]}
          onEventClick={ctx.onEventClick}
          onOpenFile={ctx.onOpenFile}
        />
      );
    }
    case 'tool_result':
      // 已被调用卡内联的结果不再单独渲染；孤儿结果（调用被历史截断）折叠成一行。
      if (ctx.toolCallIds.has(EventFields.rawCallId(ev))) return null;
      return renderStandaloneToolResult(ev, p);
    case 'system':
      return renderSystemNode(p, ctx, node);
    case 'todo':
      return renderTodoNode(p, node);
    case 'plan':
      return renderPlanNode(p, node);
    case 'question':
      return renderQuestionNode(p, ctx, node);
    case 'turn_diff':
      // 回合结果由 renderBlockNode 的 turn_summary 块整体渲染；这里不会走到，保留 null 兜底。
      return null;
    case 'session_meta':
      // 会话元数据（工作区标记）：仅供会话收纳，不在对话流里渲染。
      return null;
    case 'model':
      // 模型用量事件：token 统计在「指标」面板看，对话流里渲染只会是一坨 JSON。
      return null;
    default:
      return renderUnknownNode(ev, p, node);
  }
}

/**
 * 渲染单个可视块：过程簇或单事件。
 * @param b 可视块
 * @param ctx 渲染上下文
 * @returns 块节点
 */
function renderBlockNode(b: DisplayBlock, ctx: EventCtx): React.ReactElement | null {
  if (b.kind === 'process') {
    return (
      <ThinkingTrail
        key={b.key}
        events={b.events}
        startedAt={b.startedAt}
        // busy 是会话级状态：新回合开跑时，历史回合的轨迹不能跟着进入「思考中」。
        busy={b.current === true && ctx.busy === true}
        fresh={b.current === true && ctx.clusterFresh}
        renderEvent={(ev) => renderEventNode(ev, ctx)}
        {...(ctx.onViewTrace === undefined ? {} : { onViewTrace: ctx.onViewTrace })}
        {...(ctx.failuresSignal !== undefined && ctx.failuresSignal.key === b.key
          ? { openFailuresSignal: ctx.failuresSignal.seq }
          : {})}
      />
    );
  }
  if (b.kind === 'turn_summary') {
    return (
      <TurnSummaryCard
        key={b.key}
        events={b.events}
        onOpenFile={ctx.onOpenFile}
        onCheckFile={ctx.onCheckFile}
      />
    );
  }
  if (b.kind === 'audit_group') {
    return <React.Fragment key={b.key}>{renderAuditGroup(b.events)}</React.Fragment>;
  }
  return renderEventNode(b.event, ctx);
}

/** 虚拟窗口计算器：无状态，全组件共用一个实例（避免每次渲染 new）。 */
const STREAM_WINDOW = new StreamWindow();

/**
 * 空洞修复时**两侧各多渲染**的块数：视口装不满（模型高估高度）时把窗口撑大，直到视口被真实内容
 * 覆盖。取 24 的依据：真机实测缺口来自「模型 88px 估算 vs 真实几十 px」的累积，一屏 581px 在
 * 最坏情形下需要多渲染十余块；24 留一倍余量，同时仍在虚拟化的常量成本内（DOM 块数上限 ≈
 * 一屏块数 + 2×overscan + 2×本值）。
 */
const HOLE_BOOST_BLOCKS = 24;

/** 滚动状态机（`useStreamScroll` 的产物）：虚拟窗口与测量所需的全部读写面。 */
interface StreamScroll {
  /** 滚动容器。 */
  readonly streamRef: React.RefObject<HTMLDivElement | null>;
  /** 已渲染块的 DOM 登记表（key → 元素）。 */
  readonly blockElsRef: React.RefObject<Map<string, HTMLElement>>;
  /** 上一次滚动 / 提交时的贴底状态：仅在底部才自动贴底。 */
  readonly stickyRef: React.RefObject<boolean>;
  /** 最近一次由代码写出的 scrollTop（用于区分程序化滚动与用户上滚）。 */
  readonly programmaticTopRef: React.RefObject<number | null>;
  /** 逐块真实高度索引（懒初始化，本组件实例独享）。 */
  readonly indexRef: React.RefObject<BlockHeightIndex | null>;
  /** 上一帧已提交的 padTop（px），用于测量后的滚动锚定补偿。 */
  readonly lastPadTopRef: React.RefObject<number>;
  /** 当前滚动偏移（驱动虚拟窗口计算）。 */
  readonly scrollTop: number;
  /** 可视区高度（真实测量值；未测量到 0 时由 StreamWindow 用兜底高度）。 */
  readonly viewportHeight: number;
  /** 空洞加渲块数（0 = 未加渲）。 */
  readonly holeBoost: number;
  /** 测量回填计数器（索引变化后置位触发一次重渲染）。 */
  readonly measureTick: number;
  /** 置空洞加渲（0 → HOLE_BOOST_BLOCKS 的单次迁移）。 */
  readonly setHoleBoost: React.Dispatch<React.SetStateAction<number>>;
  /** 测量回填后请求一次重渲染。 */
  readonly setMeasureTick: React.Dispatch<React.SetStateAction<number>>;
  /** 滚动处理器（虚拟化的唯一驱动源）。 */
  readonly onScroll: (e: React.SyntheticEvent) => void;
  /** 距底部距离（px；驱动「回到底部」浮动按钮显隐）。 */
  readonly scrollDistance: number;
  /** 回到底部（恢复贴底意图 + 程序化滚到底）。 */
  readonly jumpToBottom: () => void;
}

/**
 * 滚动状态机：贴底意图 / 程序化滚动标记 / 可视高度 / 空洞加渲计数 + 三个接线 effect。
 *
 * 留在本文件的原因见文件头（源码级接线守卫直接读本文件）。
 *
 * ## 空洞修复为什么是「多渲染」而不是「写回 scrollTop」（holeBoost 的由来）
 *
 * 2026-09-27 用户两次报障的最终结论：① 写回会把用户拖到的位置推回去（「滚动被回退」）；
 * ② 写回发生在布局效应里，可能形成同步更新循环（React #185）。而空洞的**真实成因**是
 * 「索引高度与真实布局漂移 ⇒ 渲染窗口装不满一屏」，正确解法是**多渲染几块**把视口填满 ——
 * 用户的滚动位置从头到尾不用改。粘性到用户下次滚动才复位。
 *
 * 终止性（为什么不需要旧版的「滚动预算」闸）：`holeBoost` 只做 0 → HOLE_BOOST_BLOCKS 的**单次
 * 迁移**——已置位后守卫短路、`setHoleBoost(24)` 同值 bail，循环在结构上不可自我续期；且本路径
 * 从不写 scrollTop（旧 #185 来自已被删除的「写回」变体）。2026-10-07 移除预算闸：真机实测它会在
 * 长滚动序列里耗尽（每次滚动只补 2 次，而测量引发的多次布局效应都会消耗它），让该修的洞修不了。
 * @param events 事件数组（贴底 effect 的依赖）
 * @param liveInputs 流式输入（贴底 effect 的依赖）
 * @param streamText 流式正文（长回答逐段变高时持续贴底）
 * @param threadId 当前会话 id（变化即复位滚动状态）
 * @returns 滚动状态与接线
 */
function useStreamScroll(
  events: readonly ThreadEvent[],
  liveInputs: readonly LiveInput[],
  streamText: string | undefined,
  threadId: string | null | undefined,
): StreamScroll {
  const streamRef = React.useRef<HTMLDivElement | null>(null);
  const stickyRef = React.useRef<boolean>(true);
  const programmaticTopRef = React.useRef<number | null>(null);
  const [scrollTop, setScrollTop] = React.useState<number>(0);
  // 距底部距离（2026-11-06 实用性打磨）：驱动「回到底部」浮动按钮的显隐。
  const [scrollDistance, setScrollDistance] = React.useState<number>(0);
  const [viewportHeight, setViewportHeight] = React.useState<number>(0);
  const indexRef = React.useRef<BlockHeightIndex | null>(null);
  if (indexRef.current === null) indexRef.current = new BlockHeightIndex({ estimate: DEFAULT_ITEM_HEIGHT });
  const blockElsRef = React.useRef<Map<string, HTMLElement>>(new Map());
  const lastPadTopRef = React.useRef<number>(0);
  const [measureTick, setMeasureTick] = React.useState<number>(0);
  /** 空洞加渲块数：只在视口装不满时做 0 → HOLE_BOOST_BLOCKS 的**单次**迁移（见函数 JSDoc）。 */
  const [holeBoost, setHoleBoost] = React.useState<number>(0);
  /** 上一帧首事件 id（补拉锚定的判据：它仍在数组里且下标 > 0 = 发生了向上补拉）。 */
  const prevFirstIdRef = React.useRef<string>('');
  /** 上一帧滚动容器总高（补拉补偿的增量基数）。 */
  const prevScrollHeightRef = React.useRef<number>(0);

  // 切会话：滚动位置与贴底意图都属于上一个会话，必须复位。否则在 A 里上滚后打开 B，
  // B 会停在旧偏移、且 `stickyRef=false` 让之后的新内容再也不自动贴底（会话时钟在
  // useSessionClock 里按 `switched` 复位，滚动这里此前漏了）。
  React.useEffect(() => {
    stickyRef.current = true;
    programmaticTopRef.current = 0;
    setScrollTop(0);
    setScrollDistance(0);
    setHoleBoost(0);
    prevFirstIdRef.current = '';
    prevScrollHeightRef.current = 0;
  }, [threadId]);

  // 新事件 / 流式输入 / 流式正文到达后锚定到底部（长会话里用户不必手动追）；兼作挂载即滚动。
  // 同时同步可视高度：首屏拿到 DOM 真实高度后虚拟窗口才准。
  // 依赖含 streamText：长回答逐段变高时，处于底部的用户也能被持续贴底（上滚后 stickyRef=false 即不再拉回）。
  //
  // **向上补拉锚定**（2026-11-28 用户报「刷新后向上滚动出现重复/错排」）：「加载更早」把整页
  // 历史插进视口**上方**，scrollTop 不动 ⇒ 阅读位置被瞬移约一页（用户看到看过的内容＝重复感），
  // 接缝处估算高度回填再抖一次（＝错排感）。判据：上一帧首事件 id 仍在新数组里且下标 > 0
  // （单纯 append / 整体替换都不满足），且用户未贴底 ⇒ 把新增总高补进 scrollTop，阅读位置原地不动。
  // 注意边界：这是**补拉插入**的锚定，不是空洞修复的「写回」——空洞修复仍然只加渲
  // （见 useBlockMeasurements 与其接线守卫）；overflow-anchor:none 已关掉浏览器自带锚定
  // （chat.css），这里的补偿是手动补拉的必要配套。
  React.useEffect(() => {
    const el = streamRef.current;
    if (!el) return;
    if (el.clientHeight !== viewportHeight) setViewportHeight(el.clientHeight);
    const firstId = events[0]?.id ?? '';
    const prevFirstId = prevFirstIdRef.current;
    let prepended = false;
    if (prevFirstId !== '' && firstId !== prevFirstId) {
      const prevIdx = events.findIndex((ev) => ev.id === prevFirstId);
      prepended = prevIdx > 0;
    }
    if (prepended && !stickyRef.current) {
      const delta = el.scrollHeight - prevScrollHeightRef.current;
      if (delta > 0) {
        el.scrollTop += delta;
        programmaticTopRef.current = el.scrollTop;
      }
    } else {
      el.scrollTop = StreamWindow.stickyScrollTop(stickyRef.current, el);
      // 记录实际落点（浏览器会 clamp），供 onScroll 区分程序化滚动。
      programmaticTopRef.current = el.scrollTop;
    }
    prevFirstIdRef.current = firstId;
    prevScrollHeightRef.current = el.scrollHeight;
  }, [events, liveInputs, streamText]);

  // 测量回填会改 scrollHeight（估算 → 实测），但不经过上面的锚定 effect——
  // 在这里静默刷新增量基数，下一次补拉的补偿才不会把测量漂移一起算进去。
  React.useEffect(() => {
    const el = streamRef.current;
    if (el !== null) prevScrollHeightRef.current = el.scrollHeight;
  }, [measureTick]);

  /**
   * 滚动：记录贴底状态并按真实 scrollTop 重算窗口（virtualization 的唯一驱动源）。
   * @param e 滚动事件（零 DOM 桩下不会被触发）
   */
  const onScroll = (e: React.SyntheticEvent): void => {
    const el = e.currentTarget as HTMLDivElement | null;
    if (!el) return;
    // 程序化滚动（我们自己设的 scrollTop）只更新窗口，不改变「是否贴底」的用户意图；
    // 否则内容变高后会被误判成「用户上滚」，结果卡底部再也滚不到（2026-10-20 用户报「缺封口」）。
    const isProgrammatic =
      programmaticTopRef.current !== null &&
      Math.abs(el.scrollTop - programmaticTopRef.current) <= 1;
    programmaticTopRef.current = null;
    if (!isProgrammatic) {
      // 用户滚动了 ⇒ 把「空洞加渲」复位（位置是用户说了算，新位置重新按需修复）。
      if (holeBoost !== 0) setHoleBoost(0);
      stickyRef.current = StreamWindow.atBottom(el);
    }
    if (el.scrollTop !== scrollTop) setScrollTop(el.scrollTop);
    if (el.clientHeight !== viewportHeight) setViewportHeight(el.clientHeight);
    setScrollDistance(Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight));
  };

  /**
   * 回到底部（浮动按钮）：恢复贴底意图并程序化滚到底——与自动贴底同一落点计算，
   * 保证「点按钮」和「一直贴底」最终停在同一像素上。
   */
  const jumpToBottom = (): void => {
    const el = streamRef.current;
    if (!el) return;
    stickyRef.current = true;
    el.scrollTop = StreamWindow.stickyScrollTop(true, el);
    programmaticTopRef.current = el.scrollTop;
    setScrollDistance(0);
  };

  return {
    streamRef,
    blockElsRef,
    stickyRef,
    programmaticTopRef,
    indexRef,
    lastPadTopRef,
    scrollTop,
    viewportHeight,
    holeBoost,
    measureTick,
    setHoleBoost,
    setMeasureTick,
    onScroll,
    scrollDistance,
    jumpToBottom,
  };
}

/**
 * 计算本帧虚拟窗口：先按逐块真实高度算，再在「空洞加渲」置位时两侧各扩 HOLE_BOOST_BLOCKS 块。
 * @param keys 全部块 key（与 blocks 同序）
 * @param index 逐块高度索引
 * @param scrollTop 当前滚动偏移
 * @param viewportHeight 可视区高度
 * @param holeBoost 空洞加渲块数（0 = 不加渲）
 * @returns 窗口指标（start/end/rendered/padTop/padBottom/total）
 */
function computeStreamWindow(
  keys: readonly string[],
  index: BlockHeightIndex,
  scrollTop: number,
  viewportHeight: number,
  holeBoost: number,
): StreamWindowMetrics {
  const base = STREAM_WINDOW.computeWithHeights(keys, (k) => index.get(k), scrollTop, viewportHeight);
  if (holeBoost <= 0) return base;
  const start = Math.max(0, base.start - holeBoost);
  const end = Math.min(keys.length, base.end + holeBoost);
  // 一次扫描取三段高度（2026-11-17 性能批次）：此前 3 次 prefix = 每帧 3×O(blocks) 全扫。
  const spans = index.windowSpans(keys, start, end);
  return {
    start,
    end,
    rendered: end - start,
    padTop: spans.beforeStart,
    padBottom: spans.total - spans.beforeEnd,
    total: base.total,
  };
}

/** 逐块测量 + 空洞修复的入参（把十来个状态收成一组，免得 hook 签名长到读不懂）。 */
interface BlockMeasurementDeps {
  /** 滚动状态机（refs 与计数都在里面）。 */
  readonly scroll: StreamScroll;
  /** 全部块 key（与 blocks 同序）。 */
  readonly keys: readonly string[];
  /** 事件数组（高度索引裁剪的失效判据）。 */
  readonly events: readonly ThreadEvent[];
  /** 回合是否进行中（裁剪 effect 的失效判据）。 */
  readonly busy: boolean | undefined;
  /** 本帧虚拟窗口。 */
  readonly win: StreamWindowMetrics;
  /** 全部块数（layout effect 的依赖之一）。 */
  readonly blockCount: number;
}

/**
 * 逐块真实高度回填 + 空洞修复（**只加渲，绝不移动用户的滚动位置**）。
 *
 * 留在本文件的原因见文件头：`web/test/streamWindowAnchor.test.ts` 读本文件文本钉住
 * 「加渲 setter 必须由 `needsAnchorRepair` + 单次迁移守卫触发」。
 * @param deps 入参（滚动状态 + 模型尺寸）
 */
function useBlockMeasurements(deps: BlockMeasurementDeps): void {
  const { keys, events, busy, win, blockCount } = deps;
  const { streamRef, blockElsRef, stickyRef, programmaticTopRef, indexRef, holeBoost } = deps.scroll;
  const { setHoleBoost, measureTick, setMeasureTick } = deps.scroll;

  // 事件集合变化时裁剪高度索引：丢弃已不存在的块，防长会话无限增长（index 仅存实测值）。
  React.useEffect(() => {
    const keep = new Set(keys);
    indexRef.current!.prune(keep);
  }, [events, busy]);

  // 逐块真实高度回填 + 空洞修复：实测已渲染块高度写入索引；**若视口基本没内容（空洞）**，
  // 则多渲染一批块把视口填满（见下），**绝不移动用户的滚动位置**。
  // 索引变化才触发一次重渲染，随后实测值稳定、本 effect 直接返回，不会死循环。
  React.useLayoutEffect(() => {
    const idx = indexRef.current!;
    const el = streamRef.current;
    let changed = false;
    for (const [k, node] of blockElsRef.current) {
      const h = node.offsetHeight; // .sw-block 为 flow-root，offsetHeight 已含子块 margin
      if (h > 0 && idx.set(k, h)) changed = true;
    }
    if (!changed && el === null) return;
    if (el && !stickyRef.current) {
      // 空洞修复：真机实测（真服务 + 真会话 sess_mujn1om2_1，跳转滚动 12 档）里有两档覆盖率只有
      // 8% / 36%（模型高估了区块高度 ⇒ 渲染窗口装不满一屏 ⇒ 视口下半截落在占位区）。
      //
      // **修法演进（三次，前两次都被用户实测打回，留档防回退）**：
      // ① 无条件把「锚块的真实偏移」对齐到「模型偏移」（写回 scrollTop）⇒ 拖到没渲染过的区域时，
      //    该区域上方 overscan 块本轮才第一次被测量（估算 88px vs 真实几百 px），差量一次性算进
      //    校正量 ⇒ **位置被推回原来那一带**（实测 943→2489，回退 1546px；3772→4614；1650→1983）。
      // ② 加闸「只有视口 < 50% 覆盖才动」⇒ 用户仍报「滚动依旧回退、无法滚到顶」：近顶部那两档
      //    覆盖率本就是 8% / 36%，一往上拖就被推回去（实测 236→569、463→1411）。
      // ③ **本版：不改位置，只多渲染**。用户的滚动位置全程不动；空洞靠「两侧各多渲染
      //    HOLE_BOOST_BLOCKS 块」把视口填满（粘性到用户下次滚动）。
      const anchors: { index: number; top: number; bottom: number }[] = [];
      const viewportTop = el.getBoundingClientRect().top;
      for (let i = 0; i < keys.length; i++) {
        const node = blockElsRef.current.get(keys[i]!);
        if (node === undefined) continue;
        const rect = node.getBoundingClientRect();
        anchors.push({ index: i, top: rect.top, bottom: rect.bottom });
      }
      // **必须有硬上界**：修复会 setState ⇒ 本布局效应可能再次运行。终止性由状态机的单次迁移保证：
      // holeBoost 0→24 后守卫短路、同值 bail（见 holeBoost 的 JSDoc）——不需要旧版的「滚动预算」闸，
      // 预算在长滚动序列里会被测量引发的布局效应耗尽，让该修的洞修不了（2026-10-07 真机实测）。
      if (holeBoost < HOLE_BOOST_BLOCKS && StreamWindow.needsAnchorRepair(viewportTop, el.clientHeight, anchors)) {
        setHoleBoost(HOLE_BOOST_BLOCKS);
      }
    }
    if (changed) {
      setMeasureTick((t) => t + 1);
      // 测量回填后若用户仍在底部，补一次贴底：结果卡/长卡片挂载时先按估算高度撑开，
      // 实测后内容会变高并把卡片底部推到视口外（用户看到「卡片缺了圆角封口」）。
      // 只在原本贴底时补，绝不打断向上翻阅的用户；位置从不由测量反向移动。
      if (el !== null && stickyRef.current) {
        el.scrollTop = el.scrollHeight;
        programmaticTopRef.current = el.scrollTop;
      }
    }
  }, [win.start, win.end, blockCount, measureTick, holeBoost]);
}

/**
 * 组装事件渲染上下文（只读快照）：块渲染函数（renderEventNode / renderBlockNode）只吃它。
 * @param props StreamView 入参
 * @param model 事件流模型
 * @param clusterFresh 是否刚收尾（过程簇回闪）
 * @returns 渲染上下文
 */
function buildEventCtx(
  props: StreamViewProps,
  model: StreamModel,
  clusterFresh: boolean,
  onViewTrace: () => void,
  failuresSignal?: { readonly key: string; readonly seq: number },
): EventCtx {
  return {
    threadId: props.threadId ?? null,
    toolResults: props.toolResults,
    onEventClick: props.onEventClick,
    onOpenFile: props.onOpenFile,
    onCheckFile: props.onCheckFile,
    onOpenUrl: props.onOpenUrl,
    busy: props.busy,
    lastUserId: model.lastUserId,
    lastAssistantId: model.lastAssistantId,
    onEditUser: props.onEditUser,
    onQuote: props.onQuote,
    onRewindUser: props.onRewindUser,
    onRegenerate: props.onRegenerate,
    finalizedStreamText: props.finalizedStreamText ?? '',
    toolCallIds: model.toolCallIds,
    turnDurations: model.turnDurations,
    questionPending: props.question != null,
    clusterFresh,
    onViewTrace,
    ...(failuresSignal === undefined ? {} : { failuresSignal }),
  };
}

/**
 * 收束事实行的数据源（设计 §5.4）：任务收束后才取工作区变更（省一次 git 扫描）；
 * 失败步骤与「展开失败组」的目标轨迹同源派生（最后一条含失败的过程簇）。
 * @param props StreamView 入参
 * @param blocks 可视块（找含失败的过程簇 key）
 * @returns 失败数 / 变更数 / 信号序号与回调
 */
function useClosureFacts(
  props: StreamViewProps,
  blocks: readonly DisplayBlock[],
): {
  readonly failures: number;
  readonly changesCount: number | null;
  readonly trailKey: string | null;
  readonly seq: number;
  readonly openFailures: () => void;
} {
  const finalized = (props.outcome ?? null) !== null;
  const changes = useWorkspaceChangeBrief(props.api, props.workspaceEpoch ?? 0, {
    enabled: finalized,
  });
  const [seq, setSeq] = React.useState(0);
  const failures = React.useMemo(() => TaskState.failureCount(props.events), [props.events]);
  const trailKey = React.useMemo(() => {
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      const b = blocks[i]!;
      if (b.kind === 'process' && TaskState.failureCount(b.events) > 0) return b.key;
    }
    return null;
  }, [blocks]);
  const openFailures = React.useCallback((): void => setSeq((n) => n + 1), []);
  const changesCount = finalized && changes.brief !== undefined ? changes.brief.total : null;
  return { failures, changesCount, trailKey, seq, openFailures };
}

/**
 * 事件流组件：渲染事件块、流式占位与底部输入区，并锚定滚动到底部。
 *
 * 本组件只做**数据编排**（模型 → 窗口 → 各分区），DOM 结构分别由 StreamFeed /
 * StreamBottom / NewTaskLaunch / TraceView 产出；函数体刻意保持薄（check.mjs 铁律 80 行）。
 * @param props 组件入参
 * @returns 中栏节点
 */
export function StreamView(props: StreamViewProps): React.ReactElement {
  /** 中栏视图：对话流 / 证据轨迹（头部标签切换；默认对话）。 */
  const [view, setView] = React.useState<ChatViewKind>('chat');
  /** 新任务页头项目 chip 的目录选择器开合（设计 §4.2 可点切换）。 */
  const [pickingProject, setPickingProject] = React.useState(false);
  const scroll = useStreamScroll(props.events, props.liveInputs, props.streamText, props.threadId);
  const { sessionClock, clusterFresh } = useSessionClock(props.sessionActiveMs, props.busy, props.threadId);
  const model = useStreamModel(props.events, props.busy === true);
  const showTrace = (): void => {
    setView('trace');
  };
  const closure = useClosureFacts(props, model.blocks);
  const ctx = buildEventCtx(
    props,
    model,
    clusterFresh,
    showTrace,
    closure.trailKey === null ? undefined : { key: closure.trailKey, seq: closure.seq },
  );
  const streaming = props.streamText ?? '';
  // 新任务首屏：尚无任务、无事件、无进行中的回合（设计 §4.2 / §6）。
  // 口径唯一来源在 TaskState.isNewTaskView（右栏旁注共用同一份，不许两处手写漂移）。
  const isNewTask = TaskState.isNewTaskView({
    threadId: props.threadId ?? null,
    events: props.events,
    busy: props.busy === true,
    liveInputs: props.liveInputs.length,
    streaming,
    pendingPrompt: props.pendingPrompt ?? null,
    failure: props.failure ?? null,
    outcome: props.outcome ?? null,
  });
  const status = TaskState.deriveStatus({
    threadId: props.threadId ?? null,
    events: props.events,
    busy: props.busy === true,
    question: props.question != null,
    approval: props.approvalPending === true,
    pendingPrompt: props.pendingPrompt ?? null,
    stopPending: props.stopPending === true,
    outcome: props.outcome ?? null,
    failure: props.failure ?? null,
    loadError: props.loadError ?? null,
    elapsedMs: sessionClock.elapsedMs,
    elapsedVisible: sessionClock.visible,
  });
  // 新任务 / 提交失败态没有「对话 / 证据」tab：此时把可能残留的 'trace' 复位到 'chat'，
  // 否则首次发送成功（tab 重新出现）时旧阅读层会突然生效，刚发出消息就被甩进证据视图。
  React.useEffect(() => {
    if (!status.showTabs) setView('chat');
  }, [status.showTabs]);
  const placeholder = taskPlaceholderOf({
    isNewTask,
    busy: props.busy === true,
    mode: props.queue?.mode,
    preparing: status.phase === TASK_PHASE.PREPARING,
    stopPending: props.stopPending === true,
    failure: props.failure ?? null,
    unknown: props.outcome === 'unknown',
    hasTask: (props.threadId ?? null) !== null || props.events.length > 0,
  });
  // 目录选择器只在「新任务态」存在：切到已有任务 / 路由恢复时若不清，fixed 选择器
  // 会浮在任务页上不请自回（与 reading view 残留同类：跨会话存活的组件 state）。
  React.useEffect(() => {
    if (!isNewTask) setPickingProject(false);
  }, [isNewTask]);
  const noProject = (props.workspacePath ?? '').trim() === '';
  // 虚拟化的单位是「可视块」（过程事件已合并成簇），末尾的流式行恒在窗口之外单独渲染。
  const tailCount = props.liveInputs.length + (streaming !== '' ? 1 : 0);
  // 真实高度路径：用 BlockHeightIndex 回填的逐块高度算窗口（padTop/padBottom 为前缀偏移）。
  // 未测到的块由索引回落到估算值，故首屏/长会话顶部与「统一估算」行为一致、不崩。
  const win = computeStreamWindow(
    model.keys,
    scroll.indexRef.current!,
    scroll.scrollTop,
    scroll.viewportHeight,
    scroll.holeBoost,
  );
  // 记录本帧已提交的 padTop，供测量后做滚动锚定补偿，避免内容跳动。
  scroll.lastPadTopRef.current = win.padTop;
  useBlockMeasurements({
    scroll,
    keys: model.keys,
    events: props.events,
    busy: props.busy,
    win,
    blockCount: model.blocks.length,
  });
  const currentView = view === 'trace' && !status.showTabs ? 'chat' : view;
  return (
    <div className={'col center task-page' + (isNewTask ? ' is-new-task' : '')}>
      <ChatHeader
        key="header"
        title={isNewTask ? '' : props.sessionTitle ?? ''}
        projectPath={props.workspacePath}
        busy={props.busy === true}
        status={status}
        {...(props.onRenameSession === undefined || isNewTask
          ? {}
          : { onRename: props.onRenameSession, renameIdentity: props.threadId ?? '' })}
        view={currentView}
        onView={setView}
        onToggleLeft={props.onToggleLeft}
        onOpenSettings={props.onOpenSettings}
        onToggleRight={props.onToggleRight}
        rightCollapsed={props.rightCollapsed}
        focusMode={props.focusMode}
        onToggleFocus={props.onToggleFocus}
        {...(isNewTask && props.onPickProject !== undefined
          ? { onPickProject: () => setPickingProject(true) }
          : {})}
      />
      {props.streamState === undefined || props.streamState === CONNECTION_STATE.open ? null : (
        <div
          key="conn-strip"
          className={'task-conn-strip' + (props.focusMode === true ? ' force' : '')}
          role="status"
        >
          {props.streamState === CONNECTION_STATE.connecting
            ? t('连接中断 · 重连中…')
            : t('已断开 · 重新连接')}
        </div>
      )}
      {props.loadError != null && props.loadError !== '' ? (
        <LoadErrorBanner
          key="load-error"
          message={props.loadError}
          {...(props.onReloadThread === undefined ? {} : { onRetry: props.onReloadThread })}
        />
      ) : null}
      {isNewTask ? (
        <NewTaskIntro key="new-intro" workspacePath={props.workspacePath} />
      ) : (
        <StreamFeed
          key="feed"
          stream={props}
          view={currentView}
          win={win}
          blocks={model.blocks}
          streaming={streaming}
          tailCount={tailCount}
          onScroll={scroll.onScroll}
          jump={{ distance: scroll.scrollDistance, onJump: scroll.jumpToBottom }}
          streamRef={scroll.streamRef}
          blockElsRef={scroll.blockElsRef}
          renderBlock={(b) => renderBlockNode(b, ctx)}
          onViewTrace={showTrace}
          closure={
            props.outcome == null
              ? undefined
              : {
                  failures: closure.failures,
                  changesCount: closure.changesCount,
                  onOpenFailures: closure.openFailures,
                  ...(props.onOpenChanges === undefined ? {} : { onOpenChanges: props.onOpenChanges }),
                }
          }
        />
      )}
      {isNewTask ? null : (
        <TraceView
          key="trace"
          events={props.events}
          liveInputs={props.liveInputs}
          toolResults={props.toolResults}
          hidden={currentView !== 'trace'}
          onExport={props.onExportTrace}
        />
      )}
      <StreamBottom
        key="bottom"
        {...props}
        composerVariant={isNewTask ? 'new' : 'docked'}
        composerPlaceholder={placeholder}
        preparing={status.phase === TASK_PHASE.PREPARING}
        disabled={props.disabled === true || (isNewTask && noProject)}
        {...(props.onCancelSend === undefined ? {} : { onCancelSend: props.onCancelSend })}
      />
      {isNewTask ? <NewTaskStarters key="starters" onUseStarter={props.onUseStarter} /> : null}
      {isNewTask && pickingProject && props.onPickProject !== undefined ? (
        <FolderPicker
          api={props.api}
          onCancel={() => setPickingProject(false)}
          onPick={(path) => {
            // 切换成功才收起选择器；失败保持打开以便重试。catch 兜底：
            // onPickProject 现约定永不 reject，但契约改坏时不得变成 unhandled rejection。
            void props.onPickProject!(path)
              .then((ok) => {
                if (ok) setPickingProject(false);
              })
              .catch(() => {});
          }}
        />
      ) : null}
    </div>
  );
}

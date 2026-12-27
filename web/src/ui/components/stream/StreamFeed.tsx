// 事件流主体（2026-11-02 从 StreamView 下沉）：`.stream` 滚动容器 + 虚拟窗口内的块列表。
//
// 为什么单独成文件：这一层只做「滚动容器接线 + 可视块铺排」，不含任何派生计算；
// 抽出去之后 StreamView 只剩数据编排（S2 长函数清偿：原 `StreamView` 体 437 行）。
//
// DOM 契约（组件测试与真机基线断言，勿改）：
//   · 根节点：class="stream"（轨迹视图另加 view-hidden）、对话视图 role=log + aria-live=polite
//     + aria-relevant=additions + aria-label='对话事件流'、data-virtual / data-rendered-count /
//     data-total-count / data-event-count；
//   · 内部固定二选一：`StreamEmpty`（空态）或 `.stream-inner`（载入更早 · 上下占位 ·
//     `.sw-block` 块 · 流式占位行 · 生成中的助手卡片）。
//
// 虚拟化的单位是**可视块**（过程事件已合并成簇），末尾的流式行恒在窗口之外单独渲染。

import * as React from 'react';
import { t } from '../../i18n/I18n.ts';
import { icon } from '../../kit/Icon.tsx';
import { StreamEmpty } from './StreamEmpty.tsx';
import { StreamingAssistantCard } from './StreamingAssistantCard.tsx';
import { StreamLiveRow } from './StreamLiveRow.tsx';
import { PendingTaskCard, TaskFailureBlock, ClosureFactsRow } from './TaskCards.tsx';
import type { ChatViewKind } from '../ChatHeader.tsx';
import type { DisplayBlock } from '../../TextUtils.ts';
import type { StreamWindowMetrics } from '../../models/StreamWindow.ts';
import type { StreamViewProps } from '../StreamView.tsx';

/** 事件流主体入参（StreamView 组装，两个组件共用同一份形状）。 */
export interface StreamFeedProps {
  /** StreamView 的原始入参：空态示例、载入更早、事件计数都从这里取。 */
  readonly stream: StreamViewProps;
  /** 中栏视图（'trace' 时本容器隐藏但保持挂载，避免卸载重挂闪白）。 */
  readonly view: ChatViewKind;
  /** 本帧虚拟窗口指标。 */
  readonly win: StreamWindowMetrics;
  /** 全部可视块（与 `win.start/end` 同维度下标）。 */
  readonly blocks: readonly DisplayBlock[];
  /** 本回合已累积的流式正文（空串表示没有生成中的卡片）。 */
  readonly streaming: string;
  /** 窗口外单独渲染的尾巴行数（流式输入 + 生成中卡片），计入 data-rendered-count。 */
  readonly tailCount: number;
  /** 滚动事件处理器（虚拟化的唯一驱动源）。 */
  readonly onScroll: (e: React.SyntheticEvent) => void;
  /** 「回到底部」浮动按钮（2026-11-06 实用性打磨）：distance 超阈值才显示；缺省不渲染。 */
  readonly jump?: { readonly distance: number; readonly onJump: () => void };
  /** 滚动容器 ref（贴底 / 测量都读它）。 */
  readonly streamRef: React.RefObject<HTMLDivElement | null>;
  /** 已渲染块的 DOM 登记表（key → 元素），供测量 effect 实测高度。 */
  readonly blockElsRef: React.RefObject<Map<string, HTMLElement>>;
  /** 单块渲染函数（分派器留在 StreamView，这里只调用）。 */
  readonly renderBlock: (b: DisplayBlock) => React.ReactElement | null;
  /** 打开证据视图（失败块「查看证据」；由 StreamView 提供）。 */
  readonly onViewTrace?: () => void;
  /**
   * 收束事实行（设计 §5.4）：任务收束后给出失败步骤 / 工作区变更的事实入口。
   * 无事实（两个计数都空）时组件自身返回 null；undefined 表示任务未收束，不渲染。
   */
  readonly closure?: {
    readonly failures: number;
    readonly changesCount: number | null;
    readonly onOpenFailures: () => void;
    readonly onOpenChanges?: (() => void) | undefined;
  };
}

/**
 * 取一个可视块的稳定 key：过程簇 / 结果卡用块 key，单块用事件 id。
 * 该 key 同时作为「逐块真实高度索引」的维度（见 BlockHeightIndex）。
 * @param b 可视块
 * @returns 块 key
 */
function blockKeyOf(b: DisplayBlock): string {
  return b.kind === 'single' ? b.event.id : b.key;
}

/**
 * 虚拟化占位块：高度为 0 时不渲染（与下沉前 `> 0 ? <div/> : null` 同义）。
 * @param props 组件入参
 * @returns 占位节点或 null
 */
function StreamPad(props: { readonly side: 'top' | 'bottom'; readonly height: number }): React.ReactElement | null {
  if (props.height <= 0) return null;
  return (
    <div
      key={'stream-pad-' + props.side}
      className="stream-pad"
      style={{ height: props.height + 'px' }}
      aria-hidden="true"
    />
  );
}

/**
 * 事件流滚动容器：`.stream` + 播报属性 + 可断言信号（virtual / rendered / total / event 计数）。
 * @param props 组件入参
 * @returns 滚动容器节点
 */
export function StreamFeed(props: StreamFeedProps): React.ReactElement {
  const { events, liveInputs, onUseStarter, pendingPrompt, failure } = props.stream;
  const empty =
    events.length === 0 &&
    liveInputs.length === 0 &&
    props.streaming === '' &&
    (pendingPrompt ?? null) === null &&
    (failure ?? null) === null;
  return (
    <div
      className={'stream' + (props.view === 'trace' ? ' view-hidden' : '')}
      role={props.view === 'trace' ? undefined : 'log'}
      aria-live="polite"
      aria-relevant="additions"
      aria-label={t('对话事件流')}
      aria-hidden={props.view === 'trace' ? 'true' : undefined}
      data-virtual="1"
      data-rendered-count={String(props.win.rendered + props.tailCount)}
      data-total-count={String(props.blocks.length + props.tailCount)}
      data-event-count={String(events.length)}
      ref={props.streamRef}
      onScroll={props.onScroll}
    >
      {empty ? <StreamEmpty onUseStarter={onUseStarter} /> : <StreamInner {...props} />}
      {props.jump !== undefined && props.jump.distance > 140 && !empty && props.view !== 'trace' ? (
        <button
          type="button"
          className="stream-jump-bottom"
          onClick={props.jump.onJump}
          aria-label={t('回到底部')}
          title={t('回到底部')}
        >
          {icon('chevron-down', { size: 16 })}
        </button>
      ) : null}
    </div>
  );
}

/**
 * `.stream-inner`：载入更早按钮 + 上下占位 + 可视块 + 流式占位行 + 生成中助手卡片。
 * @param props 组件入参（与 StreamFeed 同一份）
 * @returns 内层节点
 */
function StreamInner(props: StreamFeedProps): React.ReactElement {
  const { liveInputs, onLoadEarlier, historyHasMore, historyLoading } = props.stream;
  const blockElsRef = props.blockElsRef;
  const visible = props.blocks.slice(props.win.start, props.win.end);
  const pending = props.stream.pendingPrompt ?? null;
  const failure = props.stream.failure ?? null;
  // 轮次序号缓存：events 引用不变时不重算（长会话每次渲染全量遍历是纯浪费；
  // 滚动等无事件变化的重渲染每帧省一趟 O(n)）。
  const round = React.useMemo(
    () => props.stream.events.reduce((n, ev) => (ev.type === 'user' ? n + 1 : n), 0) + 1,
    [props.stream.events],
  );
  const stoppedText = props.stream.outcome === 'stopped' ? (props.stream.finalizedStreamText ?? '') : '';
  // 末条 assistant 从尾部倒序找：长会话每渲染全量拷贝 + 反转是 O(n)，这里 O(1) 定位。
  let lastAssistantText = '';
  for (let i = props.stream.events.length - 1; i >= 0; i -= 1) {
    const ev = props.stream.events[i]!;
    if (ev.type === 'assistant') {
      const c = (ev.payload as { content?: unknown } | undefined)?.content;
      lastAssistantText = typeof c === 'string' ? c : '';
      break;
    }
  }
  const showStoppedPartial =
    stoppedText !== '' && props.streaming === '' && lastAssistantText !== stoppedText;
  return (
    <div className="stream-inner">
      {onLoadEarlier !== undefined && historyHasMore === true ? (
        <div className="stream-load-earlier">
          <button type="button" className="ghost" disabled={historyLoading === true} onClick={onLoadEarlier}>
            {historyLoading === true ? t('加载中…') : t('加载更早的消息')}
          </button>
        </div>
      ) : null}
      <StreamPad key="stream-pad-top" side="top" height={props.win.padTop} />
      {visible.map((b) => {
        const k = blockKeyOf(b);
        return (
          <div
            className="sw-block"
            data-sw-key={k}
            key={'sw-' + k}
            ref={(el: HTMLDivElement | null) => {
              if (el) blockElsRef.current.set(k, el);
              else blockElsRef.current.delete(k);
            }}
          >
            {props.renderBlock(b)}
          </div>
        );
      })}
      <StreamPad key="stream-pad-bottom" side="bottom" height={props.win.padBottom} />
      {pending === null ? null : <PendingTaskCard key="pending-task" pending={pending} round={round} />}
      {failure === null ? null : (
        <TaskFailureBlock
          key="task-failure"
          failure={failure}
          {...(props.stream.onRetryTask === undefined ? {} : { onRetry: props.stream.onRetryTask })}
          {...(props.stream.onRefreshTaskState === undefined ? {} : { onRefresh: props.stream.onRefreshTaskState })}
          {...(props.stream.onEditFailure === undefined ? {} : { onEdit: props.stream.onEditFailure })}
          {...(props.onViewTrace === undefined ? {} : { onViewEvidence: props.onViewTrace })}
        />
      )}
      {showStoppedPartial ? (
        <div key="stopped-partial" className="stopped-partial">
          <div className="stopped-partial-label">{t('已停止 · 这是已生成的部分')}</div>
          <div className="stream-tail">{stoppedText}</div>
        </div>
      ) : null}
      {liveInputs.map((li) => (
        <StreamLiveRow key={li.id} li={li} />
      ))}
      {props.streaming !== '' ? <StreamingAssistantCard key="streaming-assistant" text={props.streaming} /> : null}
      {props.closure === undefined ? null : (
        <ClosureFactsRow
          key="closure-facts"
          failures={props.closure.failures}
          changesCount={props.closure.changesCount}
          onOpenFailures={props.closure.onOpenFailures}
          {...(props.closure.onOpenChanges === undefined ? {} : { onOpenChanges: props.closure.onOpenChanges })}
        />
      )}
    </div>
  );
}

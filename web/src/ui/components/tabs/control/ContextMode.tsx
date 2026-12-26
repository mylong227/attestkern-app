// 上下文模式（Context）：取数 / 动作 / 状态编排；四个分区拆在同目录的独立组件里，各自维持 memo 边界。
//
// 诚实语义不随版式改变：估算标「估算」；没有压缩写「尚未压缩」；审计未记录写
// 「未记录审计」而不是「全部通过」；缓存未上报不等于低于下限。
//
// 2026-12-26 视觉重设计（Context Ledger）：
//   · 顶部主条按「占窗口」画用量（38.1%），六类图例另标「占已用」；
//   · 分类色认 row.key 的稳定 data-key，不再拼展示文案类名；
//   · 保留 2026-11-28 S-2 的内容指纹稳定化与 React.memo 分区；布局改为「先结论、再诊断、后处置」。

import { errorMessageOf } from '../../../../core/ErrorText.ts';
import * as React from 'react';
import type { ReactElement } from 'react';
// 子路径导入（不走 barrel，理由见 vite.config.ts「分块改造」注释）。
import Alert from 'antd/es/alert';
import Button from 'antd/es/button';
import Skeleton from 'antd/es/skeleton';
import { t } from '../../../i18n/I18n.ts';
import { isSameContextSnapshotData } from '../../../models/ContextSnapshotStability.ts';
import { useApp } from '../../../Context.ts';
import { EmptyState } from '../../../kit/EmptyState.tsx';
import { useContextStudio } from './UseContextStudio.ts';
import { contextClockOf, currentContextTimeZone } from '../../../models/ContextStudioPresentation.ts';
import { ContextOverviewSection } from './ContextOverviewSection.tsx';
import { ContextPolicySection } from './ContextPolicySection.tsx';
import { ContextCompactionsSection } from './ContextCompactionsSection.tsx';
import { ContextHandoffSection } from './ContextHandoffSection.tsx';
import type { ContextStudioSnapshotLike } from '../../../../types/Models.ts';

/** 上下文模式入参。 */
export interface ContextModeProps {
  /** 当前会话 id。 */
  readonly threadId: string | null;
  /** 本 tab 是否活跃。 */
  readonly active: boolean;
  /** 当前会话名（缺省不显示；只用于概览卡标题，不参与快照指纹）。 */
  readonly sessionLabel?: string | undefined;
  /** 当前会话是否运行中（运行中的会话不可立即压缩）。 */
  readonly sessionRunning?: boolean | undefined;
  /** 打开「设置 → 运行时」入口（缺省时页脚链接禁用）。 */
  readonly onOpenSettings?: (() => void) | undefined;
}

/**
 * 把新快照归并为稳定引用：数据渲染面与上次相同 ⇒ 沿用旧对象（四个 memo 分区跳过重渲染）。
 * 改走逐字段比较而非拼整段指纹串，避免长会话每次 tick 复制全部便签 / 摘要文本。
 * @param snapshot 本次原始快照（null = 尚未取得 / 已清空）
 * @returns 稳定的快照引用或 null
 */
function useStableContextSnapshot(
  snapshot: ContextStudioSnapshotLike | null,
): ContextStudioSnapshotLike | null {
  const previousRef = React.useRef<ContextStudioSnapshotLike | null>(null);
  return React.useMemo(() => {
    if (snapshot === null) {
      previousRef.current = null;
      return null;
    }
    const previous = previousRef.current;
    if (previous !== null && isSameContextSnapshotData(previous, snapshot)) return previous;
    previousRef.current = snapshot;
    return snapshot;
  }, [snapshot]);
}

/** 上下文模式：用量主卡 / 内核上下文策略 / 压缩切点 / 交接便签。 */
export function ContextMode(props: ContextModeProps): ReactElement {
  const { snapshot, loading, error, refresh } = useContextStudio(props.threadId, props.active);
  const { api, dialog, toast } = useApp();
  const [noteText, setNoteText] = React.useState('');
  const [noteBusy, setNoteBusy] = React.useState(false);
  const [compacting, setCompacting] = React.useState(false);

  // S-2 内容稳定化：内容没变 ⇒ 复用上一次快照引用（各分区 memo 据此跳过重渲染）。
  // 只比较数据渲染字段（见 ContextSnapshotStability.ts）；「更新于」时间不参与。
  const stable = useStableContextSnapshot(snapshot);
  // 每次渲染只探测一次当前 IANA 时区：既让「更新于」和已有记录日期在时区变化后重算，
  // 也避免切点 / 便签列表逐条调用 contextDateTimeOf 时各自新建 Intl 探测。
  const timeZone = currentContextTimeZone();
  // 「更新于」取当前原始快照的采集时刻（只精确到分钟）：同内容后台刷新也会往后走；
  // 分钟不变时传给主卡的 string 相同，仍可跳过主卡重渲染。
  const updatedClock = React.useMemo(
    () => contextClockOf(snapshot?.collectedAt, timeZone),
    [snapshot?.collectedAt, timeZone],
  );

  /**
   * 追加一条交接便签并刷新快照。
   * @returns 无
   */
  const addNote = React.useCallback((): void => {
    const text = noteText.trim();
    if (text === '' || noteBusy) return;
    setNoteBusy(true);
    api
      .context.contextHandoffAdd(text, ['handoff'])
      .then((note) => {
        if (note === null) {
          toast(t('便签通道未接线，写入失败。'), 'err');
          return;
        }
        setNoteText('');
        refresh();
        toast(t('交接便签已写入；下一次压缩会带上它。'), 'info');
      })
      .catch((e: unknown) => toast(errorMessageOf(e), 'err'))
      .finally(() => setNoteBusy(false));
  }, [api, noteBusy, noteText, refresh, toast]);

  /**
   * 立即压缩：二次确认后写回压缩游标。
   * @returns 无
   */
  const compactNow = React.useCallback((): void => {
    if (compacting || props.sessionRunning === true) return;
    void dialog
      .confirm(
        t('立即压缩会改写压缩游标并折叠较早历史；运行中的会话会被拒绝。确定继续？'),
        {
          title: t('立即压缩上下文'),
          confirmLabel: t('压缩'),
          cancelLabel: t('取消'),
          danger: true,
        },
      )
      .then((ok) => {
        if (!ok) return;
        setCompacting(true);
        return api
          .context.contextCompact(props.threadId ?? '')
          .then((result) => {
            if (!result.ok) {
              toast(result.message, 'err');
              return;
            }
            toast(
              t('压缩已写入：折叠 {n} 条，下一次请求会使用新游标。', {
                n: result.compactedUpTo,
              }),
              'info',
            );
            refresh();
          })
          .catch((e: unknown) => toast(errorMessageOf(e), 'err'))
          .finally(() => setCompacting(false));
      });
  }, [api, compacting, dialog, props.sessionRunning, props.threadId, refresh, toast]);

  if (props.threadId === null || props.threadId === '') {
    return <EmptyState title={t('先选择一个会话，再查看上下文。')} />;
  }
  if (error !== null || (snapshot?.error !== undefined && snapshot.error !== '')) {
    const message = error ?? snapshot?.error ?? '';
    return (
      <Alert
        type="error"
        showIcon
        message={t('上下文报告读取失败：{msg}', { msg: message })}
        action={
          <Button size="small" onClick={() => { void refresh(); }}>
            {t('重试')}
          </Button>
        }
      />
    );
  }
  if (loading && snapshot === null) {
    return <Skeleton active title={false} paragraph={{ rows: 6 }} />;
  }
  if (snapshot === null) {
    return props.active ? (
      <Skeleton active title={false} paragraph={{ rows: 6 }} />
    ) : (
      <EmptyState title={t('暂无上下文数据。')} />
    );
  }
  // 快照非空时稳定引用也必非空。
  if (stable === null) {
    return <Skeleton active title={false} paragraph={{ rows: 6 }} />;
  }
  return (
    <div className="context-ledger">
      <ContextOverviewSection
        report={stable.report}
        updatedClock={updatedClock}
        handoffAvailable={stable.handoffAvailable}
        sessionLabel={props.sessionLabel}
        compacting={compacting}
        running={props.sessionRunning === true}
        onCompact={compactNow}
      />
      <div className="cl-grid">
        <ContextPolicySection
          kernel={stable.kernel}
          cache={stable.report.cache}
          onOpenSettings={props.onOpenSettings}
        />
        <ContextCompactionsSection compactions={stable.compactions} timeZone={timeZone} />
      </div>
      <ContextHandoffSection
        snapshot={stable}
        timeZone={timeZone}
        noteText={noteText}
        noteBusy={noteBusy}
        onNoteTextChange={setNoteText}
        onAddNote={addNote}
      />
    </div>
  );
}

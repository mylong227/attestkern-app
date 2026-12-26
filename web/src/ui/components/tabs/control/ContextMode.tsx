// 上下文模式（Context）：用量主卡 + 内核策略矩阵 + 压缩切点时间线 + 交接便签。
//
// 诚实语义不随版式改变：估算标「估算」；没有压缩写「尚未压缩」；审计未记录写
// 「未记录审计」而不是「全部通过」；缓存未上报不等于低于下限。
//
// 2026-12-26 视觉重设计（Context Ledger，仅设计稿落地）：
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
import { contextRowLabelOf } from '../../../models/KernelTextOverrides.ts';
import { contextFingerprintOf } from '../../../models/ContextFingerprint.ts';
import { useApp } from '../../../Context.ts';
import { icon } from '../../../kit/Icon.tsx';
import type {
  CompactionMarkLike,
  ContextCacheStat,
  ContextStudioSnapshotLike,
  ContextUsageReport,
  HandoffNoteLike,
  KernelContextViewLike,
} from '../../../../types/Models.ts';
import { EmptyState } from '../../../kit/EmptyState.tsx';
import { useContextStudio } from './UseContextStudio.ts';
import { CONTEXT_SOURCE } from '@attestkern/app-contracts';
import {
  CONTEXT_CAPACITY_WARN_PERCENT,
  ContextUsageView,
} from '../../../models/ContextUsageView.ts';
import {
  contextCategoryKeyOf,
  contextClockOf,
  contextCompactTokenText,
  contextDateTimeOf,
  contextIntegerText,
  contextPercentNumberText,
  contextPercentText,
  contextRatioPercentText,
  isCacheGuardBelowFloor,
  sortCompactionsNewestFirst,
  sortHandoffNewestFirst,
} from '../../../models/ContextStudioPresentation.ts';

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
 * 快照来源的展示文案（来源不是健康状态：实测 / 估算都用中性描边）。
 * @param source 快照来源。
 * @returns 徽标文案。
 */
function sourceLabelOf(source: ContextUsageReport['source']): string {
  if (source === CONTEXT_SOURCE.measured) return t('实测');
  if (source === CONTEXT_SOURCE.estimated) return t('估算');
  return t('无数据');
}

/**
 * 快照来源徽标的语义类：只有无数据用警示色，实测 / 估算都是中性来源元信息。
 * @param source 快照来源。
 * @returns className。
 */
function sourceTagClassOf(source: ContextUsageReport['source']): string {
  return source === CONTEXT_SOURCE.empty ? 'cl-tag cl-tag--warn' : 'cl-tag cl-tag--neutral';
}

/**
 * 内核上下文是否至少有一项开着（决定徽标是「按配置启用」还是「全部关闭」）。
 * @param kernel 内核上下文视图
 * @returns 是否有任一开关生效
 */
function kernelEnabled(kernel: KernelContextViewLike): boolean {
  const retrieval = kernel.retrievalContext;
  const policy = kernel.contextPolicy;
  return (
    retrieval.mode !== 'off' ||
    retrieval.rewriter !== 'off' ||
    retrieval.rerank !== 'off' ||
    kernel.semanticRecall.requested ||
    policy.shapersAggressive ||
    policy.compactionForce ||
    policy.cacheGuardFloor !== undefined
  );
}

/**
 * 内核上下文徽标语义：语义召回降档或缓存低于下限 = 警告（不是正常），有开关 = 成功，全关 = 中性。
 * @param kernel 内核上下文视图
 * @param cache 会话缓存统计（判断缓存守卫是否低于下限）
 * @returns 语义档
 */
function kernelStatusKind(kernel: KernelContextViewLike, cache: ContextCacheStat): 'ok' | 'warn' | 'neutral' {
  if (kernel.semanticRecall.degraded) return 'warn';
  if (isCacheGuardBelowFloor(kernel.contextPolicy.cacheGuardFloor, cache.hitRate)) return 'warn';
  return kernelEnabled(kernel) ? 'ok' : 'neutral';
}

/**
 * 内核上下文徽标文案（与 {@link kernelStatusKind} 同源，避免色与字互相矛盾）。
 * @param kernel 内核上下文视图
 * @param cache 会话缓存统计
 * @returns 徽标文案
 */
function kernelStatusLabel(kernel: KernelContextViewLike, cache: ContextCacheStat): string {
  if (kernel.semanticRecall.degraded) return t('降档运行');
  if (isCacheGuardBelowFloor(kernel.contextPolicy.cacheGuardFloor, cache.hitRate)) return t('缓存低于下限');
  return kernelEnabled(kernel) ? t('按配置启用') : t('全部关闭');
}

/**
 * 内核徽标语义档 → 标签的样式类。
 * @param kind 语义档
 * @returns className
 */
function statusTagClassOf(kind: 'ok' | 'warn' | 'neutral'): string {
  if (kind === 'warn') return 'cl-tag cl-tag--warn';
  if (kind === 'ok') return 'cl-tag cl-tag--ok';
  return 'cl-tag cl-tag--neutral';
}

/**
 * 布尔开关 → 「已启用 / 未启用」。
 * @param value 开关值
 * @returns 文案
 */
function onOffText(value: boolean): string {
  return value ? t('已启用') : t('未启用');
}

/**
 * 模型开关 → 「未启用 / 模型」。
 * @param mode 开关值
 * @returns 文案
 */
function modeText(mode: 'off' | 'model'): string {
  return mode === 'off' ? t('未启用') : t('模型');
}

/**
 * 语义召回一行：降档必须显式说出（不能读成「未启用」）。
 * @param recall 语义召回视图
 * @returns 文案
 */
function semanticRecallText(recall: KernelContextViewLike['semanticRecall']): string {
  if (recall.degraded) return t('已请求，嵌入不可用（BM25 降档）');
  if (recall.active) return t('启用（嵌入在位）');
  return t('未启用');
}

/**
 * 缓存守卫一行：未设下限 = 未启用；设了则带当前命中率（未上报显示「未上报」）。
 * 下限在内核契约里是 0–1 的比例，展示统一乘 100 并加百分号。
 * @param floor 命中率下限（0–1）
 * @param cache 会话缓存统计
 * @returns 文案
 */
function cacheGuardText(floor: number | undefined, cache: ContextCacheStat): string {
  if (floor === undefined) return t('未启用');
  const rate = cache.hitRate === undefined ? t('未上报') : contextPercentText(cache.hitRate);
  return t('命中率下限 {floor} · 当前 {rate}', { floor: contextRatioPercentText(floor), rate });
}

/** 「上下文用量」主卡的入参。 */
interface OverviewSectionProps {
  /** 用量报告（引用稳定：内容没变就是同一个对象）。 */
  readonly report: ContextUsageReport;
  /** 快照采集时间（用于卡片标题行的「更新于」）。 */
  readonly collectedAt: string;
  /** 当前会话名（空串不渲染）。 */
  readonly sessionLabel?: string | undefined;
  /** 立即压缩进行中。 */
  readonly compacting: boolean;
  /** 当前会话运行中（立即压缩禁用，并说明原因）。 */
  readonly running: boolean;
  /** 立即压缩（二次确认在回调内）。 */
  readonly onCompact: () => void;
}

/**
 * 「上下文用量」主卡：窗口利用率主条 + 六类图例 + 压缩动作。
 * 内容不变不重渲染（report 经指纹稳定化后才传入）。
 * @param props OverviewSectionProps
 * @returns 主卡节点
 */
const OverviewSection = React.memo(function OverviewSection(props: OverviewSectionProps): ReactElement {
  const { report, collectedAt, sessionLabel, compacting, running, onCompact } = props;
  const view = React.useMemo(() => new ContextUsageView(report), [report]);
  const warning = view.barPercent >= CONTEXT_CAPACITY_WARN_PERCENT;
  const hasUsage = !view.isEmpty;
  const rowsWithTokens = report.rows.filter((row) => row.tokens > 0);
  const usedText = contextIntegerText(report.usedTokens);
  const windowText = contextIntegerText(report.windowTokens);
  const remainingTokens = Math.max(0, report.windowTokens - report.usedTokens);
  const remainingPercent = Math.max(0, 100 - Math.min(100, Math.max(0, report.percent)));
  const clock = contextClockOf(collectedAt);
  const session = sessionLabel?.trim() ?? '';
  const rowsAria = report.rows
    .map((row) => `${contextRowLabelOf(String(row.key), row.label)} ${contextPercentText(row.percent)}`)
    .join(' · ');
  const trackAria = t('已用上下文 {used} / {limit} token，占窗口 {percent}。六类构成占已用：{rows}。', {
    used: usedText,
    limit: windowText,
    percent: contextPercentText(report.percent),
    rows: rowsAria,
  });
  const compactNote = running
    ? t('当前会话正在运行，结束本轮后才能压缩')
    : !hasUsage
      ? t('还没有可压缩的上下文')
      : t('仅对空闲会话生效 · 写回压缩游标，不是仅刷新显示');

  return (
    <section className="cl-card cl-overview" aria-labelledby="cl-overview-title">
      <header className="cl-card-head">
        <div className="cl-title-row">
          <h2 className="cl-card-title" id="cl-overview-title">{t('上下文用量')}</h2>
          {session === '' ? null : <span className="cl-inline-session" title={session}>{session}</span>}
        </div>
        <div className="cl-head-meta">
          <span className={sourceTagClassOf(report.source)}>{sourceLabelOf(report.source)}</span>
          {clock === '' ? null : (
            <span>{t('更新于 {time}', { time: clock })}</span>
          )}
        </div>
      </header>
      <div className="cl-overview-main">
        <div className="cl-capacity">
          <div className="cl-kicker">{t('已用上下文')}</div>
          <div className={`cl-figure${warning ? ' cl-figure--warn' : ''}`}>
            <strong>{contextPercentNumberText(report.percent)}</strong>
            <span className="cl-figure-unit">%</span>
          </div>
          <div className="cl-token-line">
            <strong>{usedText}</strong>{t(' / {total} token', { total: windowText })}
          </div>
          <div className="cl-remaining">
            {t('余量 {tokens} token（{percent}）', {
              tokens: contextIntegerText(remainingTokens),
              percent: contextPercentText(remainingPercent),
            })}
          </div>
        </div>
        <div className="cl-gauge">
          <div className="cl-gauge-head">
            <span className="cl-gauge-label">{t('上下文窗口 · {tokens} token', { tokens: windowText })}</span>
            <span className="cl-gauge-method">{t('按窗口占比')}</span>
          </div>
          <div className={`cl-track-wrap${warning ? ' cl-track-wrap--warn' : ''}`}>
            <div className="cl-track" role="img" aria-label={trackAria}>
              {hasUsage && rowsWithTokens.length > 0 && view.barPercent > 0 ? (
                <div className="cl-track-fill" style={{ width: `${String(view.barPercent)}%` }}>
                  {rowsWithTokens.map((row) => {
                    const label = contextRowLabelOf(String(row.key), row.label);
                    return (
                      <span
                        key={row.key}
                        className="cl-segment"
                        data-key={contextCategoryKeyOf(String(row.key))}
                        style={{ flexGrow: Math.max(row.tokens, 0) }}
                        title={`${label} ${contextIntegerText(row.tokens)} token (${contextPercentText(row.percent)})`}
                      />
                    );
                  })}
                </div>
              ) : null}
            </div>
            <div className="cl-threshold" style={{ left: `${String(CONTEXT_CAPACITY_WARN_PERCENT)}%` }}>
              <span>{t('预警线 {percent}%', { percent: CONTEXT_CAPACITY_WARN_PERCENT })}</span>
            </div>
          </div>
          <div className="cl-legend-block">
            <div className="cl-legend-head">
              <strong>{t('六类构成')}</strong>
              <span>{t('占已用 {tokens} token', { tokens: usedText })}</span>
            </div>
            {hasUsage ? (
              <div className="cl-legend">
                {report.rows.map((row) => (
                  <div className="cl-legend-item" key={row.key}>
                    <span className="cl-swatch" data-key={contextCategoryKeyOf(String(row.key))} aria-hidden="true" />
                    <span className="cl-legend-label">{contextRowLabelOf(String(row.key), row.label)}</span>
                    <span className="cl-legend-value">
                      <span className="cl-legend-pct">{contextPercentText(row.percent)}</span>
                      <span className="cl-legend-count">{contextCompactTokenText(row.tokens)}</span>
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="cl-legend-empty">{t('发送消息后开始计量')}</div>
            )}
          </div>
        </div>
      </div>
      {warning ? (
        <div className="cl-warning" role="status">
          {icon('alert', { size: 15 })}
          <span>
            <strong>{t('接近窗口上限。')}</strong>
            {' '}
            {t('建议先写一条交接便签，再压缩较早历史。')}
          </span>
        </div>
      ) : null}
      <footer className="cl-overview-foot">
        <div className="cl-compact-note">
          <span>{compactNote}</span>
        </div>
        <button
          type="button"
          className={`cl-btn${warning ? ' cl-btn--primary' : ''}`}
          disabled={compacting || running || !hasUsage}
          aria-busy={compacting ? true : undefined}
          onClick={onCompact}
        >
          {compacting ? <span className="cl-spinner" aria-hidden="true" /> : icon('archive', { size: 14 })}
          <span>{compacting ? t('压缩中…') : t('立即压缩')}</span>
        </button>
      </footer>
    </section>
  );
});

/** 「内核上下文策略」分区的入参。 */
interface KernelPolicySectionProps {
  /** 内核上下文策略视图。 */
  readonly kernel: KernelContextViewLike;
  /** 会话缓存统计（缓存守卫行的命中率）。 */
  readonly cache: ContextCacheStat;
  /** 打开「设置 → 运行时」入口；缺省时设置链接不可用。 */
  readonly onOpenSettings?: (() => void) | undefined;
}

/**
 * 「内核上下文策略」分区：两列项目—生效值矩阵；降档行与低于下限的缓存守卫显式标出。
 * 内容不变不重渲染。
 * @param props KernelPolicySectionProps
 * @returns 分区节点
 */
const KernelPolicySection = React.memo(function KernelPolicySection(
  props: KernelPolicySectionProps,
): ReactElement {
  const { kernel, cache, onOpenSettings } = props;
  const retrieval = kernel.retrievalContext;
  const policy = kernel.contextPolicy;
  const semantic = kernel.semanticRecall;
  const snippets = retrieval.maxSnippets === undefined ? t('内核默认') : String(retrieval.maxSnippets);
  const tokens = retrieval.maxTokens === undefined ? t('内核默认') : String(retrieval.maxTokens);
  const belowFloor = isCacheGuardBelowFloor(policy.cacheGuardFloor, cache.hitRate);
  const kind = kernelStatusKind(kernel, cache);
  const label = kernelStatusLabel(kernel, cache);

  return (
    <section className="cl-card cl-policy" aria-labelledby="cl-policy-title">
      <header className="cl-card-head">
        <div className="cl-title-row">
          <h2 className="cl-card-title" id="cl-policy-title">{t('内核上下文策略')}</h2>
        </div>
        <span className={statusTagClassOf(kind)}>{label}</span>
      </header>
      <div className="cl-policy-list">
        <div className="cl-policy-row">
          <span className="cl-policy-label">{t('检索供给')}</span>
          <span className="cl-policy-value">
            {retrieval.mode === 'off' ? (
              <span className="cl-policy-value--off">{t('未启用')}</span>
            ) : (
              <>
                <strong>BM25</strong>
                <span className="cl-sep"> · </span>
                <span>{t('单步 ≤{n} 条 / ≤{k} token', { n: snippets, k: tokens })}</span>
              </>
            )}
          </span>
        </div>
        <div className="cl-policy-row">
          <span className="cl-policy-label">{t('查询改写 / 精排')}</span>
          <span className="cl-policy-value">
            <span className={retrieval.rewriter === 'off' ? 'cl-is-off' : undefined}>
              {t('改写 {mode}', { mode: modeText(retrieval.rewriter) })}
            </span>
            <span className="cl-sep"> · </span>
            <span className={retrieval.rerank === 'off' ? 'cl-is-off' : undefined}>
              {t('精排 {mode}', { mode: modeText(retrieval.rerank) })}
            </span>
          </span>
        </div>
        <div className={`cl-policy-row${semantic.degraded ? ' cl-policy-row--warn' : ''}`}>
          <span className="cl-policy-label">{t('语义召回')}</span>
          <span className={`cl-policy-value${semantic.degraded ? ' cl-policy-value--warn' : ''}`}>
            {semantic.degraded ? icon('alert', { size: 13 }) : null}
            <span>{semanticRecallText(semantic)}</span>
          </span>
        </div>
        <div className="cl-policy-row">
          <span className="cl-policy-label">{t('降档阶梯')}</span>
          <span className="cl-policy-value">
            <span className={policy.shapersAggressive ? undefined : 'cl-is-off'}>
              {t('激进裁剪 {mode}', { mode: onOffText(policy.shapersAggressive) })}
            </span>
            <span className="cl-sep"> · </span>
            <span className={policy.compactionForce ? undefined : 'cl-is-off'}>
              {t('强制压缩 {mode}', { mode: onOffText(policy.compactionForce) })}
            </span>
          </span>
        </div>
        <div className="cl-policy-row">
          <span className="cl-policy-label">{t('缓存守卫')}</span>
          <span className="cl-policy-value">
            <span>{cacheGuardText(policy.cacheGuardFloor, cache)}</span>
            {belowFloor ? <span className="cl-policy-flag">{t('低于下限')}</span> : null}
          </span>
        </div>
      </div>
      <footer className="cl-policy-foot">
        <span>{t('内核生效值')}</span>
        <button
          type="button"
          className="cl-link"
          disabled={onOpenSettings === undefined}
          onClick={onOpenSettings}
        >
          {t('设置 → 运行时 → 上下文与检索')}
          {icon('external-link', { size: 12 })}
        </button>
      </footer>
    </section>
  );
});

/** 「压缩切点」分区的入参。 */
interface CompactionsSectionProps {
  /** 压缩记录（服务端时间升序）。 */
  readonly compactions: readonly CompactionMarkLike[];
}

/**
 * 折叠项标题的入参。
 */
interface CompactionBodyProps {
  readonly mark: CompactionMarkLike;
}

/**
 * 压缩审计徽标语义：无证据 = 警告（不是通过）；有证据按 `ok` 分通过 / 有缺失。
 * @param mark 压缩记录
 * @returns 语义档
 */
function auditStatusKind(mark: CompactionMarkLike): 'ok' | 'warn' {
  if (mark.audit === undefined) return 'warn';
  return mark.audit.ok ? 'ok' : 'warn';
}

/**
 * 压缩审计徽标文案（与 {@link auditStatusKind} 同源）。
 * @param mark 压缩记录
 * @returns 文案
 */
function auditStatusText(mark: CompactionMarkLike): string {
  if (mark.audit === undefined) return t('未记录审计');
  return mark.audit.ok ? t('审计通过') : t('审计有缺失');
}

/**
 * 一条压缩记录的展开体：先摘要，再审计核对，最后是指纹与触发信号。
 * @param props 压缩记录
 * @returns 展开体节点
 */
function CompactionBody(props: CompactionBodyProps): ReactElement {
  const { mark } = props;
  return (
    <div className="cl-compaction-body">
      <div className="cl-summary">
        <span className="cl-summary-label">{t('压缩摘要')}</span>
        <p className="cl-summary-text">{mark.summary}</p>
      </div>
      {mark.audit === undefined ? null : (
        <div className="cl-audit">
          {mark.audit.missing.length === 0 ? (
            <div className="cl-audit-ok">
              {icon('check', { size: 13 })}
              <span>{t('关键状态全部在场。')}</span>
            </div>
          ) : null}
          <div className="cl-audit-detail">
            {t('审计核对：{files} 个文件 / {commands} 条命令 / {todos} 项待办', {
              files: String(mark.audit.checked.editedFiles),
              commands: String(mark.audit.checked.commands),
              todos: String(mark.audit.checked.openTodos),
            })}
          </div>
          {mark.audit.missing.length === 0 ? null : (
            <ul className="cl-audit-missing">
              {mark.audit.missing.map((item) => <li key={item}>{item}</li>)}
            </ul>
          )}
        </div>
      )}
      {mark.signals === undefined ? null : (
        <div className="cl-signals">
          {t(
            '触发信号：预算 {ratio} · 轮数 {turns} · 工具占比 {share} · 重复率 {rep}；组合规则{combined}',
            {
              ratio: String(mark.signals.budgetRatio),
              turns: String(mark.signals.turns),
              share: String(mark.signals.toolResultShare),
              rep: String(mark.signals.repetitionRate),
              combined: mark.signals.combinedWouldTrigger ? t('建议触发') : t('不建议触发'),
            },
          )}
        </div>
      )}
      <div className="cl-hash">
        <span>{t('前缀指纹')}</span>
        <code>{mark.headHash}</code>
      </div>
    </div>
  );
}

/**
 * 「压缩切点」分区：最新在上的时间线；整行按钮展开摘要与审计证据。
 * 内容不变不重渲染；展开态是组件本地 UI 状态，不写回快照。
 * @param props CompactionsSectionProps
 * @returns 分区节点
 */
const CompactionsSection = React.memo(function CompactionsSection(
  props: CompactionsSectionProps,
): ReactElement {
  const { compactions } = props;
  const ordered = React.useMemo(() => sortCompactionsNewestFirst(compactions), [compactions]);
  const [openKey, setOpenKey] = React.useState<string | null>(null);
  const idPrefix = React.useId();

  return (
    <section className="cl-card cl-cuts" aria-labelledby="cl-cuts-title">
      <header className="cl-card-head">
        <div className="cl-title-row">
          <h2 className="cl-card-title" id="cl-cuts-title">{t('压缩切点')}</h2>
        </div>
        <span className="cl-head-count">{t('{n} 次记录', { n: ordered.length })}</span>
      </header>
      {ordered.length === 0 ? (
        <div className="cl-timeline-empty">
          <span>
            {t('尚未压缩。当会话接近窗口预算时，内核会把较早历史折叠为摘要，切点会出现在这里。')}
          </span>
        </div>
      ) : (
        <>
          <ol className="cl-timeline">
            {ordered.map((mark, index) => {
              const markKey = `${mark.at}-${mark.headHash}`;
              const open = openKey === markKey;
              const bodyId = `${idPrefix}-cut-${String(index)}`;
              const when = contextDateTimeOf(mark.at);
              return (
                <li className="cl-cut" key={markKey}>
                  <button
                    type="button"
                    className="cl-cut-trigger"
                    aria-expanded={open}
                    aria-controls={open ? bodyId : undefined}
                    onClick={() => {
                      setOpenKey(open ? null : markKey);
                    }}
                  >
                    <span className="cl-cut-rail" aria-hidden="true"><span className="cl-cut-dot" /></span>
                    <span className="cl-cut-main">
                      <span className="cl-cut-line1">
                        <span className="cl-cut-title">{t('第 {n} 轮后', { n: mark.turnIndex + 1 })}</span>
                        <span className={auditStatusKind(mark) === 'ok' ? 'cl-tag cl-tag--ok' : 'cl-tag cl-tag--warn'}>
                          {auditStatusText(mark)}
                        </span>
                      </span>
                      <span className="cl-cut-line2">
                        {when === '' ? null : <span>{when}</span>}
                        {when === '' ? null : <span className="cl-sep"> · </span>}
                        <span className="cl-fold">{t('折叠 {n} 条', { n: mark.compactedUpTo })}</span>
                      </span>
                    </span>
                    {icon('chevron-down', { size: 15, className: 'cl-cut-chev' })}
                  </button>
                  {open ? (
                    <div className="cl-cut-expanded" id={bodyId}>
                      <CompactionBody mark={mark} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
          <div className="cl-cuts-foot">{t('展开查看压缩摘要、触发信号与审计证据')}</div>
        </>
      )}
    </section>
  );
});

/** 「交接便签」分区的入参。 */
interface HandoffSectionProps {
  /** 快照（handoff / handoffAvailable 从这里取）。 */
  readonly snapshot: ContextStudioSnapshotLike;
  /** 便签输入内容。 */
  readonly noteText: string;
  /** 便签写入进行中。 */
  readonly noteBusy: boolean;
  /** 输入变化。 */
  readonly onNoteTextChange: (value: string) => void;
  /** 追加便签。 */
  readonly onAddNote: () => void;
}

/**
 * 「交接便签」分区：左列先读已有便签（最新在上），右列再写新便签；窄屏先列后写。
 * 内容不变不重渲染。
 * @param props HandoffSectionProps
 * @returns 分区节点
 */
const HandoffSection = React.memo(function HandoffSection(props: HandoffSectionProps): ReactElement {
  const { snapshot, noteText, noteBusy, onNoteTextChange, onAddNote } = props;
  const notes: readonly HandoffNoteLike[] = React.useMemo(
    () => sortHandoffNewestFirst(snapshot.handoff),
    [snapshot.handoff],
  );
  const inputId = React.useId();
  const canSubmit = noteText.trim() !== '' && !noteBusy;

  return (
    <section className="cl-card cl-handoff" aria-labelledby="cl-handoff-title">
      <header className="cl-card-head">
        <div className="cl-title-row">
          <h2 className="cl-card-title" id="cl-handoff-title">{t('交接便签')}</h2>
          <span className="cl-head-count">{t('{n} 条', { n: notes.length })}</span>
        </div>
        <span className="cl-head-count">{t('工作区级')}</span>
      </header>
      {snapshot.handoffAvailable ? (
        <>
          <p className="cl-desc">{t('压缩摘要会自动带上最新一条，重置后仍能恢复「做到哪、下一步」。')}</p>
          <div className="cl-handoff-split">
            <div className="cl-notes">
              <div className="cl-subhead">
                <strong>{t('最近的便签')}</strong>
                <span>{t('新 → 旧')}</span>
              </div>
              {notes.length === 0 ? (
                <div className="cl-notes-empty">
                  {t('还没有交接便签。写下「做到哪、下一步」，下一次压缩会自动带上。')}
                </div>
              ) : (
                notes.map((note, index) => {
                  const when = contextDateTimeOf(note.createdAt);
                  return (
                    <article className="cl-note" key={note.id}>
                      <div className="cl-note-meta">
                        {index === 0 ? <span className="cl-note-fresh">{t('最新')}</span> : null}
                        {when === '' ? null : <time dateTime={note.createdAt}>{when}</time>}
                        {note.tags.length === 0 ? null : (
                          <span className="cl-note-tags">
                            {note.tags.map((tag) => (
                              <span className="cl-tag cl-tag--plain" key={tag}>{tag}</span>
                            ))}
                          </span>
                        )}
                      </div>
                      <p className="cl-note-text">{note.text}</p>
                    </article>
                  );
                })
              )}
            </div>
            <div className="cl-compose">
              <label className="cl-field-label" htmlFor={inputId}>{t('写一条交接便签')}</label>
              <textarea
                className="cl-textarea"
                id={inputId}
                rows={3}
                maxLength={2000}
                value={noteText}
                placeholder={t('例：已完成 A；下一步 B；约束：不要改 C。')}
                onChange={(event) => onNoteTextChange(event.target.value)}
              />
              <div className="cl-compose-foot">
                <span className="cl-char-count">{`${String(noteText.length)} / 2000`}</span>
                <button
                  type="button"
                  className="cl-btn cl-btn--primary"
                  disabled={!canSubmit}
                  aria-busy={noteBusy ? true : undefined}
                  onClick={onAddNote}
                >
                  {noteBusy ? <span className="cl-spinner" aria-hidden="true" /> : icon('pencil', { size: 13 })}
                  <span>{noteBusy ? t('写入中…') : t('写入便签')}</span>
                </button>
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="cl-handoff-unavailable">
          <span>{t('当前运行方式未提供交接便签，因此暂无记录。')}</span>
        </div>
      )}
    </section>
  );
});

/** 上下文模式：用量主卡 / 内核上下文策略 / 压缩切点 / 交接便签。 */
export function ContextMode(props: ContextModeProps): ReactElement {
  const { snapshot, loading, error, refresh } = useContextStudio(props.threadId, props.active);
  const { api, dialog, toast } = useApp();
  const [noteText, setNoteText] = React.useState('');
  const [noteBusy, setNoteBusy] = React.useState(false);
  const [compacting, setCompacting] = React.useState(false);

  // S-2 内容指纹稳定化：内容没变 ⇒ 复用上一次的快照引用（memo 分区据此跳过重渲染）。
  // 指纹只覆盖面板渲染的字段（见 ContextFingerprint.ts 头注）。
  const fingerprint = React.useMemo(
    () => (snapshot === null ? '' : contextFingerprintOf(snapshot)),
    [snapshot],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 依赖是内容指纹而非引用
  const stable = React.useMemo(() => snapshot, [fingerprint]);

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
  // 指纹非空 ⇔ 快照非空（ContextFingerprint 的口径），此处 stable 必已就位。
  if (stable === null) {
    return <Skeleton active title={false} paragraph={{ rows: 6 }} />;
  }
  return (
    <div className="context-ledger">
      <OverviewSection
        report={stable.report}
        collectedAt={stable.collectedAt}
        sessionLabel={props.sessionLabel}
        compacting={compacting}
        running={props.sessionRunning === true}
        onCompact={compactNow}
      />
      <div className="cl-grid">
        <KernelPolicySection
          kernel={stable.kernel}
          cache={stable.report.cache}
          onOpenSettings={props.onOpenSettings}
        />
        <CompactionsSection compactions={stable.compactions} />
      </div>
      <HandoffSection
        snapshot={stable}
        noteText={noteText}
        noteBusy={noteBusy}
        onNoteTextChange={setNoteText}
        onAddNote={addNote}
      />
    </div>
  );
}

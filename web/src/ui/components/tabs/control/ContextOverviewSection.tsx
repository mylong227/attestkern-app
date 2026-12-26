// 「上下文用量」主卡：窗口利用率主条 + 六类图例 + 压缩动作。
// 内容不变不重渲染（report 经内容指纹稳定化后才传入）；updatedClock 只精确到分钟，跨分钟才换 prop。

import * as React from 'react';
import type { ReactElement } from 'react';
import { CONTEXT_SOURCE } from '@attestkern/app-contracts';
import { t } from '../../../i18n/I18n.ts';
import { contextRowLabelOf } from '../../../models/KernelTextOverrides.ts';
import { icon } from '../../../kit/Icon.tsx';
import {
  CONTEXT_CAPACITY_WARN_PERCENT,
  ContextUsageView,
} from '../../../models/ContextUsageView.ts';
import {
  contextCategoryKeyOf,
  contextCompactTokenText,
  contextIntegerText,
  contextPercentNumberText,
  contextPercentText,
} from '../../../models/ContextStudioPresentation.ts';
import type { ContextUsageReport } from '../../../../types/Models.ts';

/** 「上下文用量」主卡的入参。 */
interface ContextOverviewSectionProps {
  /** 用量报告（引用稳定：内容没变就是同一个对象）。 */
  readonly report: ContextUsageReport;
  /** 本地化到分钟的「更新于」时分（由当前快照的 collectedAt 现算，不来自冻结的 stable 快照）。 */
  readonly updatedClock: string;
  /** 当前运行方式是否提供交接便签（决定高占用提示是否建议先写便签）。 */
  readonly handoffAvailable: boolean;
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
 * 「上下文用量」主卡：窗口利用率主条 + 六类图例 + 压缩动作。
 * @param props ContextOverviewSectionProps
 * @returns 主卡节点
 */
export const ContextOverviewSection = React.memo(function ContextOverviewSection(
  props: ContextOverviewSectionProps,
): ReactElement {
  const { report, updatedClock, handoffAvailable, sessionLabel, compacting, running, onCompact } = props;
  const view = React.useMemo(() => new ContextUsageView(report), [report]);
  const warning = view.barPercent >= CONTEXT_CAPACITY_WARN_PERCENT;
  const hasUsage = !view.isEmpty;
  const rowsWithTokens = report.rows.filter((row) => row.tokens > 0);
  const usedText = contextIntegerText(report.usedTokens);
  const windowText = contextIntegerText(report.windowTokens);
  const remainingTokens = Math.max(0, report.windowTokens - report.usedTokens);
  const remainingPercent = Math.max(0, 100 - Math.min(100, Math.max(0, report.percent)));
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
  const warningHint = handoffAvailable
    ? t('建议先写一条交接便签，再压缩较早历史。')
    : t('建议压缩较早历史，为后续对话留出余量。');

  return (
    <section className="cl-card cl-overview" aria-labelledby="cl-overview-title">
      <header className="cl-card-head">
        <div className="cl-title-row">
          <h2 className="cl-card-title" id="cl-overview-title">{t('上下文用量')}</h2>
          {session === '' ? null : <span className="cl-inline-session" title={session}>{session}</span>}
        </div>
        <div className="cl-head-meta">
          <span className={sourceTagClassOf(report.source)}>{sourceLabelOf(report.source)}</span>
          {updatedClock === '' ? null : (
            <span>{t('更新于 {time}', { time: updatedClock })}</span>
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
            {warningHint}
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

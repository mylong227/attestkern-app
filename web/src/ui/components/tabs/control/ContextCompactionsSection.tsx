// 「压缩切点」分区：最新在上的时间线；整行按钮展开摘要、审计核对与技术证据。
// 内容不变不重渲染；展开态是组件本地 UI 状态，不写回快照。

import * as React from 'react';
import type { ReactElement } from 'react';
import { t } from '../../../i18n/I18n.ts';
import { icon } from '../../../kit/Icon.tsx';
import {
  contextDateTimeOf,
  sortCompactionsNewestFirst,
} from '../../../models/ContextStudioPresentation.ts';
import type { CompactionMarkLike } from '../../../../types/Models.ts';

/** 「压缩切点」分区的入参。 */
interface ContextCompactionsSectionProps {
  /** 压缩记录（服务端时间升序；渲染前按时间倒序，最新在上）。 */
  readonly compactions: readonly CompactionMarkLike[];
  /** 当前 IANA 时区；时区变化时作为 prop 变化，触发已有切点日期重算。 */
  readonly timeZone: string;
}

/** 折叠项展开体的入参。 */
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
 * 「压缩切点」分区：时间线倒序、审计徽标、整行可展开证据。
 * @param props ContextCompactionsSectionProps
 * @returns 分区节点
 */
export const ContextCompactionsSection = React.memo(function ContextCompactionsSection(
  props: ContextCompactionsSectionProps,
): ReactElement {
  const { compactions, timeZone } = props;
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
              const when = contextDateTimeOf(mark.at, timeZone);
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

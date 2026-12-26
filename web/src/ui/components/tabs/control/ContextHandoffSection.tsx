// 「交接便签」分区：左列先读已有便签（最新在上），右列再写新便签；窄屏先列后写。
// 内容不变不重渲染（snapshot / noteText / noteBusy / 回调引用稳定才跳过）。

import * as React from 'react';
import type { ReactElement } from 'react';
import { t } from '../../../i18n/I18n.ts';
import { icon } from '../../../kit/Icon.tsx';
import {
  contextDateTimeOf,
  sortHandoffNewestFirst,
} from '../../../models/ContextStudioPresentation.ts';
import type { ContextStudioSnapshotLike, HandoffNoteLike } from '../../../../types/Models.ts';

/** 「交接便签」分区的入参。 */
interface ContextHandoffSectionProps {
  /** 快照（handoff / handoffAvailable 从这里取）。 */
  readonly snapshot: ContextStudioSnapshotLike;
  /** 当前 IANA 时区；时区变化时作为 prop 变化，触发已有便签日期重算。 */
  readonly timeZone: string;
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
 * @param props ContextHandoffSectionProps
 * @returns 分区节点
 */
export const ContextHandoffSection = React.memo(function ContextHandoffSection(
  props: ContextHandoffSectionProps,
): ReactElement {
  const { snapshot, timeZone, noteText, noteBusy, onNoteTextChange, onAddNote } = props;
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
                  const when = contextDateTimeOf(note.createdAt, timeZone);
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

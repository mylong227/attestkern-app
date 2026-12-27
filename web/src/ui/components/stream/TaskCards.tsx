// 即时任务卡 + 任务内错误块（设计 §4.3 / §6.1 / §6.2）。
//
// 即时任务卡：提交点击同步出现（早于任何 RPC 返回），服务端 user 事件到达后由真实事件接管。
// 错误块：可读原因 + 可展开技术详情 + 真实可执行的下一步（重试 / 刷新状态 / 查看证据 / 编辑）。

import type { ReactElement } from 'react';
import { t } from '../../i18n/I18n.ts';
import { PENDING_PHASE } from '../../models/TaskState.ts';
import type { PendingPrompt, TaskFailure } from '../../Shared.ts';

/** 即时任务卡入参。 */
export interface PendingTaskCardProps {
  readonly pending: PendingPrompt;
  /** 轮次序号（第 n 轮）。 */
  readonly round: number;
}

/**
 * 即时任务卡：原话 + 附件 + 状态（准备中 / 未开始 · 发送失败）。
 * @param props 组件入参
 * @returns 任务卡节点
 */
export function PendingTaskCard(props: PendingTaskCardProps): ReactElement {
  const { pending, round } = props;
  const failed = pending.phase === PENDING_PHASE.FAILED;
  return (
    <article className={'taskcard taskcard--pending' + (failed ? ' is-failed' : '')} aria-busy={failed ? 'false' : 'true'}>
      <div className="taskcard-head">
        <span className="taskcard-round">{t('第 {n} 轮', { n: round })}</span>
        <span className={'taskcard-state' + (failed ? ' is-fail' : '')}>
          {failed ? t('未开始 · 发送失败') : t('准备中')}
        </span>
        {failed ? null : <span className="taskcard-pending-dots" aria-hidden="true">…</span>}
      </div>
      <div className="taskcard-text" spellCheck="false">
        {pending.text}
      </div>
      {pending.images > 0 || pending.files.length > 0 ? (
        <div className="taskcard-atts">
          {pending.images > 0 ? <span className="taskcard-att">{t('{n} 张图片', { n: pending.images })}</span> : null}
          {pending.files.map((name, i) => (
            // key 带 index：同名附件（不同路径、同文件名）不撞 React key。
            <span key={name + '#' + String(i)} className="taskcard-att">{name}</span>
          ))}
        </div>
      ) : null}
    </article>
  );
}

/** 错误块入参。 */
export interface TaskFailureBlockProps {
  readonly failure: TaskFailure;
  /** 重试：尚无 operationId 复用原 start 幂等键；已受理走 operations.retry(id)。 */
  readonly onRetry?: (() => void) | undefined;
  /** 刷新状态（结果未知路径；只读取最新快照，不承诺能收敛终态）。 */
  readonly onRefresh?: (() => void) | undefined;
  /** 编辑后重发：把原提交放回输入框，由用户确认后再发。 */
  readonly onEdit?: (() => void) | undefined;
  /** 查看证据（跳到证据视图）。 */
  readonly onViewEvidence?: (() => void) | undefined;
}

/**
 * 任务内错误块：可读原因 + 可展开技术详情 + 下一步动作。
 * @param props 组件入参
 * @returns 错误块节点
 */
export function TaskFailureBlock(props: TaskFailureBlockProps): ReactElement {
  const { failure } = props;
  const unknown = failure.unknown === true;
  const showRetry = !unknown && failure.retryable && props.onRetry !== undefined;
  const label = failure.scope === 'submit' ? t('重试发送') : t('重试本轮');
  return (
    <div className="task-failure" role="alert">
      <div className="task-failure-msg">{failure.message}</div>
      {failure.detail === undefined || failure.detail === '' || failure.detail === failure.message ? null : (
        <details className="task-failure-detail">
          <summary>{t('技术详情')}</summary>
          <pre>{failure.detail}</pre>
        </details>
      )}
      <div className="task-failure-actions">
        {unknown && props.onRefresh !== undefined ? (
          <button type="button" className="task-failure-btn primary" onClick={props.onRefresh}>
            {t('刷新状态')}
          </button>
        ) : null}
        {showRetry ? (
          <button type="button" className="task-failure-btn primary" onClick={props.onRetry}>
            {label}
          </button>
        ) : null}
        {props.onEdit !== undefined ? (
          <button type="button" className="task-failure-btn" onClick={props.onEdit}>
            {t('编辑后重发')}
          </button>
        ) : null}
        {props.onViewEvidence !== undefined ? (
          <button type="button" className="task-failure-btn" onClick={props.onViewEvidence}>
            {t('查看证据')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** 历史读取失败错误块入参。 */
export interface LoadErrorBannerProps {
  readonly message: string;
  readonly onRetry?: (() => void) | undefined;
}

/**
 * 历史读取失败错误块：不清空已有内容，给出原因与重试入口。
 * @param props 组件入参
 * @returns 错误块节点
 */
export function LoadErrorBanner(props: LoadErrorBannerProps): ReactElement {
  return (
    <div className="task-failure task-failure--load" role="alert">
      <div className="task-failure-msg">{t('读取任务历史失败：{msg}', { msg: props.message })}</div>
      {props.onRetry === undefined ? null : (
        <div className="task-failure-actions">
          <button type="button" className="task-failure-btn primary" onClick={props.onRetry}>
            {t('重试')}
          </button>
        </div>
      )}
    </div>
  );
}

/** 收束事实行入参（设计 §5.4：只在有事实时出现，不生成建议、不猜测）。 */
export interface ClosureFactsRowProps {
  /** 本任务失败步骤数（0 不显示）。 */
  readonly failures: number;
  /** 未提交文件数（null 表示尚未读到，不显示；0 视为无变更不显示）。 */
  readonly changesCount: number | null;
  /** 展开过程并定位到失败组。 */
  readonly onOpenFailures: () => void;
  /** 打开工作区变更（右旁注 / 全部变更面板）。 */
  readonly onOpenChanges?: (() => void) | undefined;
}

/**
 * 收束事实行：结果下方的一条低噪声事实入口（失败步骤 / 工作区变更）。
 * 无失败且无变更时不渲染任何东西；上下文 / 成本等累计只在旁注，不放在这里。
 * @param props 组件入参
 * @returns 事实行节点或 null
 */
export function ClosureFactsRow(props: ClosureFactsRowProps): ReactElement | null {
  const hasFailures = props.failures > 0;
  const changesCount = props.changesCount ?? 0;
  if (!hasFailures && changesCount <= 0) return null;
  return (
    <div className="stream-facts" role="status">
      {hasFailures ? (
        <button
          type="button"
          className="stream-fact stream-fact--fail"
          onClick={props.onOpenFailures}
          aria-label={t('仍有 {n} 个步骤失败，展开过程查看', { n: props.failures })}
          title={t('展开过程，定位失败步骤')}
        >
          {t('仍有 {n} 个步骤失败', { n: props.failures })}
        </button>
      ) : null}
      {changesCount > 0 && props.onOpenChanges !== undefined ? (
        <button
          type="button"
          className="stream-fact"
          onClick={props.onOpenChanges}
          aria-label={t('工作区有 {n} 个未提交文件，查看工作区变更', { n: changesCount })}
          title={t('查看工作区变更')}
        >
          {t('工作区有 {n} 个未提交文件', { n: changesCount })}
        </button>
      ) : null}
    </div>
  );
}

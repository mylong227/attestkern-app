// 右侧检查栏：当前选中交付单的「下一步 / 预算 / 远端」，未选中时给工作区事实。
//
// 口径：检查栏只读——不放会改变状态的主按钮（那些按钮留在交付详情正文），避免在窄栏里
// 误触启动/验收。

import { ORDER_STATUS, STATUS } from '@attestkern/app-contracts';
import * as React from 'react';
import type { CollaborationAccount } from '@attestkern/app-contracts/delivery/CollaborationAccount.ts';
import type { CollaborationOrder } from '@attestkern/app-contracts/delivery/CollaborationOrder.ts';
import type { CollaborationPullRequest } from '@attestkern/app-contracts/delivery/CollaborationPullRequest.ts';
import type { CollaborationRepository } from '@attestkern/app-contracts/delivery/CollaborationRepository.ts';
import { t } from '../../i18n/i18n.ts';
import { StatusPill } from './CollabPrimitives.tsx';

/** 检查栏属性。 */
export interface CollabInspectorProps {
  readonly order: CollaborationOrder | undefined;
  readonly repositories: readonly CollaborationRepository[];
  readonly accounts: readonly CollaborationAccount[];
  readonly pullRequests: readonly CollaborationPullRequest[];
  readonly statusLabel: (value: string) => string;
  readonly money: (micros: number) => string;
}

/** 交付单当前该做什么（与概览表同源口径）。 */
function nextAction(order: CollaborationOrder): string {
  switch (order.status) {
    case ORDER_STATUS.awaitingAcceptance:
      return t('核对当前候选，再进行人工验收。');
    case ORDER_STATUS.accepted:
      return t('远端 PR 与合并继续单独跟踪。');
    case ORDER_STATUS.needsAttention:
      return t('查看失败证据，核对是否返修。');
    case ORDER_STATUS.running:
      return t('按计划执行，保留实际证据。');
    default:
      return t('确认范围、预算和计划后开始。');
  }
}

/**
 * 检查栏。
 * @param props 见 CollabInspectorProps
 * @returns 右侧只读栏
 */
export function CollabInspector({
  order,
  repositories,
  accounts,
  pullRequests,
  statusLabel,
  money,
}: CollabInspectorProps): React.ReactElement {
  if (order === undefined) {
    const active = repositories.filter((repository) => repository.active).length;
    return (
      <aside className="collab-inspector">
        <h3>{t('本地交付工作站')}</h3>
        <p className="collab-note">{t('当前版本只在本地或团队指定工作站执行。')}</p>
        <hr />
        <h4>{t('工作区')}</h4>
        <dl className="collab-facts">
          <div>
            <dt>{t('活跃仓库')}</dt>
            <dd>{active}</dd>
          </div>
          <div>
            <dt>{t('执行名额')}</dt>
            <dd>3</dd>
          </div>
          <div>
            <dt>{t('检查名额')}</dt>
            <dd>1</dd>
          </div>
          <div>
            <dt>{t('每单任务上限')}</dt>
            <dd>5</dd>
          </div>
        </dl>
        <hr />
        <p className="collab-note">{t('验收不等于合并，创建 PR 不附带合并权。')}</p>
      </aside>
    );
  }

  const account = accounts.find(
    (item) => item.scope === 'order' && item.ownerId === (order.parentId ?? order.id),
  );
  const used = account === undefined ? 0 : account.spentMicros + account.reservedMicros;
  const ratio =
    account === undefined || account.limitMicros <= 0
      ? 0
      : Math.min(1, used / account.limitMicros);
  const merged = pullRequests.some(
    (pull) => pull.orderId === order.id && pull.status === STATUS.merged,
  );

  return (
    <aside className="collab-inspector">
      <div className="collab-inspector-head">
        <h3>{order.goal}</h3>
        <StatusPill value={order.status} label={statusLabel(order.status)} />
      </div>
      <p className="collab-note">{order.error ?? nextAction(order)}</p>
      <hr />
      <h4>{t('任务')}</h4>
      <dl className="collab-facts">
        <div>
          <dt>{t('已完成')}</dt>
          <dd>
            {order.tasks.filter((task) => task.status === STATUS.ready).length} / {order.tasks.length}
          </dd>
        </div>
        <div>
          <dt>{t('仓库')}</dt>
          <dd>{new Set(order.tasks.map((task) => task.repositoryId)).size}</dd>
        </div>
        <div>
          <dt>{t('远端')}</dt>
          <dd>{merged ? t('已合并') : t('单独跟踪')}</dd>
        </div>
      </dl>
      <hr />
      <h4>{t('本次预算')}</h4>
      {account === undefined ? (
        <p className="collab-muted">{t('首笔付费步骤后才创建本单账户。')}</p>
      ) : (
        <div className="collab-budget">
          <div className="collab-budget-value">
            <strong>{money(Math.max(0, account.limitMicros - used))}</strong>
            <small>{t('可用')}</small>
          </div>
          <span className="collab-progress-bar is-tall">
            <i style={{ width: `${String(ratio * 100)}%` }} />
          </span>
          <dl className="collab-facts">
            <div>
              <dt>{t('已确认')}</dt>
              <dd>{money(account.spentMicros)}</dd>
            </div>
            <div>
              <dt>{t('预留')}</dt>
              <dd>{money(account.reservedMicros)}</dd>
            </div>
            <div>
              <dt>{t('上限')}</dt>
              <dd>{money(account.limitMicros)}</dd>
            </div>
          </dl>
        </div>
      )}
      <hr />
      <h4>{t('远端操作')}</h4>
      <p className="collab-note">{t('验收不等于合并，创建 PR 不附带合并权。')}</p>
    </aside>
  );
}

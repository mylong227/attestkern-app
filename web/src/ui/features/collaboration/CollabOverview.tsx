// 交付概览：一眼回答「现在有几单、卡在哪、花了多少」。
//
// 结构：统计条 → 交付单表。表行只负责选择交付单；真正的修改动作留在交付详情页，
// 避免在总览里误触状态迁移。

import { STATUS } from '@attestkern/app-contracts';
import * as React from 'react';
import Button from 'antd/es/button';
import type { CollaborationAccount } from '@attestkern/app-contracts/delivery/CollaborationAccount.ts';
import type { CollaborationOrder } from '@attestkern/app-contracts/delivery/CollaborationOrder.ts';
import type { CollaborationRepository } from '@attestkern/app-contracts/delivery/CollaborationRepository.ts';
import { t } from '../../i18n/I18n.ts';
import { icon } from '../../kit/Icon.tsx';
import { CardHead, EmptyState, StatTile, StatusPill } from './CollabPrimitives.tsx';

/** 概览页属性。 */
export interface CollabOverviewProps {
  readonly orders: readonly CollaborationOrder[];
  readonly repositories: readonly CollaborationRepository[];
  readonly accounts: readonly CollaborationAccount[];
  readonly statusLabel: (value: string) => string;
  readonly money: (micros: number) => string;
  readonly busy: boolean;
  readonly canRun: boolean;
  readonly onOpen: (orderId: string) => void;
  readonly onNewDelivery: () => void;
}

/** 交付单里「已完成任务」的计数。 */
function readyCount(order: CollaborationOrder): number {
  return order.tasks.filter((task) => task.status === STATUS.ready).length;
}

/** 每单的下一步提示：只描述界面该往哪走，不承诺后端结果。 */
function nextStep(order: CollaborationOrder): string {
  if (order.error !== undefined) return order.error;
  if (order.status === STATUS.awaitingAcceptance) return t('核对候选并验收');
  if (order.status === STATUS.draft) return t('确认计划再执行');
  if (order.status === STATUS.needsAttention) return t('查看失败证据，核对是否返修。');
  if (order.status === STATUS.running) return t('按计划执行，保留实际证据。');
  return t('打开交付详情');
}

/**
 * 概览页。
 * @param props 见 CollabOverviewProps
 * @returns 统计条与交付单表
 */
export function CollabOverview({
  orders,
  repositories,
  accounts,
  statusLabel,
  money,
  busy,
  canRun,
  onOpen,
  onNewDelivery,
}: CollabOverviewProps): React.ReactElement {
  const activeDeliveries = orders.filter((order) => order.status === STATUS.running).length;
  const awaiting = orders.filter(
    (order) => order.status === STATUS.awaitingAcceptance || order.status === STATUS.needsAttention,
  ).length;
  const activeRepos = repositories.filter((repository) => repository.active).length;
  const spend = accounts
    .filter((account) => account.scope === 'project' || account.scope === 'organization')
    .reduce((sum, account) => sum + account.spentMicros + account.reservedMicros, 0);
  const recent = orders.slice().reverse();

  return (
    <div className="collab-page">
      <div className="collab-stats">
        <StatTile
          label={t('交付中')}
          value={activeDeliveries}
          hint={t('正在执行或等待上游')}
          tone={activeDeliveries > 0 ? 'run' : 'idle'}
          iconName="columns"
        />
        <StatTile
          label={t('待人工处理')}
          value={awaiting}
          hint={t('验收、失败与待确认')}
          tone={awaiting > 0 ? 'warn' : 'idle'}
          iconName="check"
        />
        <StatTile
          label={t('活跃仓库')}
          value={activeRepos}
          hint={t('执行工作站上的 Git 根目录')}
          tone="idle"
          iconName="folder"
        />
        <StatTile
          label={t('本期已用')}
          value={money(spend)}
          hint={t('已确认 + 预留')}
          tone="idle"
          iconName="chart"
        />
      </div>

      <section className="collab-card">
        <CardHead
          title={t('交付单')}
          note={t('共 {n} 项', { n: orders.length })}
        />
        {recent.length === 0 ? (
          <EmptyState
            title={t('尚无交付单')}
            body={t('先注册仓库、填写目标与验收要求，再创建第一单交付。')}
            action={
              <Button
                type="primary"
                onClick={onNewDelivery}
                disabled={!canRun || activeRepos === 0}
              >
                {t('新建交付')}
              </Button>
            }
          />
        ) : (
          <div className="collab-table-wrap">
            <table className="collab-table">
              <thead>
                <tr>
                  <th className="is-wide">{t('交付目标')}</th>
                  <th>{t('任务进度')}</th>
                  <th>{t('仓库')}</th>
                  <th>{t('状态')}</th>
                  <th className="is-wide">{t('下一步')}</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((order) => {
                  const total = order.tasks.length;
                  const done = readyCount(order);
                  return (
                    <tr
                      key={order.id}
                      className="is-clickable"
                      onClick={() => onOpen(order.id)}
                    >
                      <td>
                        <button
                          type="button"
                          className="collab-row-title"
                          disabled={busy}
                          onClick={(event) => {
                            event.stopPropagation();
                            onOpen(order.id);
                          }}
                        >
                          {order.goal}
                        </button>
                        <small className="collab-row-meta">
                          {new Date(order.updatedAt).toLocaleString()}
                        </small>
                      </td>
                      <td>
                        <div className="collab-progress" aria-label={t('任务进度')}>
                          <span className="collab-progress-bar">
                            <i
                              style={{
                                width: total === 0 ? '0%' : `${String((done / total) * 100)}%`,
                              }}
                            />
                          </span>
                          <small>
                            {done}/{total}
                          </small>
                        </div>
                      </td>
                      <td>
                        <span className="collab-count">
                          {new Set(order.tasks.map((task) => task.repositoryId)).size}
                          <small>{t('个仓库')}</small>
                        </span>
                      </td>
                      <td>
                        <StatusPill value={order.status} label={statusLabel(order.status)} />
                      </td>
                      <td>
                        <span className="collab-next">
                          {nextStep(order)}
                          <span className="collab-next-arrow" aria-hidden="true">
                            {icon('chevron-down', { size: 14, className: 'is-rotated' })}
                          </span>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

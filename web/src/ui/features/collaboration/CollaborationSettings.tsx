// 预算与成员：交付工作台里「治理」类页面。
//
// 仓库页已迁到 CollabRepositories（表 + 检查明细），本文件只保留预算、费用与成员权限。
// 行式布局沿用概览页的密度与语气，避免治理页看起来像另一套产品。

import { COLLAB_RPC, COLLAB_ROLE, STATUS } from '@attestkern/app-contracts';
import * as React from 'react';
import Button from 'antd/es/button';
import { t } from '../../i18n/I18n.ts';
import type { CollaborationController } from './CollaborationController.ts';
import type { CollaborationViewState } from './CollaborationViewState.ts';
import { CardHead, EmptyState, StatusPill } from './CollabPrimitives.tsx';

interface Props {
  controller: CollaborationController;
  state: CollaborationViewState;
  can: (action: string) => boolean;
  money: (amount: number) => string;
  status: (value: string) => string;
}

/** 账户范围的中文标签。 */
const SCOPE_LABELS: Readonly<Record<string, string>> = {
  organization: '组织',
  project: '项目',
  order: '交付',
  task: '任务',
};

/** 已用额度对应的提示语。 */
function budgetHint(used: number, limit: number): string {
  if (limit <= 0) return '';
  if (used >= limit) return t('预算已用尽');
  if (used >= limit * 0.95) return t('预算达到95%，请保留收尾额度');
  if (used >= limit * 0.8) return t('预算达到80%');
  return '';
}

/**
 * 预算 / 成员页。
 * @param props controller + 视图状态 + 格式化工具
 * @returns 治理页面
 */
export function CollaborationSettings({
  controller: c,
  state: s,
  can,
  money,
  status,
}: Props): React.ReactElement {
  const snapshot = s.snapshot!;
  const data = snapshot.data;
  const [teamPort, setTeamPort] = React.useState(String(data.settings.team.port));

  if (s.page === 'budgets') {
    return (
      <>
        <section className="collab-card">
          <CardHead
            title={t('预算与模型价格')}
            note={`${t('严格预算：')} ${data.settings.strictBudget ? t('开启') : t('未开启')}`}
            actions={
              <Button disabled={!can('budget')} onClick={() => c.open('budget')}>
                {t('配置价格与额度')}
              </Button>
            }
          />
          <div className="collab-card-body">
            {data.accounts.length === 0 ? (
              <EmptyState
                title={t('尚无额度账户')}
                body={t('执行首个付费步骤时创建本期账户；交付额度在创建时保存。')}
              />
            ) : (
              <ul className="collab-ledger">
                {data.accounts.map((account) => {
                  const used = account.spentMicros + account.reservedMicros;
                  const hint = budgetHint(used, account.limitMicros);
                  return (
                    <li key={account.id} className="collab-ledger-row">
                      <div className="collab-ledger-scope">
                        <strong>{SCOPE_LABELS[account.scope] ?? account.scope}</strong>
                        <small>
                          {account.period}
                          {account.scope === 'order' ? ' · ' + account.ownerId : ''}
                        </small>
                      </div>
                      <div className="collab-ledger-figures">
                        <span>
                          {t('上限')} {money(account.limitMicros)}
                        </span>
                        <span>
                          {t('已确认')} {money(account.spentMicros)}
                        </span>
                        <span>
                          {t('预留')} {money(account.reservedMicros)}
                        </span>
                      </div>
                      <div className="collab-ledger-available">
                        <strong>
                          {t('可用')} {money(Math.max(0, account.limitMicros - used))}
                        </strong>
                        {hint !== '' ? <StatusPill value="needs_attention" label={hint} /> : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="collab-note">
              {t('本地 CPU、磁盘不自动计费；未知费用继续占用预留。严格预算：')}
              {data.settings.strictBudget ? t('开启') : t('未开启')}
            </p>
          </div>
        </section>

        <section className="collab-card">
          <CardHead
            title={t('已配置模型价格版本')}
            note={`${String(data.settings.prices.length)} ${t('项')}`}
          />
          <div className="collab-card-body">
            {data.settings.prices.length === 0 ? (
              <EmptyState
                title={t('还没有模型价格')}
                body={t('模型价格以每百万 token 的货币金额填写；缺少价格时禁止新增付费请求。')}
              />
            ) : (
              <ul className="collab-price-list">
                {data.settings.prices.map((price) => (
                  <li key={price.model + String(price.version)}>
                    <code>{price.model}</code>
                    <span>v{price.version}</span>
                    <span>
                      {t('输入')} {money(price.input)} / {t('输出')} {money(price.output)}
                    </span>
                    <span>{price.source}</span>
                    <StatusPill
                      value={price.capability === 'bounded' ? 'ready' : 'unknown'}
                      label={price.capability === 'bounded' ? t('费用有界') : t('费用未知')}
                    />
                    <small>{new Date(price.effectiveAt).toLocaleString()}</small>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className="collab-card">
          <CardHead title={t('费用明细与对账')} />
          <div className="collab-card-body">
            {data.charges.length === 0 ? (
              <EmptyState title={t('尚无付费请求记录')} />
            ) : (
              <ul className="collab-ledger">
                {data.charges
                  .slice()
                  .reverse()
                  .map((charge) => (
                    <li key={charge.id} className="collab-ledger-row is-charge">
                      <div className="collab-ledger-scope">
                        <strong>{charge.model}</strong>
                        <small>
                          {charge.phase} · {charge.price.source} v{charge.price.version}
                          {charge.revisions.length > 0
                            ? ' · ' + t('调整流水') + ' ' + String(charge.revisions.length)
                            : ''}
                        </small>
                      </div>
                      <StatusPill value={charge.status} label={status(charge.status)} />
                      <div className="collab-ledger-available">
                        <strong>{money(charge.actualMicros ?? charge.reservedMicros)}</strong>
                        {charge.status === STATUS.unknown || charge.status === STATUS.settled ? (
                          <Button
                            size="small"
                            disabled={!can('budget')}
                            onClick={() => c.open('reconcile', charge.id)}
                          >
                            {charge.status === STATUS.unknown
                              ? t('核对实际费用')
                              : t('调整已结算费用')}
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  ))}
              </ul>
            )}
          </div>
        </section>
      </>
    );
  }

  const organization = data.organizations[0];
  const owner = snapshot.actions.includes('*');
  return (
    <>
      <section className="collab-card">
        <CardHead
          title={t('组织与成员权限')}
          note={organization?.active === true ? t('有效') : t('已归档只读')}
          actions={
            <>
              <Button disabled={!owner} onClick={() => c.open('organization-create')}>
                {t('创建组织')}
              </Button>
              <Button disabled={!can('members')} onClick={() => c.open('invite')} type="primary">
                {t('邀请成员')}
              </Button>
            </>
          }
        />
        <div className="collab-card-body">
          <div className="collab-org">
            <div>
              <strong>{organization?.name}</strong>
              <small>
                {t('所有者')} <code>{organization?.ownerId}</code>
              </small>
            </div>
            <div className="collab-actions">
              <Button
                size="small"
                disabled={!owner || s.busy}
                onClick={() => c.open('organization-rename')}
              >
                {t('重命名组织')}
              </Button>
              <Button
                size="small"
                disabled={
                  !owner ||
                  s.busy ||
                  data.members.filter((item) => item.role !== COLLAB_ROLE.owner).length === 0
                }
                onClick={() => c.open('organization-transfer')}
              >
                {t('转移所有权')}
              </Button>
              <Button
                size="small"
                danger
                disabled={!owner || s.busy}
                onClick={() => c.open('organization-delete')}
              >
                {t('删除组织')}
              </Button>
            </div>
          </div>
          <p className="collab-note">
            {t('成员使用独立访问入口，不共享原服务管理令牌。目录权限留空表示仓库内全部路径。')}
          </p>
          <div className="collab-table-wrap">
            <table className="collab-table">
              <thead>
                <tr>
                  <th>{t('成员')}</th>
                  <th>{t('角色')}</th>
                  <th>{t('状态')}</th>
                  <th className="is-actions">{t('操作')}</th>
                </tr>
              </thead>
              <tbody>
                {data.members.map((member) => (
                  <tr key={member.id}>
                    <td>
                      <strong>{member.name}</strong>
                      <small className="collab-row-meta">
                        {member.memberships
                          .flatMap((membership) => membership.repositoryIds)
                          .join(' · ')}
                      </small>
                    </td>
                    <td>{member.role}</td>
                    <td>
                      <StatusPill
                        value={member.active ? 'ready' : 'closed'}
                        label={member.active ? t('有效') : t('已撤销')}
                      />
                    </td>
                    <td className="is-actions">
                      <Button
                        size="small"
                        danger
                        disabled={
                          !can('members') ||
                          member.role === COLLAB_ROLE.owner ||
                          !member.active ||
                          member.id === snapshot.actorId ||
                          s.busy
                        }
                        onClick={() => void c.action(COLLAB_RPC.member.revoke, { id: member.id })}
                      >
                        {t('撤销成员')}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="collab-card">
        <CardHead title={t('团队工作站服务')} />
        <div className="collab-card-body">
          <p>{t('仅开放成员交付接口，任务在工作站执行。默认监听回环地址，跨机器访问使用 TLS 反向代理；签名 Webhook 入口为 /webhooks/github。')}</p>
          <div className="collab-inline-form">
            <label className="collab-field">
              <span className="collab-field-label">{t('成员服务端口（0为自动）')}</span>
              <input
                className="collab-input"
                type="number"
                min="0"
                max="65535"
                value={teamPort}
                onChange={(event) => setTeamPort(event.target.value)}
              />
            </label>
            <Button
              disabled={
                !snapshot.actions.includes('*') || s.busy || snapshot.teamUrl !== null
              }
              onClick={() => void c.action(COLLAB_RPC.team.start, { port: Number(teamPort) })}
            >
              {t('启动成员服务')}
            </Button>
            <Button
              disabled={
                !snapshot.actions.includes('*') || s.busy || snapshot.teamUrl === null
              }
              onClick={() => void c.action(COLLAB_RPC.team.stop)}
            >
              {t('停止成员服务')}
            </Button>
          </div>
          {snapshot.teamUrl !== null ? (
            <p>
              <a href={snapshot.teamUrl} target="_blank" rel="noreferrer">
                {snapshot.teamUrl}
              </a>
            </p>
          ) : null}
          <p className="collab-note">
            {t('成员客户端关闭不停止服务；工作站服务结束后核对旧尝试再继续。')}
          </p>
        </div>
      </section>

      <section className="collab-card">
        <CardHead title={t('操作审计')} note={`${String(data.audit.length)} ${t('项')}`} />
        <div className="collab-card-body">
          <ul className="collab-audit-list">
            {data.audit
              .slice()
              .reverse()
              .slice(0, 40)
              .map((item) => (
                <li key={item.id}>
                  <time>{new Date(item.time).toLocaleString()}</time>
                  <code>{item.action}</code>
                  <span>{item.actorId}</span>
                  <small>{item.detail}</small>
                </li>
              ))}
          </ul>
        </div>
      </section>
    </>
  );
}

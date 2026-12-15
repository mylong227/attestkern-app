// 任务交付工作台：页签路由、概览 / 仓库 / 交付详情 / PR / 执行 / 返修 / 预算 / 成员。
//
// 形态：内嵌在控制台面板里时直接铺页面内容（不再重复控制台的大标题）；「聚焦交付」把
// 工作台升级成全屏浮层（portal 到 body），并保留「返回工作台」。表单弹窗统一用
// CollabModal（z-index 1200），确保永远盖在聚焦浮层（1050）之上。

import { COLLAB_OP, STATUS } from '@attestkern/app-contracts';
import * as React from 'react';
import { createPortal } from 'react-dom';
import Button from 'antd/es/button';
import { t } from '../../i18n/I18n.ts';
import type { CollaborationController } from './CollaborationController.ts';
import { CollaborationForms } from './CollaborationForms.tsx';
import { CollaborationSettings } from './CollaborationSettings.tsx';
import { CollabHeader } from './CollabHeader.tsx';
import { CollabInspector } from './CollabInspector.tsx';
import { CollabOverview } from './CollabOverview.tsx';
import {
  CollabRepositories,
  CollabRepositoryInspector,
} from './CollabRepositories.tsx';
import { CardHead, EmptyState, StatusPill } from './CollabPrimitives.tsx';
import { statusLabelOf } from './CollabLabels.ts';
import './collaboration.css';

interface Props {
  controller: CollaborationController;
  portal?: boolean;
  onLegacy?: () => void;
  onDisconnect?: () => void;
  onTheme?: () => void;
}

/** 页签定义（顺序即导航顺序）。 */
interface TabDef {
  readonly id: string;
  readonly label: string;
  readonly description: string;
}

/**
 * 交付工作台。
 * @param props controller 与团队入口的三个人工动作
 * @returns 工作台（内嵌或全屏浮层）
 */
export function CollaborationWorkspace({
  controller: c,
  portal = false,
  onLegacy,
  onDisconnect,
  onTheme,
}: Props): React.ReactElement {
  const s = React.useSyncExternalStore(c.subscribe, c.snapshot, c.snapshot);
  const [focus, setFocus] = React.useState(portal);
  const [repositoryId, setRepositoryId] = React.useState<string | null>(null);
  React.useEffect(() => c.mount(), [c]);

  const expanded = focus && !portal;
  const embedded = !focus && !portal;
  const snapshot = s.snapshot;
  const data = snapshot?.data;
  const order = c.order();

  const tabs: readonly TabDef[] = [
    {
      id: 'overview',
      label: t('交付单'),
      description: t('本地执行，多仓库共同交付；检查、验收与远端状态分别记录。'),
    },
    {
      id: 'repositories',
      label: t('仓库与检查'),
      description: t('仓库位于执行工作站，名称变化不改变身份。'),
    },
    {
      id: 'pulls',
      label: t('PR 与评审'),
      description: t('创建、更新和合并分别授权；人工正文保留。'),
    },
    {
      id: 'execution',
      label: t('本地执行'),
      description: t('运行于当前工作站；停止进程与清理工作区分别操作。'),
    },
    {
      id: 'repairs',
      label: t('返修记录'),
      description: t('默认关闭；不得删除检查、扩大仓库范围或通过新交付清空轮次和预算。'),
    },
    {
      id: 'budgets',
      label: t('预算费用'),
      description: t('本地 CPU、磁盘不自动计费；未知费用继续占用预留。'),
    },
    {
      id: 'members',
      label: t('成员权限'),
      description: t('成员使用独立访问入口，不共享原服务管理令牌。'),
    },
  ];

  const currentTab = tabs.find((tab) => tab.id === s.page) ?? tabs[0];
  const pageTitle =
    s.page === 'delivery' ? (order?.goal ?? t('交付详情')) : currentTab.label;
  const pageDescription =
    s.page === 'delivery' ? t('按计划执行，保留实际证据。') : currentTab.description;
  const repoLabel = snapshot?.repo.split(/[\\/]/).at(-1) ?? t('正在连接');
  const can = (action: string): boolean =>
    Boolean(snapshot?.actions.includes('*') || snapshot?.actions.includes(action));
  const repoName = (id: string): string =>
    data?.repositories.find((item) => item.id === id)?.name ?? id;
  const money = (amount: number): string =>
    c.format(amount) + ' ' + (data?.settings.currency ?? '');
  const status = statusLabelOf;
  const selectedRepositoryId = repositoryId ?? data?.repositories[0]?.id ?? null;
  const selectedRepository = data?.repositories.find(
    (item) => item.id === selectedRepositoryId,
  );
  const tasksFailed =
    order !== undefined && order.tasks.some((task) => task.status === STATUS.failed);
  const tasksReady =
    order !== undefined &&
    order.tasks.length > 0 &&
    order.tasks.every((task) => task.status === STATUS.ready);
  const pageOf = (tab: TabDef): boolean =>
    s.page === tab.id || (tab.id === 'overview' && s.page === 'delivery');

  const openDelivery = (orderId: string): void => c.select(orderId);

  const taskTable =
    order !== undefined && order.tasks.length > 0 ? (
      <div className="collab-table-wrap">
        <table className="collab-table">
          <thead>
            <tr>
              <th className="is-wide">{t('任务')}</th>
              <th>{t('仓库')}</th>
              <th>{t('状态')}</th>
              <th className="is-actions">{t('证据')}</th>
            </tr>
          </thead>
          <tbody>
            {order.tasks.map((task) => (
              <tr key={task.id}>
                <td>
                  <strong className="collab-task-title">{task.title}</strong>
                  <small className="collab-row-meta">
                    {task.id}
                    {task.dependencies.length > 0
                      ? ' · ' +
                        task.dependencies
                          .map((edge) => edge.taskId + ' ' + edge.kind)
                          .join(', ')
                      : ''}
                  </small>
                </td>
                <td>{repoName(task.repositoryId)}</td>
                <td>
                  <StatusPill value={task.status} label={status(task.status)} />
                  {task.error !== undefined ? (
                    <small className="collab-row-meta">{task.error}</small>
                  ) : null}
                </td>
                <td className="is-actions">
                  <Button
                    size="small"
                    disabled={task.childId === undefined || s.busy}
                    onClick={() => void c.action(COLLAB_OP.delivery.inspect, { taskId: task.id })}
                  >
                    {t('检查与差异')}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ) : (
      <EmptyState title={t('尚无任务')} body={t('调整计划，补充任务与验收要求。')} />
    );

  const content = (
    <section
      className={'collab-shell' + (expanded ? ' collab-expanded' : '')}
      aria-label={t('本地协作交付工作台')}
    >
      <CollabHeader
        repoName={repoLabel}
        title={pageTitle}
        description={pageDescription}
        showTitle={!embedded}
        connected={snapshot !== null}
        actions={
          <>
            {onTheme !== undefined ? (
              <Button size="small" onClick={onTheme}>
                {t('切换主题')}
              </Button>
            ) : null}
            {onDisconnect !== undefined ? (
              <Button size="small" onClick={onDisconnect}>
                {t('退出成员连接')}
              </Button>
            ) : null}
            {onLegacy !== undefined ? (
              <Button size="small" onClick={onLegacy}>
                {t('单仓库历史')}
              </Button>
            ) : null}
            <Button size="small" onClick={() => void c.refresh()} loading={s.busy}>
              {t('刷新')}
            </Button>
            {!portal ? (
              <Button size="small" onClick={() => setFocus(!focus)}>
                {focus ? t('返回工作台') : t('聚焦交付')}
              </Button>
            ) : null}
            {can('run') ? (
              <Button
                type="primary"
                disabled={!data?.repositories.some((repository) => repository.active)}
                onClick={() => {
                  c.open('create');
                  c.addTask();
                }}
              >
                {t('新建交付')}
              </Button>
            ) : null}
          </>
        }
      />

      {s.error !== null ? (
        <div role="alert" className="collab-error">
          {s.error}
        </div>
      ) : null}

      {snapshot === null ? (
        <div className="collab-empty is-plain">{t('正在连接本地交付服务')}</div>
      ) : (
        <>
          <nav className="collab-tabs" role="tablist" aria-label={t('交付功能导航')}>
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={pageOf(tab)}
                className={pageOf(tab) ? 'active' : ''}
                onClick={() => c.page(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </nav>

          <div className="collab-layout">
            <main className="collab-main">
              {s.page === 'overview' ? (
                <CollabOverview
                  orders={data!.orders}
                  repositories={data!.repositories}
                  accounts={data!.accounts}
                  statusLabel={status}
                  money={money}
                  busy={s.busy}
                  canRun={can('run')}
                  onOpen={openDelivery}
                  onNewDelivery={() => {
                    c.open('create');
                    c.addTask();
                  }}
                />
              ) : null}

              {s.page === 'delivery' && order !== undefined ? (
                <>
                  <section className="collab-card collab-summary">
                    <div className="collab-summary-grid">
                      <div className="collab-summary-item">
                        <span>{t('执行')}</span>
                        <StatusPill value={order.status} label={status(order.status)} />
                      </div>
                      <div className="collab-summary-item">
                        <span>{t('质量')}</span>
                        <StatusPill
                          value={tasksFailed ? 'failed' : tasksReady ? 'ready' : 'pending'}
                          label={tasksReady ? t('任务检查通过') : t('以各项证据为准')}
                        />
                      </div>
                      <div className="collab-summary-item">
                        <span>{t('人工验收')}</span>
                        <StatusPill
                          value={order.status === STATUS.accepted ? 'accepted' : 'pending'}
                          label={order.status === STATUS.accepted ? t('已验收') : t('尚未通过')}
                        />
                      </div>
                      <div className="collab-summary-item">
                        <span>{t('远端')}</span>
                        <StatusPill
                          value={
                            data!.pullRequests.some(
                              (pull) => pull.orderId === order.id && pull.status === STATUS.merged,
                            )
                              ? 'merged'
                              : 'open'
                          }
                          label={
                            data!.pullRequests.some(
                              (pull) => pull.orderId === order.id && pull.status === STATUS.merged,
                            )
                              ? t('查看逐仓库合并状态')
                              : t('单独跟踪')
                          }
                        />
                      </div>
                    </div>
                    {order.error !== undefined ? (
                      <div className="collab-callout">{order.error}</div>
                    ) : null}
                  </section>

                  <section className="collab-card">
                    <CardHead
                      title={t('任务与依赖')}
                      note={`${String(order.tasks.length)} ${t('项')}`}
                      actions={
                        can('run') ? (
                          <Button
                            disabled={
                              s.busy ||
                              ([STATUS.running, STATUS.accepted, STATUS.archived] as readonly string[]).includes(order.status)
                            }
                            onClick={() => c.open('plan')}
                          >
                            {t('调整计划')}
                          </Button>
                        ) : null
                      }
                    />
                    {taskTable}
                  </section>

                  <section className="collab-card">
                    <CardHead title={t('交付验收要求')} />
                    <div className="collab-card-body">
                      {order.acceptance.length === 0 ? (
                        <p className="collab-muted">{t('尚未填写验收要求')}</p>
                      ) : (
                        <ul className="collab-acceptance">
                          {order.acceptance.map((item, index) => (
                            <li key={String(index)}>
                              <span className="collab-command-index">{index + 1}</span>
                              {item}
                            </li>
                          ))}
                        </ul>
                      )}
                      {order.candidates.map((candidate) => (
                        <div className="collab-candidate" key={candidate.repositoryId}>
                          <div>
                            <strong>{repoName(candidate.repositoryId)}</strong>
                            <code>{candidate.commit.slice(0, 12)}</code>
                          </div>
                          <Button
                            size="small"
                            disabled={s.busy || !can('publish')}
                            onClick={() => void c.preview(candidate.repositoryId)}
                          >
                            {t('发布预览')}
                          </Button>
                        </div>
                      ))}
                    </div>
                  </section>

                  <div className="collab-actionbar">
                    <div className="collab-actionbar-secondary">
                      <Button
                        disabled={s.busy || !can('run') || order.status !== STATUS.running}
                        onClick={() => void c.action(COLLAB_OP.delivery.pause)}
                      >
                        {t('暂停调度')}
                      </Button>
                      <Button
                        disabled={
                          s.busy ||
                          !can('run') ||
                          ([STATUS.accepted, STATUS.archived] as readonly string[]).includes(order.status)
                        }
                        onClick={() => c.open('archive')}
                      >
                        {t('归档与清理')}
                      </Button>
                      <Button danger disabled={s.busy || !can('run')} onClick={() => void c.action(COLLAB_OP.delivery.stop)}>
                        {t('停止任务')}
                      </Button>
                    </div>
                    <div className="collab-actionbar-primary">
                      <Button onClick={() => c.export()}>{t('导出记录')}</Button>
                      <Button
                        disabled={
                          s.busy ||
                          !can('run') ||
                          ([STATUS.accepted, STATUS.archived] as readonly string[]).includes(order.status)
                        }
                        onClick={() => void c.action(COLLAB_OP.delivery.start)}
                      >
                        {order.status === STATUS.paused ? t('继续调度') : t('确认计划并开始')}
                      </Button>
                      <Button
                        disabled={
                          s.busy ||
                          !can('run') ||
                          ([STATUS.running, STATUS.accepted, STATUS.archived] as readonly string[]).includes(order.status) ||
                          !order.tasks.every((task) => task.status === STATUS.ready)
                        }
                        onClick={() => void c.action(COLLAB_OP.delivery.integrate)}
                      >
                        {t('集成并检查')}
                      </Button>
                      <Button
                        type="primary"
                        disabled={
                          s.busy ||
                          !can('approve') ||
                          order.status !== STATUS.awaitingAcceptance
                        }
                        onClick={() => void c.action(COLLAB_OP.delivery.accept)}
                      >
                        {t('验收候选')}
                      </Button>
                    </div>
                  </div>
                </>
              ) : null}

              {s.page === 'delivery' && order === undefined ? (
                <section className="collab-card">
                  <EmptyState
                    title={t('请选择一项交付')}
                    body={t('从交付单列表打开，或新建一单。')}
                    action={
                      <Button onClick={() => c.page('overview')}>{t('返回交付单')}</Button>
                    }
                  />
                </section>
              ) : null}

              {s.page === 'repositories' ? (
                <CollabRepositories
                  repositories={data!.repositories}
                  webhooks={data!.webhooks}
                  connections={snapshot!.connections}
                  selectedId={selectedRepositoryId}
                  busy={s.busy}
                  canRepositories={can('repositories')}
                  canWebhooks={can('webhooks')}
                  onSelect={setRepositoryId}
                  onAdd={() => c.open('repository')}
                  onEdit={(id) => c.open('repository', id)}
                  onGithub={(id) => c.open('github', id)}
                  onWebhook={(id) => c.open('webhook', id)}
                  onDisconnect={(id) =>
                    void c.action(COLLAB_OP.github.disconnect, { id: id })
                  }
                  onDeactivate={(id) =>
                    void c.action(COLLAB_OP.repository.deactivate, { id: id })
                  }
                  onDisableWebhook={(id) =>
                    void c.action(COLLAB_OP.webhook.disable, { repositoryId: id })
                  }
                />
              ) : null}

              {s.page === 'pulls' ? (
                <section className="collab-card">
                  <CardHead
                    title={t('关联 PR')}
                    note={`${String(data!.pullRequests.length)} ${t('项')}`}
                  />
                  {data!.pullRequests.length === 0 ? (
                    <EmptyState
                      title={t('还没有关联 PR')}
                      body={t('候选通过后，从交付详情打开发布预览。')}
                    />
                  ) : (
                    <div className="collab-card-body">
                      {data!.pullRequests.map((pull) => (
                        <article className="collab-pr" key={pull.id}>
                          <header className="collab-pr-head">
                            <strong>
                              {repoName(pull.repositoryId)}
                              {pull.number !== undefined
                                ? ' #' + String(pull.number)
                                : ''}
                            </strong>
                            <StatusPill value={pull.status} label={status(pull.status)} />
                          </header>
                          <p className="collab-pr-meta">
                            <code>{pull.branch}</code>
                            <span aria-hidden="true"> → </span>
                            <code>{pull.base}</code>
                          </p>
                          <div className="collab-pr-flags">
                            <span>{t('检查')}</span>
                            <StatusPill value={pull.checks} label={status(pull.checks)} />
                            <span>{t('评审')}</span>
                            <StatusPill value={pull.review} label={status(pull.review)} />
                          </div>
                          {pull.error !== undefined ? (
                            <p className="collab-callout">{pull.error}</p>
                          ) : null}
                          <div className="collab-actions">
                            {pull.url !== undefined ? (
                              <a href={pull.url} target="_blank" rel="noreferrer">
                                {t('在 GitHub 查看')}
                              </a>
                            ) : null}
                            <Button
                              size="small"
                              disabled={s.busy}
                              onClick={() => void c.action(COLLAB_OP.pr.sync, { id: pull.id })}
                            >
                              {t('核对远端状态')}
                            </Button>
                            <Button
                              size="small"
                              disabled={s.busy || !can('publish')}
                              onClick={() => {
                                c.select(pull.orderId);
                                void c.preview(pull.repositoryId);
                              }}
                            >
                              {t('更新发布预览')}
                            </Button>
                            <Button
                              size="small"
                              disabled={
                                s.busy ||
                                !can('merge') ||
                                pull.status !== STATUS.open ||
                                pull.checks !== 'passed' ||
                                pull.review !== 'approved'
                              }
                              onClick={() => c.open('merge', pull.id)}
                            >
                              {t('确认合并')}
                            </Button>
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </section>
              ) : null}

              {s.page === 'execution' ? (
                <section className="collab-card">
                  <CardHead title={t('本地任务与工作区')} />
                  <div className="collab-card-body">
                    {data!.orders.filter((item) => item.status !== STATUS.archived).length === 0 ? (
                      <EmptyState
                        title={t('尚无本地任务')}
                        body={t('任务开始执行后，工作树与进程会显示在这里。')}
                      />
                    ) : (
                      data!.orders
                        .filter((item) => item.status !== STATUS.archived)
                        .map((item) => (
                          <article key={item.id} className="collab-execution">
                            <header className="collab-execution-head">
                              <button
                                type="button"
                                className="collab-link"
                                onClick={() => c.select(item.id)}
                              >
                                {item.goal}
                              </button>
                              <Button
                                size="small"
                                disabled={
                                  s.busy ||
                                  !can('run') ||
                                  !([STATUS.running, STATUS.paused] as readonly string[]).includes(item.status)
                                }
                                onClick={() =>
                                  void c.action(COLLAB_OP.delivery.stop, { id: item.id })
                                }
                              >
                                {t('停止本交付任务')}
                              </Button>
                            </header>
                            <ul className="collab-execution-list">
                              {item.tasks.map((task) => (
                                <li className="collab-execution-row" key={task.id}>
                                  <span className="collab-execution-task">{task.title}</span>
                                  <StatusPill value={task.status} label={status(task.status)} />
                                  <code>{task.workspace ?? t('尚未创建工作区')}</code>
                                </li>
                              ))}
                            </ul>
                          </article>
                        ))
                    )}
                    <p className="collab-note">
                      {t(
                        '成员客户端断线不等于工作站服务结束；服务结束后核对旧尝试再继续。',
                      )}
                    </p>
                  </div>
                </section>
              ) : null}

              {s.page === 'repairs' ? (
                <section className="collab-card">
                  <CardHead title={t('返修记录与边界')} />
                  <div className="collab-card-body">
                    {data!.orders.filter(
                      (item) => item.repair.enabled || item.parentId !== undefined,
                    ).length === 0 ? (
                      <EmptyState
                        title={t('尚无返修记录')}
                        body={t(
                          '默认关闭；不得删除检查、扩大仓库范围或通过新交付清空轮次和预算。',
                        )}
                      />
                    ) : (
                      <>
                        {data!.orders
                          .filter((item) => item.repair.enabled || item.parentId !== undefined)
                          .map((item) => (
                            <article className="collab-pr" key={item.id}>
                              <button
                                type="button"
                                className="collab-link"
                                onClick={() => c.select(item.id)}
                              >
                                {item.goal}
                              </button>
                              <p className="collab-pr-meta">
                                {t('返修轮次')} {item.repair.rounds} /{' '}
                                {item.repair.maxRounds} · {t('独立额度')}{' '}
                                {money(item.repair.budgetMicros)}
                              </p>
                              {item.parentId !== undefined ? (
                                <p className="collab-pr-meta">
                                  {t('关联原交付')} <code>{item.parentId}</code>
                                </p>
                              ) : null}
                              <p className="collab-pr-meta">{item.error ?? status(item.status)}</p>
                              <Button
                                disabled={
                                  s.busy ||
                                  !can('run') ||
                                  item.repair.rounds >= item.repair.maxRounds ||
                                  item.status === STATUS.running
                                }
                                onClick={() => {
                                  c.select(item.id);
                                  c.open('repair');
                                }}
                              >
                                {t('核对返修授权')}
                              </Button>
                            </article>
                          ))}
                        <p className="collab-note">
                          {t(
                            '默认关闭；不得删除检查、扩大仓库范围或通过新交付清空轮次和预算。',
                          )}
                        </p>
                      </>
                    )}
                  </div>
                </section>
              ) : null}

              {['budgets', 'members'].includes(s.page) ? (
                <CollaborationSettings
                  controller={c}
                  state={s}
                  can={can}
                  money={money}
                  status={status}
                />
              ) : null}

              {s.result !== null && s.modal === null ? (
                <section className="collab-card">
                  <CardHead title={t('检查与操作记录')} />
                  <div className="collab-card-body">
                    <pre className="collab-output">{JSON.stringify(s.result, null, 2)}</pre>
                  </div>
                </section>
              ) : null}
            </main>

            <aside className="collab-aside">
              {s.page === 'repositories' ? (
                data!.repositories.length > 0 ? (
                  <CollabRepositoryInspector
                    repository={selectedRepository}
                    webhooks={data!.webhooks}
                    connections={snapshot!.connections}
                    canRepositories={can('repositories')}
                    busy={s.busy}
                    onEdit={(id) => c.open('repository', id)}
                    onGithub={(id) => c.open('github', id)}
                    onWebhook={(id) => c.open('webhook', id)}
                  />
                ) : null
              ) : (
                <CollabInspector
                  order={
                    ['delivery', 'pulls', 'execution', 'repairs'].includes(s.page)
                      ? order
                      : undefined
                  }
                  repositories={data!.repositories}
                  accounts={data!.accounts}
                  pullRequests={data!.pullRequests}
                  statusLabel={status}
                  money={money}
                />
              )}
            </aside>
          </div>
        </>
      )}

      <CollaborationForms controller={c} state={s} />
    </section>
  );

  return expanded ? createPortal(content, document.body) : content;
}

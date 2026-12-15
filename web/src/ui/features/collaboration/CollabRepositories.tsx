// 仓库与检查：执行工作站上的 Git 仓库清单，以及所选仓库的检查明细。
//
// 为什么用表而不是卡片列表：仓库的关键信息是**可横向比较的列**（目标分支、检查条数、
// 远端、状态）。卡片列表把四列拆成四行，扫一眼比不出来；表 + 右侧检查明细更接近
// 设计稿 v0.3 的「仓库与检查」页。

import * as React from 'react';
import Button from 'antd/es/button';
import Dropdown from 'antd/es/dropdown';
import type { MenuProps } from 'antd';
import type { CollaborationRepository } from '@attestkern/app-contracts/delivery/CollaborationRepository.ts';
import type { CollaborationWebhook } from '@attestkern/app-contracts/delivery/CollaborationWebhook.ts';
import { t } from '../../i18n/I18n.ts';
import { icon } from '../../kit/Icon.tsx';
import { CardHead, CommandList, EmptyState, StatusPill } from './CollabPrimitives.tsx';

/** 仓库页属性。 */
export interface CollabRepositoriesProps {
  readonly repositories: readonly CollaborationRepository[];
  readonly webhooks: readonly CollaborationWebhook[];
  readonly connections: readonly string[];
  readonly selectedId: string | null;
  readonly busy: boolean;
  readonly canRepositories: boolean;
  readonly canWebhooks: boolean;
  readonly onSelect: (repositoryId: string) => void;
  readonly onAdd: () => void;
  readonly onEdit: (repositoryId: string) => void;
  readonly onGithub: (repositoryId: string) => void;
  readonly onWebhook: (repositoryId: string) => void;
  readonly onDisconnect: (repositoryId: string) => void;
  readonly onDeactivate: (repositoryId: string) => void;
  readonly onDisableWebhook: (repositoryId: string) => void;
}

/** 该仓库是否已启用 Webhook 返修。 */
function webhookOf(
  webhooks: readonly CollaborationWebhook[],
  repositoryId: string,
): CollaborationWebhook | undefined {
  return webhooks.find((item) => item.repositoryId === repositoryId && item.enabled);
}

/**
 * 仓库清单。
 * @param props 见 CollabRepositoriesProps
 * @returns 表 + 添加入口
 */
export function CollabRepositories(props: CollabRepositoriesProps): React.ReactElement {
  const {
    repositories,
    webhooks,
    connections,
    selectedId,
    busy,
    canRepositories,
    canWebhooks,
    onSelect,
    onAdd,
    onEdit,
    onGithub,
    onWebhook,
    onDisconnect,
    onDeactivate,
    onDisableWebhook,
  } = props;
  const [menuFor, setMenuFor] = React.useState<string | null>(null);

  /** 每行「更多」菜单：远端与停用属于低频/危险动作，收进菜单避免误触。 */
  const menuOf = (repository: CollaborationRepository): MenuProps['items'] => {
    const connected = connections.includes(repository.id);
    const hook = webhookOf(webhooks, repository.id);
    return [
      {
        key: 'github',
        label: connected ? t('更新 GitHub 连接') : t('连接 GitHub'),
        disabled: !canRepositories,
      },
      ...(connected
        ? [{ key: 'disconnect', label: t('断开连接'), disabled: !canRepositories }]
        : []),
      {
        key: 'webhook',
        label: hook !== undefined ? t('更新 Webhook 返修') : t('配置 Webhook 返修'),
        disabled: !canWebhooks,
      },
      ...(hook !== undefined
        ? [
            {
              key: 'disable-webhook',
              label: t('停用 Webhook 返修'),
              danger: true,
              disabled: !canWebhooks,
            },
          ]
        : []),
      { type: 'divider' as const },
      {
        key: 'deactivate',
        label: t('停用仓库'),
        danger: true,
        disabled: !canRepositories || !repository.active || busy,
      },
    ];
  };

  const onMenuClick = (repository: CollaborationRepository): MenuProps['onClick'] => (info) => {
    setMenuFor(null);
    switch (info.key) {
      case 'github':
        onGithub(repository.id);
        return;
      case 'disconnect':
        onDisconnect(repository.id);
        return;
      case 'webhook':
        onWebhook(repository.id);
        return;
      case 'disable-webhook':
        onDisableWebhook(repository.id);
        return;
      case 'deactivate':
        onDeactivate(repository.id);
        return;
      default:
        return;
    }
  };

  return (
    <section className="collab-card">
      <CardHead
        title={t('仓库与检查')}
        note={t('共 {n} 个仓库', { n: repositories.length })}
        actions={
          <Button type="primary" disabled={!canRepositories} onClick={onAdd}>
            {icon('plus', { size: 14 })}
            {t('添加本地仓库')}
          </Button>
        }
      />
      {repositories.length === 0 ? (
        <EmptyState
          title={t('还没有注册仓库')}
          body={t('添加第一个 Git 仓库，并明确必需检查命令。')}
          action={
            <Button type="primary" disabled={!canRepositories} onClick={onAdd}>
              {t('添加本地仓库')}
            </Button>
          }
        />
      ) : (
        <div className="collab-table-wrap">
          <table className="collab-table">
            <thead>
              <tr>
                <th className="is-wide">{t('仓库')}</th>
                <th>{t('目标分支')}</th>
                <th>{t('必需检查')}</th>
                <th className="is-optional">{t('远端')}</th>
                <th>{t('状态')}</th>
                <th className="is-actions">{t('操作')}</th>
              </tr>
            </thead>
            <tbody>
              {repositories.map((repository) => {
                const hook = webhookOf(webhooks, repository.id);
                return (
                  <tr
                    key={repository.id}
                    className={
                      'is-clickable' + (selectedId === repository.id ? ' is-selected' : '')
                    }
                    onClick={() => onSelect(repository.id)}
                  >
                    <td>
                      <strong className="collab-repo-name">
                        <span className={'collab-dot' + (repository.active ? '' : ' is-off')} />
                        {repository.name}
                      </strong>
                      <small className="collab-path" title={repository.path}>
                        {repository.path}
                      </small>
                    </td>
                    <td>
                      <code className="collab-branch">{repository.target}</code>
                    </td>
                    <td>
                      <span className="collab-count">
                        {repository.checks.length}
                        <small>{t('条命令')}</small>
                      </span>
                      {repository.checks[0] !== undefined ? (
                        <small className="collab-command-preview">
                          {repository.checks[0].command}
                        </small>
                      ) : null}
                    </td>
                    <td className="is-optional">
                      {repository.remote !== undefined ? (
                        <span className="collab-remote">
                          {repository.remote.owner}/{repository.remote.repository}
                          {connections.includes(repository.id) ? (
                            <span className="collab-remote-live">{t('已连接')}</span>
                          ) : null}
                        </span>
                      ) : (
                        <span className="collab-muted">{t('未绑定远端')}</span>
                      )}
                    </td>
                    <td>
                      <StatusPill
                        value={repository.active ? 'ready' : 'closed'}
                        label={repository.active ? t('可用') : t('已停用')}
                      />
                      {hook !== undefined ? (
                        <small className="collab-row-meta">{t('Webhook 返修已开启')}</small>
                      ) : null}
                    </td>
                    <td className="is-actions">
                      <div className="collab-row-actions">
                        <Button
                          size="small"
                          disabled={!canRepositories || busy}
                          onClick={(event) => {
                            event.stopPropagation();
                            onEdit(repository.id);
                          }}
                        >
                          {t('编辑')}
                        </Button>
                        <Dropdown
                          trigger={['click']}
                          open={menuFor === repository.id}
                          onOpenChange={(open) => setMenuFor(open ? repository.id : null)}
                          menu={{
                            items: menuOf(repository),
                            onClick: onMenuClick(repository),
                          }}
                        >
                          <Button
                            size="small"
                            aria-label={t('更多操作')}
                            onClick={(event) => event.stopPropagation()}
                          >
                            {icon('ellipsis', { size: 14 })}
                          </Button>
                        </Dropdown>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** 所选仓库的检查明细（右侧检查栏）。 */
export function CollabRepositoryInspector({
  repository,
  webhooks,
  connections,
  canRepositories,
  busy,
  onEdit,
  onGithub,
  onWebhook,
}: {
  repository: CollaborationRepository | undefined;
  webhooks: readonly CollaborationWebhook[];
  connections: readonly string[];
  canRepositories: boolean;
  busy: boolean;
  onEdit: (repositoryId: string) => void;
  onGithub: (repositoryId: string) => void;
  onWebhook: (repositoryId: string) => void;
}): React.ReactElement {
  if (repository === undefined) {
    return (
      <div className="collab-inspector">
        <h3>{t('所选仓库')}</h3>
        <p className="collab-muted">{t('选择仓库查看检查明细。')}</p>
      </div>
    );
  }
  const hook = webhookOf(webhooks, repository.id);
  return (
    <div className="collab-inspector">
      <div className="collab-inspector-head">
        <h3>{repository.name}</h3>
        <StatusPill
          value={repository.active ? 'ready' : 'closed'}
          label={repository.active ? t('可用') : t('已停用')}
        />
      </div>
      <p className="collab-path is-block">{repository.path}</p>
      <dl className="collab-facts">
        <div>
          <dt>{t('目标分支')}</dt>
          <dd>
            <code className="collab-branch">{repository.target}</code>
          </dd>
        </div>
        <div>
          <dt>{t('远端')}</dt>
          <dd>
            {repository.remote !== undefined
              ? `${repository.remote.owner}/${repository.remote.repository}`
              : t('未绑定远端')}
          </dd>
        </div>
        <div>
          <dt>{t('GitHub 连接')}</dt>
          <dd>{connections.includes(repository.id) ? t('已连接') : t('未连接')}</dd>
        </div>
        <div>
          <dt>{t('Webhook 返修')}</dt>
          <dd>{hook !== undefined ? t('已开启') : t('未开启')}</dd>
        </div>
      </dl>
      <hr />
      <h4>{t('必需检查')}</h4>
      <CommandList
        commands={repository.checks.map((check) => check.command)}
        empty={t('尚未配置检查命令')}
      />
      <hr />
      <div className="collab-actions">
        <Button
          size="small"
          disabled={!canRepositories || busy}
          onClick={() => onEdit(repository.id)}
        >
          {t('编辑仓库设置')}
        </Button>
        <Button
          size="small"
          disabled={!canRepositories || busy}
          onClick={() => onGithub(repository.id)}
        >
          {connections.includes(repository.id)
            ? t('更新 GitHub 连接')
            : t('连接 GitHub')}
        </Button>
        <Button size="small" disabled={!canRepositories || busy} onClick={() => onWebhook(repository.id)}>
          {hook !== undefined ? t('更新 Webhook 返修') : t('配置 Webhook 返修')}
        </Button>
      </div>
      <p className="collab-note">{t('仓库位于执行工作站，名称变化不改变身份。')}</p>
    </div>
  );
}

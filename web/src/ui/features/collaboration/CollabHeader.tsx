// 交付工作台顶栏：工作区身份 + 连接状态 + 页面级操作。
//
// 分工：本组件只管「我是谁、我在哪、能做什么」的排布；动作按钮由工作台按权限组装后传入，
// 避免把 controller 依赖带进展示层。

import * as React from 'react';
import { icon } from '../../kit/Icon.tsx';
import { t } from '../../i18n/i18n.ts';

/** 工作台顶栏的属性。 */
export interface CollabHeaderProps {
  /** 工作区仓库名（执行工作站上的目录名）。 */
  readonly repoName: string;
  /** 当前页标题（聚焦 / 团队入口时显示在顶栏下方）。 */
  readonly title: string;
  /** 标题下的一句说明。 */
  readonly description?: string;
  /** 是否显示大标题；内嵌在控制台面板里时不重复页面标题。 */
  readonly showTitle: boolean;
  /** 是否已连上本地交付服务。 */
  readonly connected: boolean;
  /** 右侧操作按钮。 */
  readonly actions: React.ReactNode;
}

/**
 * 顶栏 + 可选页标题。
 * @param props 见 CollabHeaderProps
 * @returns 工作台头部
 */
export function CollabHeader({
  repoName,
  title,
  description,
  showTitle,
  connected,
  actions,
}: CollabHeaderProps): React.ReactElement {
  return (
    <header className="collab-header">
      <div className="collab-topbar">
        <div className="collab-ident">
          <span className="collab-ident-mark" aria-hidden="true">
            {icon('columns', { size: 16 })}
          </span>
          <span className="collab-ident-text">
            <small>{t('工作区')}</small>
            <strong>{repoName}</strong>
          </span>
          <span className={'collab-chip' + (connected ? ' is-live' : '')}>
            {connected ? t('本地执行') : t('正在连接')}
          </span>
        </div>
        <div className="collab-actions">{actions}</div>
      </div>
      {showTitle ? (
        <div className="collab-titlebar">
          <h2>{title}</h2>
          {description !== undefined ? <p>{description}</p> : null}
        </div>
      ) : null}
    </header>
  );
}

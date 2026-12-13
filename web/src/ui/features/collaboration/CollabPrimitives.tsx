// 交付工作台的展示原件：状态徽标、统计瓷砖、空状态、卡片头。
//
// 只放**无业务状态**的展示件：数据与回调由页面组件注入。这样同一套视觉能同时服务
// 概览、仓库、PR、成员等页，而不是每页各写一份 div。

import * as React from 'react';
import { icon } from '../../kit/Icon.tsx';
import type { IconName } from '../../kit/Icon.tsx';
import { statusTone, type CollabTone } from './CollabStatus.ts';

/** 状态徽标：语义色点 + 文案，语气由 statusTone 决定。 */
export function StatusPill({
  value,
  label,
}: {
  value: string;
  label: string;
}): React.ReactElement {
  return <span className={'collab-pill tone-' + statusTone(value)}>{label}</span>;
}

/** 统计瓷砖：一个数字 + 一句解释；语气只染数字，不铺满卡片。 */
export function StatTile({
  label,
  value,
  hint,
  tone = 'idle',
  iconName,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: CollabTone;
  iconName?: IconName;
}): React.ReactElement {
  return (
    <article className={'collab-stat tone-' + tone}>
      <span className="collab-stat-label">
        {iconName !== undefined ? icon(iconName, { size: 14 }) : null}
        {label}
      </span>
      <strong className="collab-stat-value">{value}</strong>
      {hint !== undefined ? <small className="collab-stat-hint">{hint}</small> : null}
    </article>
  );
}

/** 空状态：一句为什么空 + 一句下一步，可带一个主行动。 */
export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body?: string;
  action?: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="collab-empty">
      <span className="collab-empty-icon">{icon('inbox', { size: 22 })}</span>
      <strong>{title}</strong>
      {body !== undefined ? <p>{body}</p> : null}
      {action !== undefined ? <div className="collab-empty-action">{action}</div> : null}
    </div>
  );
}

/** 卡片头：标题 / 计数 / 辅助说明 / 右侧操作。 */
export function CardHead({
  title,
  note,
  actions,
}: {
  title: string;
  note?: React.ReactNode;
  actions?: React.ReactNode;
}): React.ReactElement {
  return (
    <header className="collab-card-head">
      <div className="collab-card-title">
        <h3>{title}</h3>
        {note !== undefined ? <span className="collab-card-note">{note}</span> : null}
      </div>
      {actions !== undefined ? <div className="collab-card-actions">{actions}</div> : null}
    </header>
  );
}

/** 检查命令列表：等宽字体、一行一条，展示「真正会跑什么」。 */
export function CommandList({
  commands,
  empty,
}: {
  commands: readonly string[];
  empty: string;
}): React.ReactElement {
  if (commands.length === 0) return <p className="collab-muted">{empty}</p>;
  return (
    <ul className="collab-commands">
      {commands.map((command, index) => (
        <li key={command + String(index)}>
          <span className="collab-command-index">{index + 1}</span>
          <code>{command}</code>
        </li>
      ))}
    </ul>
  );
}

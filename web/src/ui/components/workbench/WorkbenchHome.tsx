// 右栏任务旁注（设计 §5.6）：没有打开文件 / 网页时的「任务收据」。
//
// 重新定义后只回答四件事：任务累计（回合 / 工具 / 失败）、工作区变更、上下文（仅预测行）、
// 成本（≈$ 必带估算口径）。不重复任务标题 / 状态 / 计时（它们的主住址在任务头）。
// 新任务态不显示 0 统计，只说明「任务开始后这里会出现什么」。

import * as React from 'react';
import type { ApiClient } from '../../../core/ApiClient.ts';
import type { SessionEntry } from '../../Shared.ts';
import type { ThreadEvent } from '../../../types/Models.ts';
import { icon } from '../../kit/Icon.tsx';
import { t } from '../../i18n/I18n.ts';
import { PathJoiner } from '../../models/PathJoiner.ts';
import { SessionBrief, type SessionContextStat } from '../../models/SessionBrief.ts';
import { ContextForecast } from '../../models/ContextForecast.ts';
import { PRICES_AS_OF, ModelPricing } from '../../models/ModelPricing.ts';
import { TokenScaleFormatter } from '../../models/TokenScaleFormatter.ts';
import { TaskState } from '../../models/TaskState.ts';
import { useWorkspaceChangeBrief } from './UseWorkspaceChangeBrief.ts';
import type { WorkspaceChangeBrief, WorkspaceChangeState } from './UseWorkspaceChangeBrief.ts';

/** WorkbenchHome 的入参。 */
export interface WorkbenchHomeProps {
  /** 当前项目绝对路径（空串 = 尚未解析）。 */
  readonly workspacePath: string;
  /** 项目身份代数（变化时重取 git 变更）。 */
  readonly workspaceEpoch: number;
  /** 当前会话条目（没有选中会话时为 undefined）。 */
  readonly currentSession?: SessionEntry | undefined;
  /** 当前会话已加载事件（用于本会话摘要）。 */
  readonly events: readonly ThreadEvent[];
  /** API 客户端（取工作区变更）。 */
  readonly api: ApiClient;
  /** 在右栏打开文件。 */
  readonly onOpenFile: (path: string) => void;
  /** 打开完整的「变更」面板。 */
  readonly onOpenChanges: () => void;
  /** 是否处于新任务态（不显示 0 统计，只显示占位说明）。 */
  readonly isNewTask?: boolean;
}

/** 概览最多展示的变更行数（再长就该去完整面板）。 */
const MAX_ROWS = 4;

/** 共享的 token 格式化器（无状态，模块级一份即可）。 */
const TOKENS = new TokenScaleFormatter();

/**
 * 项目标题（无路径时给一句可读的兜底）。
 * @param path 工作区绝对路径
 * @returns 项目名
 */
function workspaceName(path: string): string {
  if (path.trim() === '') return t('当前工作区');
  return PathJoiner.basename(path) || path;
}

/**
 * git 状态字母 → 人话。
 * @param status git porcelain 状态
 * @returns 文案
 */
function changeStatusLabel(status: string): string {
  const key = status.trim().toUpperCase();
  if (key === 'M') return t('修改');
  if (key === 'A') return t('新增');
  if (key === 'D') return t('删除');
  if (key === 'R') return t('重命名');
  if (key === '??') return t('未跟踪');
  return key === '' ? t('变更') : key;
}

/**
 * 项目头：标题 / 分支与变更计数（错误态不在这里重复成红色 chip）。
 * @param props 路径与变更状态
 * @returns 头部节点
 */
function WorkbenchHead(props: {
  readonly path: string;
  readonly changes: WorkspaceChangeState;
}): React.ReactElement {
  const { path, changes } = props;
  const brief = changes.brief;
  const dirty = brief?.files.length ?? 0;
  return (
    <header className="wb-head">
      <h2 className="wb-title" title={path}>
        {workspaceName(path)}
      </h2>
      <div className="wb-chips">
        {brief?.branch === undefined ? null : (
          <span className="wb-chip wb-chip--branch" title={t('当前分支')}>
            {icon('workflow', { size: 12 })}
            {brief.branch}
          </span>
        )}
        {changes.loading ? <span className="wb-chip">{t('读取变更…')}</span> : null}
        {!changes.loading && changes.error === null && dirty > 0 ? (
          <span className="wb-chip wb-chip--dirty" title={t('未提交的变更文件数')}>
            {t('{n} 个变更', { n: dirty })}
          </span>
        ) : null}
        {/* 干净态只在下方「工作区变更」说一次（§5.6）：页头再挂一枚「工作区干净」
            是同屏重复，留白比重复状态更安静；有变更时页头仍给「N 个变更」快览。 */}
      </div>
    </header>
  );
}

/**
 * 任务累计：回合数、工具调用数、失败数（没有数据整项不显示；失败与过程折叠同源）。
 * @param props 事件与可选的会话摘要覆盖值
 * @returns 累计行；无数据时 null
 */
function ReceiptLine(props: {
  readonly events: readonly ThreadEvent[];
  readonly turns?: number | undefined;
}): React.ReactElement | null {
  const stats = React.useMemo(() => TaskState.processStats(props.events), [props.events]);
  const brief = React.useMemo(() => SessionBrief.from(props.events), [props.events]);
  const turns = Math.max(stats.turns, props.turns ?? 0);
  const tools = stats.tools;
  const failures = stats.failures;
  if (turns === 0 && tools === 0 && failures === 0) return null;
  return (
    <div className="wb-receipt" aria-label={t('任务累计')} title={t('任务累计')}>
      {turns > 0 ? (
        <span className="wb-metric">
          <b>{turns}</b> {t('回合')}
        </span>
      ) : null}
      {tools > 0 ? (
        <span className="wb-metric">
          <b>{tools}</b> {t('工具')}
        </span>
      ) : null}
      {failures > 0 ? (
        <span className="wb-metric wb-metric--fail" title={t('本轮失败步骤数')}>
          <b>{failures}</b> {t('步骤失败')}
        </span>
      ) : null}
      {brief.costUsd === undefined || brief.costUsd <= 0 ? null : (
        <span
          className="wb-metric wb-cost"
          title={
            ModelPricing.serverActive()
              ? t('估算：按服务端价表（内核价表），未知单价的模型不计入，仅供量级参考，不是账单。')
              : t(
                  '估算：按内置参考价（{date} 快照），未知单价的模型不计入，仅供量级参考，不是账单。',
                  { date: PRICES_AS_OF },
                )
          }
        >
          ≈ {ModelPricing.formatUsd(brief.costUsd)} · {t('估算')}
        </span>
      )}
    </div>
  );
}

/**
 * 本会话上下文余量预测行（参考值，宁缺毋滥）。
 * @param props 已加载事件与最近一次上下文快照
 * @returns 预测行；不可估时 null
 */
function ContextForecastLine(props: {
  readonly events: readonly ThreadEvent[];
  readonly context: SessionContextStat | undefined;
}): React.ReactElement | null {
  const { events, context } = props;
  if (context === undefined) return null;
  const forecast = ContextForecast.estimate(events, context.windowTokens, context.usedTokens);
  if (forecast === null) return null;
  const { remainingTurns, samples, medianDelta } = forecast;
  if (remainingTurns < 1 || remainingTurns > 200 || samples < 2) {
    return null;
  }
  return (
    <div
      className="wb-forecast"
      title={t('上下文已用 {used} / {limit} token；按最近 {n} 轮增量估算（每轮约 {tokens} token），压缩 / 长附件会改变走势，仅作参考。', {
        used: TOKENS.compact(context.usedTokens),
        limit: TOKENS.compact(context.windowTokens),
        n: samples,
        tokens: TOKENS.compact(medianDelta),
      })}
    >
      {t('按近 {n} 轮增速，大约还能再撑 {m} 轮', {
        n: samples,
        m: remainingTurns,
      })}
    </div>
  );
}

/**
 * 工作区变更清单（最多 4 行）；错误态只保留一个清晰错误块 + 重试 + 可展开原因。
 * @param props 变更状态与打开回调
 * @returns 变更区
 */
function WorkspaceChanges(props: {
  readonly changes: WorkspaceChangeState;
  readonly onOpenFile: (path: string) => void;
  readonly onOpenChanges: () => void;
}): React.ReactElement {
  const { changes, onOpenFile, onOpenChanges } = props;
  const brief: WorkspaceChangeBrief | undefined = changes.brief;
  const files = (brief?.files ?? []).slice(0, MAX_ROWS);
  return (
    <section className="wb-sec" aria-labelledby="wb-changes-title">
      <div className="wb-sec-head">
        <h3 className="wb-sec-title" id="wb-changes-title">
          {t('工作区变更')}
        </h3>
        {changes.error === null && !changes.loading ? (
          <button type="button" className="wb-sec-action" onClick={onOpenChanges}>
            {t('全部变更')}
          </button>
        ) : null}
      </div>
      {changes.loading ? (
        <div className="wb-skeleton" aria-label={t('正在读取变更…')}>
          <span />
          <span />
        </div>
      ) : changes.error !== null ? (
        <div className="wb-error" role="alert">
          <p className="wb-note wb-note--error">
            {t('无法读取变更')} ·{' '}
            <button type="button" className="wb-retry" onClick={changes.reload}>
              {t('重试')}
            </button>
          </p>
          <details className="wb-error-detail">
            <summary>{t('原因')}</summary>
            <pre>{changes.error}</pre>
          </details>
        </div>
      ) : files.length === 0 ? (
        <p className="wb-note">{t('工作区干净')}</p>
      ) : (
        <div className="wb-list">
          {files.map((file) => (
            <button
              key={file.path}
              type="button"
              className="wb-row"
              title={file.path}
              onClick={() => onOpenFile(file.path)}
            >
              <span className="wb-change-badge">{changeStatusLabel(file.status)}</span>
              <span className="wb-row-main">
                <span className="wb-row-title wb-row-path">{file.path}</span>
                <span className="wb-row-meta">
                  {file.additions > 0 ? <span className="wb-add">+{file.additions}</span> : null}
                  {file.deletions > 0 ? <span className="wb-del">−{file.deletions}</span> : null}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * 右栏任务旁注（任务收据）。
 * @param props 组件入参
 * @returns 旁注节点
 */
export function WorkbenchHome(props: WorkbenchHomeProps): React.ReactElement {
  const changes = useWorkspaceChangeBrief(props.api, props.workspaceEpoch);
  const stats = React.useMemo(() => SessionBrief.from(props.events), [props.events]);
  const current = props.currentSession;
  if (props.isNewTask === true) {
    return (
      <div className="wb-home wb-home--new">
        <section className="wb-sec">
          <h3 className="wb-sec-title">{t('任务旁注')}</h3>
          <p className="wb-note">{t('任务开始后，这里会出现本轮结果、变更和上下文。')}</p>
        </section>
      </div>
    );
  }
  return (
    <div className="wb-home">
      <WorkbenchHead path={props.workspacePath} changes={changes} />
      <ReceiptLine events={props.events} turns={current?.turns} />
      <ContextForecastLine events={props.events} context={stats.context} />
      <WorkspaceChanges
        changes={changes}
        onOpenFile={props.onOpenFile}
        onOpenChanges={props.onOpenChanges}
      />
    </div>
  );
}

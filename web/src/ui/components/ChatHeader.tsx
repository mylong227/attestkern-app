// 任务头（设计 §5.1）：项目 chip + 任务标题（h1，可重命名）+ 唯一状态胶囊 + 阅读层切换。
// 取代旧「标题 + 时长 + 忙碌徽标」的三份重复：状态与计时只在页头出现一次。
// 兼容旧调用：未传 `status` 时保留旧的 duration / busy 渲染（组件测试与旧宿主仍可用）。

import * as React from 'react';
import { icon } from '../kit/Icon.tsx';
import { PathJoiner } from '../models/PathJoiner.ts';
import { t } from '../i18n/I18n.ts';
import { TASK_PHASE } from '../models/TaskState.ts';
import type { TaskStatusView } from '../models/TaskState.ts';

/** 中栏视图（对话流 / 证据轨迹）。 */
export type ChatViewKind = 'chat' | 'trace';

/** ChatHeader 组件的入参。 */
export interface ChatHeaderProps {
  /** 当前任务标题（未命名任务显示占位）。 */
  title: string;
  /** 当前项目绝对路径（项目 chip；空串不渲染项目段）。 */
  projectPath?: string;
  /** 回合进行中（旧渲染路径的忙碌徽标；新路径以 status.running 为准）。 */
  busy: boolean;
  /** 旧渲染路径：当前会话时长文案（未传 status 时使用）。 */
  duration?: string;
  /** 旧渲染路径：时长展示态。 */
  durationState?: 'running' | 'done';
  /** 新渲染路径：唯一状态胶囊视图（设计 §5.1）。 */
  status?: TaskStatusView;
  /** 重命名任务（Enter 保存、Esc 取消、空标题回退原值）。 */
  onRename?: (title: string) => void;
  /** 重命名编辑态的身份键（切会话即重置编辑框，防止旧草稿写到新任务；缺省退回 title）。 */
  renameIdentity?: string;
  /** 当前视图。 */
  view: ChatViewKind;
  /** 切换视图。 */
  onView: (v: ChatViewKind) => void;
  /** 打开左栏抽屉（仅窄屏渲染）。 */
  onToggleLeft?: () => void;
  /** 打开设置（移动端顶栏入口；桌面走左栏页脚，不重复渲染）。 */
  onOpenSettings?: () => void;
  /** 切换右栏（桌面=收起/展开面板；移动=抽屉）。未提供则不渲染。 */
  onToggleRight?: () => void;
  /** 右栏当前是否处于收起态（切换按钮的高亮/文案）。 */
  rightCollapsed?: boolean;
  /** 是否处于专注模式（左右栏已隐藏）。 */
  focusMode?: boolean;
  /** 进入 / 退出专注模式（与快捷键共用同一控制器方法）。 */
  onToggleFocus?: () => void;
  /** 项目 chip 点击（新任务态可点切换项目；提供后 chip 渲染为按钮）。 */
  onPickProject?: () => void;
}

/** 「对话 / 证据」两个阅读层的静态清单（渲染顺序即展示顺序）。 */
const VIEWS: readonly { key: ChatViewKind; label: string }[] = [
  { key: 'chat', label: '对话' },
  { key: 'trace', label: '证据' },
];

/**
 * 「对话 / 证据」视图标签（WAI-ARIA Tabs：tablist / tab + aria-selected + roving tabindex）。
 * 键盘模型（APG）：←/→/↑/↓ 环绕切换视图、Home/End 到首尾；自动激活。
 * @param props 当前视图与切换回调
 * @returns 标签组节点
 */
function ViewTabs(props: {
  view: ChatViewKind;
  onView: (v: ChatViewKind) => void;
}): ReactElement {
  const { view, onView } = props;
  const tabRefs = React.useRef<Array<HTMLButtonElement | null>>([]);

  const onTabKey = (e: React.KeyboardEvent, index: number): void => {
    let next = index;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (index + 1) % VIEWS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      next = (index - 1 + VIEWS.length) % VIEWS.length;
    } else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = VIEWS.length - 1;
    else return;
    e.preventDefault();
    const target = VIEWS[next];
    if (target === undefined) return;
    onView(target.key);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="chat-tabs" role="tablist" aria-label={t('中栏视图')}>
      {VIEWS.map((v, index) => (
        <button
          key={v.key}
          ref={(el) => {
            tabRefs.current[index] = el;
          }}
          role="tab"
          aria-selected={view === v.key ? 'true' : 'false'}
          tabIndex={view === v.key ? 0 : -1}
          className={'chat-tab' + (view === v.key ? ' active' : '')}
          onClick={() => onView(v.key)}
          onKeyDown={(e: React.KeyboardEvent) => onTabKey(e, index)}
        >
          {t(v.label)}
        </button>
      ))}
    </div>
  );
}

/**
 * 可重命名标题：默认展示 h1；hover/聚焦出现重命名入口，Enter 保存、Esc 取消。
 * @param props 标题与提交回调
 * @returns 标题区节点
 */
function TitleBlock(props: {
  title: string;
  fallback: string;
  onRename?: (title: string) => void;
}): ReactElement {
  const { title, fallback, onRename } = props;
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState(title);
  // Enter 提交后卸载输入框在部分浏览器仍会补一次 blur：用 ref 保证一次编辑只提交一回。
  const editingRef = React.useRef(false);
  React.useEffect(() => {
    setDraft(title);
  }, [title]);
  const shown = title === '' ? fallback : title;
  const startEdit = (): void => {
    editingRef.current = true;
    setDraft(title);
    setEditing(true);
  };
  const cancelEdit = (): void => {
    editingRef.current = false;
    setDraft(title);
    setEditing(false);
  };
  const commit = (): void => {
    if (!editingRef.current) return;
    editingRef.current = false;
    const next = draft.trim();
    setEditing(false);
    if (next === '' || next === title) {
      setDraft(title);
      return;
    }
    onRename?.(next);
  };
  if (editing) {
    return (
      <input
        className="chat-title-input"
        aria-label={t('任务标题')}
        value={draft}
        autoFocus
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancelEdit();
          }
        }}
      />
    );
  }
  return (
    <div className="chat-title-wrap">
      <h1 className="chat-title" title={shown}>
        {shown}
      </h1>
      {onRename === undefined ? null : (
        <button
          type="button"
          className="chat-rename"
          aria-label={t('重命名任务')}
          title={t('重命名任务')}
          onClick={startEdit}
        >
          {icon('pencil', { size: 12 })}
        </button>
      )}
    </div>
  );
}

/**
 * 任务头。
 * @param props 组件入参
 * @returns 任务头节点
 */
export function ChatHeader(props: ChatHeaderProps): ReactElement {
  const { title, projectPath, busy, view, onView, onToggleLeft, onToggleRight, rightCollapsed } = props;
  const { focusMode, onToggleFocus, onOpenSettings, status, onRename, renameIdentity, onPickProject } = props;
  const project =
    projectPath === undefined || projectPath === '' ? '' : PathJoiner.basename(projectPath);
  const showTabs = status === undefined ? true : status.showTabs;
  const fallback =
    status !== undefined && (status.phase === TASK_PHASE.NEW || status.phase === TASK_PHASE.DRAFT)
      ? t('新任务')
      : t('新会话');
  return (
    <div className={'chat-head' + (status?.running === true ? ' is-running' : '')}>
      {onToggleLeft === undefined ? null : (
        <button
          className="iconbtn mob-only"
          title={t('会话侧栏')}
          aria-label={t('打开会话侧栏')}
          onClick={onToggleLeft}
        >
          {icon('menu', { size: 16 })}
        </button>
      )}
      {onOpenSettings === undefined ? null : (
        <button
          className="iconbtn mob-only"
          title={t('设置')}
          aria-label={t('打开设置')}
          onClick={onOpenSettings}
        >
          {icon('gear', { size: 16 })}
        </button>
      )}
      {project === '' && onPickProject === undefined ? null : project === '' ? (
        // 新任务态且尚未选择项目（设计 §4.2）：页头给出「未选择项目」入口，不假装可发送。
        <button
          type="button"
          className="chat-project chat-project--none"
          title={t('未选择项目')}
          onClick={onPickProject}
        >
          <span className="chat-project-ico" aria-hidden="true">
            {icon('folder', { size: 14 })}
          </span>
          {t('未选择项目')}
        </button>
      ) : onPickProject === undefined ? (
        <span className="chat-project" title={projectPath}>
          <span className="chat-project-ico" aria-hidden="true">
            {icon('folder', { size: 14 })}
          </span>
          {project}
          <span className="chat-slash" aria-hidden="true">
            {' / '}
          </span>
        </span>
      ) : (
        // 新任务态的项目 chip：可点切换项目（title 给完整绝对路径）。
        <button
          type="button"
          className="chat-project"
          title={t('切换项目（当前：{path}）', { path: projectPath ?? '' })}
          onClick={onPickProject}
        >
          <span className="chat-project-ico" aria-hidden="true">
            {icon('folder', { size: 14 })}
          </span>
          {project}
          <span className="chat-slash" aria-hidden="true">
            {' / '}
          </span>
        </button>
      )}
      <TitleBlock
        key={renameIdentity ?? title}
        title={title}
        fallback={fallback}
        {...(onRename === undefined ? {} : { onRename })}
      />
      {status === undefined ? (
        <>
          {props.duration === undefined || props.duration === '' ? null : (
            <span
              className={
                'chat-duration' +
                (props.durationState === 'running' ? ' chat-duration-running' : '')
              }
              role="status"
              aria-live="off"
            >
              {props.duration}
            </span>
          )}
          {busy ? (
            <span className="chat-busy" role="status">
              <span className="wi-dot" aria-hidden="true"></span>{t('任务进行中')}
            </span>
          ) : null}
        </>
      ) : (
        <>
          <span
            className={'chat-pill chat-pill--' + status.tone + (status.running ? ' is-run' : '')}
            role="status"
            aria-live="off"
          >
            {status.running ? <span className="chat-pill-dot wi-dot" aria-hidden="true"></span> : null}
            <span className="chat-pill-label">{status.label}</span>
            {status.time === '' ? null : <span className="chat-pill-time">{status.time}</span>}
          </span>
          {status.failures > 0 ? (
            <span className="chat-pill chat-pill--err" title={t('本轮有 {n} 个步骤失败', { n: status.failures })}>
              {t('{n} 个步骤失败', { n: status.failures })}
            </span>
          ) : null}
        </>
      )}
      <span className="flex-spacer" aria-hidden="true"></span>
      {showTabs ? <ViewTabs view={view} onView={onView} /> : null}
      <span className="flex-spacer" aria-hidden="true"></span>
      {onToggleFocus === undefined ? null : (
        <button
          className="iconbtn chat-focus-toggle"
          title={
            focusMode === true
              ? t('退出专注模式（Ctrl/Cmd+Shift+F）')
              : t('进入专注模式（Ctrl/Cmd+Shift+F）')
          }
          aria-label={focusMode === true ? t('退出专注模式') : t('进入专注模式')}
          aria-pressed={focusMode === true}
          onClick={onToggleFocus}
        >
          {icon('focus', { size: 15 })}
        </button>
      )}
      {onToggleRight === undefined ? null : (
        <button
          className="iconbtn chat-panel-toggle"
          title={rightCollapsed ? t('展开功能面板（Ctrl/Cmd+Shift+E）') : t('收起功能面板（Ctrl/Cmd+Shift+E）')}
          aria-label={rightCollapsed ? t('展开功能面板') : t('收起功能面板')}
          aria-expanded={rightCollapsed ? 'false' : 'true'}
          onClick={onToggleRight}
        >
          {rightCollapsed ? '«' : '»'}
        </button>
      )}
      {status?.running === true ? <span className="chat-progress" aria-hidden="true" /> : null}
    </div>
  );
}

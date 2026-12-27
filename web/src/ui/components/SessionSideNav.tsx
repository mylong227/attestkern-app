// 左栏一等导航：新建任务一颗按钮。
//
// 2026-12-27（用户截图圈注）：自动化 / 插件市场两个一级入口退场——右栏面板仍有
// 完整功能（插件另可从输入区「＋」菜单进入），侧栏只留最高频的「新建任务」。
//
// 纯展示（函数组件范式）：只画按钮，行为全由宿主回调注入；图标条态只留图标。
// 注释里的口径保持原样——它们是「为什么长这样」的唯一记录，不要删。

import { icon } from '../kit/Icon.tsx';
import { t } from '../i18n/I18n.ts';

/**
 * 新建会话的平台快捷键文案（与 KeyboardShortcuts 的 Ctrl/Cmd+N 同一口径）。
 * @returns `⌘N`（Mac）或 `Ctrl+N`
 */
function newChatKbd(): string {
  return /Mac|iPod|iPhone|iPad/.test(navigator.platform) ? '⌘N' : 'Ctrl+N';
}

/** SessionSideNav 组件的入参。 */
export interface SessionSideNavProps {
  /** 左栏是否已收成图标条（收起时只留图标）。 */
  readonly rail: boolean;
  /** 新建会话。 */
  readonly onNew: () => void;
}

/**
 * 左栏一等导航：新建任务。
 * @param props 组件入参
 * @returns 导航节点
 */
export function SessionSideNav(props: SessionSideNavProps): ReactElement {
  const { rail, onNew } = props;
  const kbd = newChatKbd();
  return (
    <>
      {/* 新建任务：截图式一等按钮 + 快捷键提示（与 KeyboardShortcuts 的 Ctrl/Cmd+N 同一口径）。 */}
      <button
        className={rail ? 'new-chat compact' : 'new-chat'}
        onClick={onNew}
        title={t('新建会话')}
        // 可访问名必须包含全部可见文字（WCAG 2.5.3：aria-hidden 的 kbd 提示也算可见文本）。
        aria-label={`${t('新建任务')} ${kbd}`}
      >
        <span className="nc-ico" aria-hidden="true">
          {icon('plus', { size: 15 })}
        </span>
        {rail ? null : <span>{t('新建任务')}</span>}
        {rail ? null : (
          <span className="nc-kbd" aria-hidden="true">
            {kbd}
          </span>
        )}
      </button>
    </>
  );
}

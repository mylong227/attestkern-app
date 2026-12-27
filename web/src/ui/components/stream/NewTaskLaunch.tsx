// 新任务首屏（设计 §4.2）：起点示例 + 无项目提示。
// 2026-12-27（用户截图圈注）：「NEW TASK / 新任务 / 把目标说清楚…」标题区退场——
// 任务头（ChatHeader）已有「新任务」标题，同屏两份标题是重复信息。
// 大输入区与运行设定由同一个 Composer 在 `.is-new-task` 版式下承担（停靠后保持同一实例与焦点）。

import type { ReactElement } from 'react';
import { t } from '../../i18n/I18n.ts';
import { StarterTasks } from '../../models/StarterTasks.ts';

/** 新任务首屏提示区入参。 */
export interface NewTaskIntroProps {
  /** 当前项目绝对路径（空串 = 尚未选择项目）。 */
  readonly workspacePath?: string;
}

/**
 * 新任务首屏提示：没有项目时给出「先选择项目」而不是假装可发送；有项目时整段不渲染。
 * @param props 组件入参
 * @returns 提示节点
 */
export function NewTaskIntro(props: NewTaskIntroProps): ReactElement {
  const noProject = props.workspacePath === undefined || props.workspacePath === '';
  if (!noProject) return <section className="launch" aria-hidden="true"></section>;
  return (
    <section className="launch" aria-label={t('新任务')}>
      <div className="launch-noproject" role="status">
        <strong>{t('先选择项目')}</strong>
        <span>{t('在左栏选择一个项目后再开始任务；不会把任务发送到空目录。')}</span>
      </div>
    </section>
  );
}

/** 起点示例入参。 */
export interface NewTaskStartersProps {
  /** 把示例填进输入框（永不自动发送）。 */
  readonly onUseStarter?: ((text: string) => void) | undefined;
}

/**
 * 起点示例：四条既有 starter，点击只填入输入框（为空替换、已有草稿追加），永不自动发送。
 * @param props 组件入参
 * @returns 示例行；没有回填回调时不渲染
 */
export function NewTaskStarters(props: NewTaskStartersProps): ReactElement | null {
  const { onUseStarter } = props;
  if (onUseStarter === undefined) return null;
  return (
    <div className="launch-starters" aria-label={t('起点示例')}>
      <span className="launch-starters-label">{t('起点')}</span>
      {StarterTasks.list().map((task) => (
        <button
          key={task.label}
          type="button"
          className="starter-chip"
          title={t(task.prompt)}
          onClick={() => onUseStarter(t(task.prompt))}
        >
          {/* 美化稿：示例前的 accent 圆点，hover 提亮放大——纯装饰。 */}
          <i className="starter-dot" aria-hidden="true"></i>
          {t(task.label)}
        </button>
      ))}
    </div>
  );
}

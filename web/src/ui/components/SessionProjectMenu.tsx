// 项目卡右键菜单：新建线程 / 打开目录 / 移除项目（只移除列表记录，不删文件与会话）。
//
// 与会话行菜单共用 `useContextMenu`（定位、点空白关闭、键盘漫游），差异只在菜单项与动作。

import { PathJoiner } from '../models/PathJoiner.ts';
import { t } from '../i18n/I18n.ts';
import type { ContextMenuState } from './session/UseContextMenu.ts';

/** 项目卡菜单可执行的动作。 */
interface SessionProjectMenuActions {
  /** 在指定项目新建线程。 */
  readonly onNew: (path: string) => void;
  /** 在系统文件管理器中打开项目目录。 */
  readonly onReveal: (path: string) => void;
  /** 从项目列表移除（服务端只删记录）。 */
  readonly onRemove: (path: string) => void;
}

/** SessionProjectMenu 组件的入参。 */
export interface SessionProjectMenuProps {
  /** 菜单状态（锚点 / 实际坐标 / 元素引用 / 关闭）。 */
  readonly menu: ContextMenuState;
  /** 当前项目清单（锚点路径被移除后菜单自动不渲染）。 */
  readonly projects: readonly string[];
  /** 菜单项动作。 */
  readonly actions: SessionProjectMenuActions;
}

/**
 * 项目卡右键菜单（fixed 定位；锚点失效时整块不渲染）。
 * @param props 菜单状态、项目清单与动作
 * @returns 菜单节点；未打开或锚点项目已不存在时为 null
 */
export function SessionProjectMenu(props: SessionProjectMenuProps): ReactElement | null {
  const { menu } = props;
  const anchor = menu.anchor;
  const path = anchor === null ? undefined : props.projects.find((p) => p === anchor.id);
  if (anchor === null || path === undefined) return null;
  const name = PathJoiner.basename(path);

  /** 先收起菜单再执行动作（菜单项点完不应残留）。 */
  const run = (action: (target: string) => void): void => {
    menu.close();
    action(path);
  };

  return (
    <div
      className="row-menu"
      ref={menu.menuRef}
      role="menu"
      aria-label={t('项目操作')}
      style={{
        left: (menu.pos?.x ?? anchor.x) + 'px',
        top: (menu.pos?.y ?? anchor.y) + 'px',
        visibility: menu.pos === null ? 'hidden' : 'visible',
      }}
    >
      <button role="menuitem" onClick={() => run(props.actions.onNew)}>
        {t('在 {name} 新建线程', { name })}
      </button>
      <button role="menuitem" onClick={() => run(props.actions.onReveal)}>
        {t('打开项目目录')}
      </button>
      <button role="menuitem" className="danger" onClick={() => run(props.actions.onRemove)}>
        {t('移除项目…')}
      </button>
    </div>
  );
}

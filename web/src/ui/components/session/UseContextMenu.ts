// 右键菜单的通用状态：锚点 / 贴边翻转 / 点空白与滚动关闭 / 打开即落焦。
//
// 为什么抽出来（2026-11-28「项目卡右键菜单」）：会话行菜单与项目卡菜单是同一套浮层行为
// （量宽高夹进视口、点菜单外关闭、↑↓ 键盘漫游）。第二份复制就是两份会各自演化的事故源，
// 故把状态与定位收成这里，`SessionPanel.useRowMenu` 与项目菜单共同复用。

import * as React from 'react';
import { MenuPlacement } from '../../models/MenuPlacement.ts';
import { useRowMenuKeyboard } from '../UseRowMenuKeyboard.ts';

/** 右键菜单锚点（标识 + 视口坐标）。 */
interface ContextMenuAnchor {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

/** useContextMenu 的配置。 */
export interface ContextMenuOptions {
  /** 由锚点 + 菜单元素算实际左缘 x（缺省直接用鼠标 x）。 */
  readonly offsetLeft?: (anchor: ContextMenuAnchor, menu: HTMLElement) => number;
  /** 关闭时归还焦点的定位属性名（缺省 `data-session-id`）。 */
  readonly restoreAttribute?: string;
  /** 影响菜单尺寸的重排标记（如展开子分组）；值变化即重新贴边。 */
  readonly layoutKey?: unknown;
}

/** 右键菜单的状态与动作。 */
export interface ContextMenuState {
  /** 菜单锚点（null 表示未打开）。 */
  readonly anchor: ContextMenuAnchor | null;
  /** 菜单**实际**左上角坐标（由 MenuPlacement 贴边翻转算出；null = 尚未测量）。 */
  readonly pos: { readonly x: number; readonly y: number } | null;
  /** 菜单元素（量它的真实宽高用于翻转判定）。 */
  readonly menuRef: React.RefObject<HTMLDivElement | null>;
  /** 在指定坐标处打开菜单。 */
  readonly open: (id: string, x: number, y: number) => void;
  /** 关闭菜单。 */
  readonly close: () => void;
}

/**
 * 通用右键菜单状态：锚点、贴边翻转、点空白 / 滚动关闭、打开即落焦。
 * @param options 定位偏移、焦点归还属性与重排标记
 * @returns 菜单状态与动作
 */
export function useContextMenu(options: ContextMenuOptions = {}): ContextMenuState {
  const { offsetLeft, restoreAttribute, layoutKey } = options;
  const [anchor, setAnchor] = React.useState<ContextMenuAnchor | null>(null);
  const [pos, setPos] = React.useState<{ readonly x: number; readonly y: number } | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);

  const close = React.useCallback((): void => setAnchor(null), []);
  const open = React.useCallback((id: string, x: number, y: number): void => {
    setAnchor({ id, x, y });
  }, []);

  // 右键菜单：点空白处 / 滚动即关闭（菜单 fixed 定位，滚动后位置就错了）。
  React.useEffect(() => {
    if (anchor === null) return;
    const onEvent = (e: Event): void => {
      // 菜单内部点击（如展开「配置」分组）不算“点空白处”，否则分组刚展开就被关掉。
      const el = menuRef.current;
      if (el !== null && e.target instanceof Node && el.contains(e.target)) return;
      setAnchor(null);
    };
    window.addEventListener('click', onEvent);
    window.addEventListener('scroll', onEvent, true);
    return () => {
      window.removeEventListener('click', onEvent);
      window.removeEventListener('scroll', onEvent, true);
    };
  }, [anchor]);
  useRowMenuKeyboard(
    anchor,
    menuRef,
    restoreAttribute === undefined ? {} : { restoreAttribute },
  ); // W5 收口：菜单 roving（打开落焦/↑↓/Home/End/归还宿主焦点）。

  // 贴边翻转：量出菜单真实宽高后把它夹进视口（贴近右下角时向左/向上翻，永不溢出屏幕边缘）。
  // 先隐藏后定位，避免用户看到「先在鼠标处闪一下再跳走」。
  React.useLayoutEffect(() => {
    if (anchor === null) {
      setPos(null);
      return;
    }
    const el = menuRef.current;
    if (el === null) return;
    const anchorX = offsetLeft === undefined ? anchor.x : offsetLeft(anchor, el);
    const p = MenuPlacement.clamp(
      anchorX,
      anchor.y,
      { w: el.offsetWidth, h: el.offsetHeight },
      { w: window.innerWidth, h: window.innerHeight },
    );
    setPos((prev) => (prev !== null && prev.x === p.x && prev.y === p.y ? prev : p));
  }, [anchor, offsetLeft, layoutKey]);

  return { anchor, pos, menuRef, open, close };
}

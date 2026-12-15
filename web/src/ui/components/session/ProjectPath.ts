// 项目卡的 DOM 落点标识（与行菜单的 `data-session-id` 同构）。
//
// 右键菜单关闭时要按它把焦点还给对应项目卡；属性名收成单一来源，避免「卡片写的与菜单找的」
// 两个字符串漂移后静默失效。

/** 项目卡上的路径属性名。 */
export const PROJECT_PATH_ATTRIBUTE = 'data-project-path';

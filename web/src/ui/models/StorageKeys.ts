// web 端 localStorage/sessionStorage 键注册表（2026-11-20 批次五 5.3；2026-12-15 全覆盖）。
//
// 为什么收口：键名此前靠 `attestkern-*` 前缀惯例各自声明——同族的 `attestkern-left-width`
// 在 LayoutController 里写两遍（读 + 写）、`attestkern-locale` / `attestkern-theme` 各自在
// 偏好模型里私有常量。改一个键名要跨文件人肉同步，漏一处就是「用户设置每次都重置」这种
// 只在真机上才发现的缺陷。本文件是**键名单一真源**，所有读写点都从这里取。
//
// 为什么放 web 而不是 contracts：这些键是本机浏览器存储的实现细节，服务端与桌面壳都不消费
// （桌面用 electron-store / 会话 cookie），放进共享包只会让契约面背上前端私事。
//
// 值语义分层（注释随键说明）：
//   · 服务端派生缓存：可随时丢弃，读不到就回 RPC；
//   · 本机偏好：撤销即回默认；
//   · 本机数据：撤销即丢失用户输入（草稿）；
//   · 诊断留存：只用于把现场带回来。

/** 服务端派生缓存：可用模型清单（catalog RPC 返回前首屏回落）。 */
export const MODEL_OPTIONS = 'attestkern-model-options';
/** 服务端派生缓存：当前厂商展示名。 */
export const PROVIDER_LABEL = 'attestkern-provider-label';
/** 服务端派生缓存：每模型推理档位表（adaptive-reasoning）。 */
export const EFFORTS_BY_MODEL = 'attestkern-efforts-by-model';

/** 本机偏好：界面语言（`zh` / `en`）。 */
export const LOCALE = 'attestkern-locale';
/** 本机偏好：明暗主题。 */
export const THEME = 'attestkern-theme';
/** 本机偏好：主题色方案。 */
export const THEME_SCHEME = 'attestkern-theme-scheme';
/** 本机偏好：聊天发送模式（`queue` 排队 / `steer` 插话）。 */
export const CHAT_MODE = 'attestkern-chat-mode';
/** 本机偏好：左栏宽度（px，字符串数字）。 */
export const LEFT_WIDTH = 'attestkern-left-width';
/** 本机偏好：右栏宽度（px，字符串数字）。 */
export const RIGHT_WIDTH = 'attestkern-right-width';
/** 本机偏好：右栏是否收起（`'1'` 收起 / `''` 展开）。 */
export const RIGHT_COLLAPSED = 'attestkern-right-collapsed';
/** 本机偏好：会话列表显示范围（`current` / `all`）。 */
export const SESSIONS_SCOPE = 'attestkern-sessions-scope';

/** 本机数据：输入框草稿（按会话 id 索引，超上限按插入序淘汰）。 */
export const COMPOSER_DRAFTS = 'attestkern-composer-drafts';

/** 诊断留存（sessionStorage）：最近一次渲染崩溃现场（组件栈），不跨标签页。 */
export const LAST_RENDER_ERROR = 'attestkern-last-render-error';

/**
 * 本机偏好键是否「按会话/按面板」分片（这类键的读写点必须经本注册表，不许拼后缀）。
 *
 * 目前只有宽度两键与收起态属于「布局族」，改布局相关代码时对着它核对一遍即可。
 */
export const LAYOUT_KEYS: readonly string[] = [LEFT_WIDTH, RIGHT_WIDTH, RIGHT_COLLAPSED];

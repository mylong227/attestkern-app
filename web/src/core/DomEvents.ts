// 跨模块自定义 DOM 事件名注册表（2026-12-15 硬编码收口）。
//
// 为什么集中：三个 `attestkern:*` 事件此前是**生产点与订阅点各写一份字面量**
// （`main.ts` 派发 → `AppController` 订阅；`ApiClient` 派发 → `authRequiredBanner` 订阅）。
// 字符串拼错不会报错——只会表现为「横幅永远不弹」「令牌更新后 WSS 不重连」，且两处名字
// 不一致时只有真机上才看得见。事件名是跨模块的**隐式契约**，必须单一声明。
//
// 为什么不在 contracts：这些事件只在浏览器文档内传递（`window.dispatchEvent`），
// 服务端与桌面壳不消费，放进共享包会让契约面背上前端私事。

/**
 * 自定义事件名（`window.addEventListener` / `dispatchEvent`）。
 *
 * `@fires` 注释标出派发点，改名前对着清单核对订阅点。
 */
export const DOM_EVENT = {
  /**
   * 鉴权失效（401）：服务端要求令牌。
   * @fires core/ApiClient.ts（收到 401 时）
   * @listens ui/authRequiredBanner.ts（弹「需要访问令牌」横幅）
   */
  authRequired: 'attestkern:auth-required',
  /**
   * 访问令牌已更新：需要重建凭据相关连接（SSE / WS）。
   * @fires ui/authRequiredBanner.ts（用户提交令牌后）
   * @listens ui/controllers/AppController.ts（重建流）
   */
  tokenUpdated: 'attestkern:token-updated',
  /**
   * 未处理的 Promise 拒绝：顶层兜底，带出可读原因。
   * @fires main.ts（window 级 unhandledrejection 监听）
   * @listens ui/controllers/AppController.ts（记事件流 + 提示）
   */
  unhandledRejection: 'attestkern:unhandled-rejection',
} as const;

/** 自定义事件名联合。 */
export type DomEventName = (typeof DOM_EVENT)[keyof typeof DOM_EVENT];

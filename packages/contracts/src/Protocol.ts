/**
 * 自有 HTTP/SSE 协议面的**单一声明**（2026-12-15）。
 *
 * 为什么集中：路由字符串散在六处——服务端分发（`HttpServer`）、鉴权白名单
 * （`ServerAuthGuard`）、预览源（`PreviewServer` 的 `/rpc` 注释与判据）、前端客户端
 * （`ApiClient`/`EventStream`）、Vite 代理（`web/vite.config.ts`）、以及判据里的锚点。
 * 改一条路由要改六处，漏一处就是「代理把 `/events` 转给了 `/event`」这种只在运行时
 * 才炸的缺陷。同理，`jsonrpc: '2.0'` 与 `Bearer` 前缀各写一遍，拼错就是静默 401。
 *
 * 范围：**本产品自己的协议面**。外部服务（GitHub API / OIDC / 各家模型供应商）的
 * 路径与头名属于对方的契约，不在此声明——它们跟着对方版本走，集中反而会误导。
 */

/** 自有 HTTP 路由（服务端分发 + 鉴权白名单 + 前端客户端 + Vite 代理共用）。 */
export const ROUTE = {
  /** JSON-RPC 端点（POST）。 */
  rpc: '/rpc',
  /** SSE 事件流（GET）。 */
  events: '/events',
  /** 工作区文件下载/预览（GET，前缀匹配 `/files/...`）。 */
  files: '/files',
  /** 存活探针（GET，免鉴权）。 */
  healthz: '/healthz',
  /** 就绪探针（GET，免鉴权）。 */
  readyz: '/readyz',
  /** 浏览器会话交换（POST；带一次性 bootstrap 或 CLI Bearer）。 */
  authSession: '/auth/session',
  /** 浏览器会话注销（POST）。 */
  authLogout: '/auth/logout',
  /** Prometheus 指标（GET）。 */
  metrics: '/metrics',
  /** 脱敏本地诊断摘要（GET；需与 RPC 相同的鉴权，不公开）。 */
  diagnostics: '/diagnostics',
} as const;

/** 路由名。 */
export type RouteName = keyof typeof ROUTE;

/** `files` 前缀（带斜杠），用于 `path.startsWith`。 */
export const FILES_PREFIX = `${ROUTE.files}/` as const;

/**
 * 该请求路径是否属于 `files` 路由（裸 `/files` 与 `/files/...` 都算）。
 *
 * 为什么要函数而不是让调用方自己 `startsWith`：裸 `/files`（下载单个文件时就是它，
 * 路径在查询串里）与 `/files/xxx`（静态预览）都要命中，两处调用点各写一遍
 * `path === ROUTE.files || path.startsWith(FILES_PREFIX)` 迟早漏一处——漏了的表现是
 * 「下载 404」或「鉴权绕过了下载」。
 * @param path 已去掉查询串的请求路径
 * @returns 属于 files 路由为 true
 */
export function isFilesPath(path: string): boolean {
  return path === ROUTE.files || path.startsWith(FILES_PREFIX);
}

/** 免鉴权路由（健康探针：只回状态与 uptime，不含会话/工作区数据）。 */
export const PUBLIC_ROUTES: readonly string[] = [ROUTE.healthz, ROUTE.readyz];

/** JSON-RPC 协议版本（请求体 `jsonrpc` 字段的唯一取值）。 */
export const JSONRPC_VERSION = '2.0';

/** 鉴权方案与头名（服务端校验 + 前端发送共用）。 */
export const AUTH = {
  /** `Authorization` 头。 */
  header: 'Authorization',
  /** `Bearer ` 前缀（含尾空格，拼接时不要再补）。 */
  bearerPrefix: 'Bearer ',
  /** `WWW-Authenticate` 响应头。 */
  challengeHeader: 'WWW-Authenticate',
  /** 挑战方案名。 */
  challengeScheme: 'Bearer',
  /** 浏览器一次性 bootstrap 请求头。交换码不进入请求 URL。 */
  bootstrapHeader: 'X-AttestKern-Bootstrap',
  /** 一次性 bootstrap 在 URL fragment 中的参数名（fragment 不发送给服务端）。 */
  bootstrapFragmentParam: 'bootstrap',
  /** SSE 的 Last-Event-ID 查询参数名（重连续传）。 */
  sseLastEventIdParam: 'lastEventId',
  /** `Last-Event-ID` 头名（SSE 标准头）。 */
  lastEventIdHeader: 'Last-Event-ID',
  /** 浏览器同源会话 cookie 名（HttpOnly；值是短期 opaque session id，不是长期令牌）。 */
  sessionCookieName: 'attestkern_session',
} as const;

/** 自有传输层用到的 MIME 类型。 */
export const MIME = {
  /** JSON（带 charset；响应体统一用它）。 */
  json: 'application/json; charset=utf-8',
  /** 裸 JSON（请求头用；不带 charset 更贴近各库默认）。 */
  jsonPlain: 'application/json',
  /** SSE 事件流。 */
  eventStream: 'text/event-stream',
  /** 纯文本（导出 diff / 提示词）。 */
  textPlain: 'text/plain; charset=utf-8',
  /** 未知二进制（附件、任意下载）。 */
  octetStream: 'application/octet-stream',
} as const;

/**
 * 静态资源的扩展名 → MIME（服务端静态分发与预览源共用）。
 *
 * 为什么不是从文件读一遍再猜：静态分发要按扩展名决定 `Content-Type` 与是否压缩，
 * 表只有一张才不会出现「主服务发 `text/javascript`、预览源发 `application/javascript`」
 * 这种同仓两套口径。未列出的扩展名回退 {@link MIME.octetStream}。
 */
export const EXT_MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': MIME.json,
  '.map': MIME.json,
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': MIME.textPlain,
};

/**
 * 自有传输层会读写的请求/响应头。
 *
 * 取值按**通用写法**（`Content-Type` 这类规范大小写）——HTTP 头名大小写不敏感，写出去
 * 规范化更易读；读入侧经 `request.headers[name.toLowerCase()]` 取值（Node 把收到的头名
 * 统一小写）。
 */
export const HEADER = {
  contentType: 'Content-Type',
  cacheControl: 'Cache-Control',
  requestId: 'X-Request-Id',
  traceId: 'X-Trace-Id',
  traceparent: 'traceparent',
  frameOptions: 'X-Frame-Options',
} as const;

/** 缓存策略取值（静态资源与预览源共用）。 */
export const CACHE_CONTROL = {
  /** 不缓存（动态响应）。 */
  noStore: 'no-store',
  /** 可缓存但每次回源校验（静态资源）。 */
  noCache: 'no-cache',
  /** 长期不可变（内容哈希文件名的静态资源）。 */
  immutable: 'public, max-age=31536000, immutable',
} as const;

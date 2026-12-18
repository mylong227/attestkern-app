/** 渲染层加固：导航/窗口打开/权限/CSP。 */
import { app, shell, type Session, type WebContents } from 'electron';
import { AUTH } from '@attestkern/app-contracts';
import { formatCsp, type DesktopSecurityConfig } from './Config.ts';

/** 允许的 harness origin（每次启动/切换工作区更新）。 */
let harnessOrigin = '';

/**
 * 把 host/port 拼成 origin（IPv6 加方括号）。
 * @param host 主机。
 * @param port 端口。
 * @returns origin 字符串。
 */
const originOf = (host: string, port: number): string =>
  `http://${host.includes(':') ? `[${host}]` : host}:${String(port)}`;

/**
 * 设置当前 harness origin。
 * @param port 实际端口。
 * @param host Harness 主机（缺省 127.0.0.1）。
 * @returns 无返回值。
 */
export function setHarnessOrigin(port: number, host = '127.0.0.1'): void {
  harnessOrigin = originOf(host, port);
}

/** 每个 Electron session 当前应注入认证头的 harness 规则（只在主进程内存）。 */
const harnessAuthRules = new WeakMap<Session, { readonly origin: string; readonly token: string }>();
const harnessAuthInstalled = new WeakSet<Session>();

/** 计算指定请求应注入的 harness 认证头；跨 origin 永不注入。 */
export function harnessAuthorizationHeader(
  url: string,
  harnessOrigin: string,
  token: string,
): string | undefined {
  if (token === '' || harnessOrigin === '') return undefined;
  try {
    return new URL(url).origin === harnessOrigin ? `${AUTH.bearerPrefix}${token}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 给 harness 请求在 Electron 主进程注入 Bearer，renderer 与 URL 都看不到侧车令牌。
 *
 * 过滤按当前规则 origin 精确匹配；工作区重启换端口时只更新 WeakMap，不重复挂监听器。
 */
export function installHarnessRequestAuth(
  session: Session,
  port: number,
  token: string,
  host = '127.0.0.1',
): void {
  harnessAuthRules.set(session, {
    origin: originOf(host, port),
    token,
  });
  if (harnessAuthInstalled.has(session)) return;
  harnessAuthInstalled.add(session);
  session.webRequest.onBeforeSendHeaders(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      const rule = harnessAuthRules.get(session);
      if (rule !== undefined) {
        const authorization = harnessAuthorizationHeader(details.url, rule.origin, rule.token);
        if (authorization !== undefined) details.requestHeaders[AUTH.header] = authorization;
      }
      callback({ requestHeaders: details.requestHeaders });
    },
  );
}

/**
 * 当前 harness origin。
 * @returns origin 字符串。
 */
export function currentHarnessOrigin(): string {
  return harnessOrigin;
}

/**
 * 给指定 session 注入 CSP 与权限白名单。
 * @param session Electron session。
 * @param port 实际端口。
 * @param config 安全配置（host/CSP/允许的权限）。
 * @returns 无返回值。
 */
export function installSessionSecurity(
  session: Session,
  port: number,
  config: DesktopSecurityConfig & { readonly host: string },
): void {
  const origin = originOf(config.host, port);
  const allowedPermissions = new Set(config.permissions);
  session.webRequest.onHeadersReceived({ urls: [`${origin}/*`] }, (details, callback) => {
    const headers = { ...(details.responseHeaders ?? {}) };
    headers['Content-Security-Policy'] = [formatCsp(config.csp)];
    callback({ responseHeaders: headers });
  });
  session.setPermissionRequestHandler((contents, permission, callback) => {
    const url = contents.getURL();
    const trusted = url.startsWith(`${origin}/`) || url === origin;
    callback(trusted && allowedPermissions.has(permission));
  });
  session.setPermissionCheckHandler((_contents, permission, requestingOrigin) => {
    return requestingOrigin === origin && allowedPermissions.has(permission);
  });
}

/**
 * 给一个 WebContents 挂导航/窗口打开守卫。
 * @param contents WebContents。
 * @returns 无返回值。
 */
export function guardContents(contents: WebContents): void {
  /**
   * 统一导航裁决：只放行 Harness origin。曾经的 `file://…/loading.html` 白名单是死条款：
   * 加载页实际是内联 data: URL（历史遗留的 static/loading.html 死资源已于 2026-11-08 清理）——
   * 留着它等于给被攻陷的渲染进程开一条「导航到任意本地同名路径」的口子。
   *
   * 必须覆盖三类事件：`will-navigate` **不覆盖**服务端 302/303（`will-redirect`）与子 frame
   * 导航（`will-frame-navigate`）。漏掉后，被攻陷的 harness 或开放重定向能把主窗口导航到
   * 外部站点，而 preload 仍注入 `window.attestkern`。
   */
  const guard = (event: { preventDefault(): void }, url: string): void => {
    if (!isHarnessUrl(url)) {
      event.preventDefault();
      void openExternalSafely(url);
    }
  };
  contents.on('will-navigate', (event, url) => guard(event, url));
  // `will-redirect` 与 `will-frame-navigate` 的监听签名在新版 Electron 里统一为
  // 「Event<Params>（自带 url）」；旧签名第二参已标 deprecated。
  contents.on('will-redirect', (details) => guard(details, details.url));
  contents.on('will-frame-navigate', (details) => guard(details, details.url));
  contents.setWindowOpenHandler(({ url }) => {
    void openExternalSafely(url);
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

/**
 * 给 app 内所有新 WebContents 挂守卫（只挂一次）。
 * @returns 无返回值。
 */
export function installGlobalGuards(): void {
  app.on('web-contents-created', (_event, contents) => guardContents(contents));
}

/**
 * 当前 URL 是否属于 harness origin。
 * @param url URL。
 * @returns 是则 true。
 */
export function isHarnessUrl(url: string): boolean {
  if (harnessOrigin === '') return false;
  try {
    return new URL(url).origin === harnessOrigin;
  } catch {
    return false;
  }
}

/**
 * 只允许 http(s)/mailto 走系统浏览器；file/smb/javascript/data 一律拒绝。
 * @param url 目标 URL。
 * @returns 无返回值。
 */
export async function openExternalSafely(url: string): Promise<void> {
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    return;
  }
  if (protocol !== 'http:' && protocol !== 'https:' && protocol !== 'mailto:') return;
  await shell.openExternal(url).catch(() => undefined);
}

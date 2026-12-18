import { AUTH, ROUTE } from '@attestkern/app-contracts';

/** 浏览器当前是否有可用的 document/location（测试注入与 SSR 最小保护）。 */
function browserLocation(): Location | null {
  if (typeof window === 'undefined' || typeof window.location === 'undefined') return null;
  return window.location;
}

/**
 * 从地址栏 fragment 取出 bootstrap，并立即从可见地址中抹除。
 *
 * fragment 不会随首个 HTTP 请求发送给服务端，因此不会进入访问日志；页面拿到后只在内存中
 * POST 到交换端点。保留其它 fragment 参数，避免深链在认证后丢失。
 */
function takeBootstrapFragment(): string {
  const location = browserLocation();
  if (location === null) return '';
  const raw = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash;
  if (raw === '') return '';
  const parts = raw.split('&');
  const kept: string[] = [];
  let bootstrap = '';
  for (const part of parts) {
    if (part === 'bootstrap' || part.startsWith('bootstrap=')) {
      bootstrap = new URLSearchParams(part).get(AUTH.bootstrapFragmentParam) ?? '';
      continue;
    }
    if (part !== '') kept.push(part);
  }
  if (bootstrap === '') return '';
  const nextHash = kept.length === 0 ? '' : `#${kept.join('&')}`;
  try {
    window.history.replaceState(null, '', `${location.pathname}${location.search}${nextHash}`);
  } catch {
    // file: 或受限宿主不阻断交换；正常同源 serve 会成功清除。
  }
  return bootstrap;
}

/** 用一次性 bootstrap 交换 HttpOnly 会话 Cookie。 */
async function exchangeBootstrap(ticket: string): Promise<boolean> {
  return exchangeSession({
    [AUTH.bootstrapHeader]: ticket,
  });
}

/** 用户就地粘贴访问令牌时，只发送一次换取 HttpOnly 会话，不持久化令牌。 */
export async function exchangeBrowserCredential(token: string): Promise<boolean> {
  return exchangeSession({
    [AUTH.header]: `${AUTH.bearerPrefix}${token}`,
  });
}

/** 页面启动：若地址栏带一次性交换码，先换会话再挂载应用。 */
export async function establishBrowserSessionFromFragment(): Promise<boolean> {
  const ticket = takeBootstrapFragment();
  if (ticket === '') return false;
  return exchangeBootstrap(ticket);
}

/** 发起无响应体会话交换；只接受 2xx，Cookie 由浏览器按 Set-Cookie 保存。 */
async function exchangeSession(headers: Readonly<Record<string, string>>): Promise<boolean> {
  try {
    const response = await fetch(ROUTE.authSession, {
      method: 'POST',
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
    });
    return response.ok;
  } catch {
    return false;
  }
}

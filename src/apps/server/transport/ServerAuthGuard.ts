/**
 * 服务端暴露守卫：绑定地址与 Bearer 令牌的**唯一裁决点**。
 *
 * 背景（2026-09-19 审计发现的真缺口）：`httpServer.listen(port)` 未指定地址 ⇒ Node 默认绑
 * `0.0.0.0`，而该服务能驱动 agent 执行任意工具（含 `--auto-approve`）——等于把「无鉴权的
 * 远程代码执行入口」暴露到局域网。本类把规则写死成一处，供 HTTP 路由与 WS 升级共同消费：
 *
 * 1. **默认只绑回环**（127.0.0.1 / ::1 / localhost）；
 * 2. **非回环绑定必须配令牌**，否则拒绝启动（fail-closed，绝不静默开在公网）；
 * 3. 配了令牌后，除 `/healthz` 与 `/readyz`、公开静态工作台壳和显式交换端点外，受保护数据面
 *    要求 `Authorization: Bearer <token>`（CLI/脚本）或有效 HttpOnly 会话 Cookie（浏览器），
 *    HTTP 与 WebSocket 一视同仁。长期服务令牌不再允许放进查询参数。
 *    就绪探针必须免鉴权：容器编排/进程管理器做 readiness 检查时不会携带本服务的令牌，
 *    401 会让 `/readyz` 在它唯一的使用场景里失效（2026-10-27 冒烟实测）。
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { AUTH, PUBLIC_ROUTES } from '@attestkern/app-contracts';
import { ENV } from '@attestkern/app-contracts';

/** 回环地址集合（含 IPv6 简写与 localhost）。 */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost', '[::1]']);

/** 无需鉴权的路径（健康探针：只回状态与 uptime，不含任何会话/工作区数据）。 */
const PUBLIC_PATHS: ReadonlySet<string> = new Set(PUBLIC_ROUTES);

/** 服务端暴露守卫。 */
export class ServerAuthGuard {
  /** 默认绑定地址（只绑回环：本机单用户是默认形态）。 */
  public static readonly DEFAULT_HOST = '127.0.0.1';

  /** 令牌环境变量名。 */
  public static readonly TOKEN_ENV = ENV.serveToken;

  /** 浏览器同源数据面使用的会话 cookie 名（值是 opaque session id，不是长期令牌）。 */
  public static readonly COOKIE_NAME = AUTH.sessionCookieName;

  /** 绑定地址环境变量名。 */
  public static readonly HOST_ENV = ENV.serveHost;

  /** 显式声明「非回环绑定位于 TLS 反向代理之后」的环境变量名（值必须为 `1`）。 */
  public static readonly TLS_PROXY_ENV = ENV.behindTlsProxy;

  /** 期望的令牌（空串表示未启用鉴权）。 */
  private readonly token: string;

  /**
   * @param token 期望令牌（空/未提供表示不启用鉴权；仅在回环绑定时允许）。
   */
  public constructor(
    token?: string | undefined,
    private readonly bindHost: string = ServerAuthGuard.DEFAULT_HOST,
    private readonly validSession: (sessionId: string) => boolean = () => false,
  ) {
    this.token = (token ?? '').trim();
  }

  /**
   * 是否启用了令牌鉴权。
   *
   * @returns 启用时为 true。
   */
  public get enabled(): boolean {
    return this.token !== '';
  }

  /**
   * 生成一个高熵临时令牌（仅供本机 serve 进程使用；重启即失效）。
   * @returns 64 位十六进制字符串
   */
  public static generateToken(): string {
    return randomBytes(32).toString('hex');
  }

  /**
   * 该地址是否是回环地址。
   *
   * @param host 绑定地址。
   * @returns 回环时为 true。
   */
  public static isLoopback(host: string): boolean {
    return LOOPBACK_HOSTS.has(host.trim().toLowerCase());
  }

  /**
   * 起服务前的**绑定安全裁决**：非回环绑定必须配令牌。
   *
   * @param host 绑定地址。
   * @param token 令牌（可空）。
   * @throws 非回环且无令牌时抛出可执行的错误（调用方据此拒绝启动）。
   * @returns 无返回值（安全时静默通过）。
   */
  public static assertBindSafe(host: string, token?: string | undefined): void {
    if (ServerAuthGuard.isLoopback(host)) {
      return;
    }
    if ((token ?? '').trim() === '') {
      throw new Error(
        `拒绝以 ${host} 启动：非回环绑定必须配令牌（否则等于把可执行任意工具的 RPC 暴露到网络）。` +
          `请设 ${ServerAuthGuard.TOKEN_ENV}=<随机串> 后重试；仅本机使用请保持默认 ${ServerAuthGuard.DEFAULT_HOST}。`,
      );
    }
    // 非回环链路必须是 TLS：Bearer 与 HttpOnly cookie 在明文 HTTP 上可被同网段嗅探，
    // 拿到令牌即可调用全部 RPC（等于把 RCE 入口放在明文链路上）。本进程不做 TLS
    // 终结点，唯一合规形态是置于 TLS 反向代理之后——要求显式声明，避免“以为安全”。
    if ((process.env[ServerAuthGuard.TLS_PROXY_ENV] ?? '').trim() !== '1') {
      throw new Error(
        `拒绝以 ${host} 启动明文 HTTP：非回环绑定必须置于 TLS 反向代理之后，` +
          `否则令牌与 cookie 会被网络嗅探。请设 ${ServerAuthGuard.TLS_PROXY_ENV}=1 并在代理侧终止 TLS` +
          `（同时确保代理只转发回环/内网，并保留 Host 头）；仅本机使用请保持默认 ${ServerAuthGuard.DEFAULT_HOST}。`,
      );
    }
  }

  /**
   * 是否应给会话 cookie 加 `Secure`（非回环或显式声明 TLS 反代）。
   * @param host 绑定地址
   * @returns 需要 Secure 时为 true
   */
  public static secureCookies(host: string): boolean {
    return (
      !ServerAuthGuard.isLoopback(host) ||
      (process.env[ServerAuthGuard.TLS_PROXY_ENV] ?? '').trim() === '1'
    );
  }

  /**
   * 请求是否携带了有效凭据（不看 PUBLIC_PATHS）。
   *
   * 用途：`/healthz` 对匿名请求保留存活语义，但不返回 `previewPort`——否则任意网页
   * （含 DNS rebinding）能先读到预览端口，再绕过主服务的鉴权去读工作区文件。
   * @param request 原始请求
   * @returns 未启用鉴权，或有效 Bearer/已登记浏览器会话时为 true
   */
  public authorized(request: IncomingMessage): boolean {
    if (!this.enabled) return true;
    if (!this.originAllowed(request)) return false;
    if (this.acceptsBearer(request)) return true;
    const sessionId = ServerAuthGuard.sessionIdFromCookie(request);
    return sessionId !== null && this.validSession(sessionId);
  }

  /**
   * 校验一条请求是否放行（HTTP 路由与 WS 升级共用）。
   *
   * @param request 原始请求（读 URL 与 Authorization 头）。
   * @returns 放行时为 true。
   */
  public verify(request: IncomingMessage): boolean {
    const url = request.url ?? '/';
    const path = url.split('?')[0] ?? '/';
    if (PUBLIC_PATHS.has(path)) {
      return true;
    }
    // 浏览器跨源防线：本地服务的 RPC/WS 能驱动 agent，任意网页都能向 127.0.0.1 发请求。
    // CLI 可省略 Origin；浏览器必须与请求目标同源，预览端口不能共享主工作台权限。
    if (!this.originAllowed(request)) {
      return false;
    }
    if (!this.enabled) {
      return true;
    }
    // CLI/脚本用 Bearer；浏览器用同源 HttpOnly opaque 会话 Cookie。查询串不承载任何凭据。
    if (this.acceptsBearer(request)) return true;
    const sessionId = ServerAuthGuard.sessionIdFromCookie(request);
    return sessionId !== null && this.validSession(sessionId);
  }

  /** 请求是否携带有效长期 Bearer（只给 CLI/脚本和会话交换使用）。 */
  public acceptsBearer(request: IncomingMessage): boolean {
    if (!this.enabled) return false;
    const header = request.headers['authorization'];
    return typeof header === 'string' && ServerAuthGuard.matches(header, this.token);
  }

  /** 浏览器来源是否与当前请求目标同源；无 Origin 的非浏览器调用放行。 */
  public sameOrigin(request: IncomingMessage): boolean {
    return this.originAllowed(request);
  }

  /**
   * 校验请求的 `Origin`（仅在浏览器会带；无 Origin 视为非浏览器客户端）。
   * @param request 原始请求
   * @returns 无 Origin，或浏览器来源与主工作台目标完全一致时为 true
   */
  private originAllowed(request: IncomingMessage): boolean {
    const origin = request.headers['origin'];
    if (origin === undefined) return true;
    if (typeof origin !== 'string') return false;
    try {
      const host = request.headers.host;
      if (typeof host !== 'string' || host === '') return false;
      const target = new URL('http://' + host);
      if (target.username !== '' || target.password !== '' || target.pathname !== '/' || target.search !== '' || target.hash !== '') return false;
      // 回环部署不能被任意 DNS 名称重绑定；非回环部署已强制要求令牌。
      if (ServerAuthGuard.isLoopback(this.bindHost) && !ServerAuthGuard.isLoopback(target.hostname)) return false;
      return new URL(origin).origin === target.origin;
    } catch {
      return false;
    }
  }

  /**
   * 常量时间比较 `Bearer <token>`（避免按字符提前返回导致的时序侧信道）。
   *
   * @param header Authorization 头原文。
   * @param token 期望令牌。
   * @returns 匹配时为 true。
   */
  private static matches(header: string, token: string): boolean {
    const prefix = AUTH.bearerPrefix;
    if (!header.startsWith(prefix)) {
      return false;
    }
    const provided = Buffer.from(header.slice(prefix.length).trim(), 'utf8');
    const expected = Buffer.from(token, 'utf8');
    if (provided.length !== expected.length) {
      return false;
    }
    return timingSafeEqual(provided, expected);
  }

  /**
   * 从 Cookie 头取会话 id（不再把长期令牌写进 Cookie）。
   * @param request 原始请求
   * @returns 会话 id；不存在时返回 null
   */
  private static sessionIdFromCookie(request: IncomingMessage): string | null {
    const header = request.headers.cookie;
    if (typeof header !== 'string') return null;
    for (const part of header.split(';')) {
      const eq = part.indexOf('=');
      if (eq === -1) continue;
      if (part.slice(0, eq).trim() !== ServerAuthGuard.COOKIE_NAME) continue;
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
    return null;
  }
}

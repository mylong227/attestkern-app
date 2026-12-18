import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { AUTH } from '@attestkern/app-contracts';
import { AppText } from '../../i18n/AppText.ts';
import { AppError } from '../runtime/AppError.ts';

/** 浏览器会话默认有效期（服务端内存态；进程重启即失效）。 */
const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/** 一次性 bootstrap 默认有效期。 */
const DEFAULT_BOOTSTRAP_TTL_MS = 60 * 1000;

/** 内存集合硬上限：会话与 bootstrap 都只服务本机浏览器，不做无限累积。 */
const DEFAULT_MAX_SESSIONS = 64;
const DEFAULT_MAX_BOOTSTRAP_TICKETS = 64;

/** 浏览器会话存储选项（测试注入时钟与随机源，生产使用默认值）。 */
export interface BrowserAuthSessionOptions {
  readonly bootstrapTicket?: string | undefined;
  readonly now?: (() => number) | undefined;
  readonly randomId?: (() => string) | undefined;
  readonly sessionTtlMs?: number | undefined;
  readonly bootstrapTtlMs?: number | undefined;
  readonly maxSessions?: number | undefined;
  readonly maxBootstrapTickets?: number | undefined;
}

/**
 * 浏览器认证会话：长期服务令牌只用于 CLI/脚本 Bearer，浏览器只拿到短期 opaque session id。
 *
 * bootstrap 是一次性交换码，放在页面 URL fragment 中，不会发送到服务端日志；页面通过
 * `POST /auth/session` 交换 HttpOnly Cookie。Cookie 的值不是长期 serve token，因此
 * 即使被代理日志或调试工具看到，也不能在不持有服务端内存会话的情况下复用。
 */
export class BrowserAuthSession {
  private readonly sessions = new Map<string, number>();
  private readonly bootstrapTickets = new Map<string, number>();
  private readonly now: () => number;
  private readonly randomId: () => string;
  private readonly sessionTtlMs: number;
  private readonly bootstrapTtlMs: number;
  private readonly maxSessions: number;
  private readonly maxBootstrapTickets: number;

  /** 构造会话存储；传入 bootstrapTicket 时预先登记 daemon 继承的一次性交换码。 */
  public constructor(options: BrowserAuthSessionOptions = {}) {
    this.now = options.now ?? Date.now;
    this.randomId = options.randomId ?? (() => randomBytes(32).toString('base64url'));
    this.sessionTtlMs = BrowserAuthSession.positive(options.sessionTtlMs, DEFAULT_SESSION_TTL_MS);
    this.bootstrapTtlMs = BrowserAuthSession.positive(
      options.bootstrapTtlMs,
      DEFAULT_BOOTSTRAP_TTL_MS,
    );
    this.maxSessions = BrowserAuthSession.positive(options.maxSessions, DEFAULT_MAX_SESSIONS);
    this.maxBootstrapTickets = BrowserAuthSession.positive(
      options.maxBootstrapTickets,
      DEFAULT_MAX_BOOTSTRAP_TICKETS,
    );
    const preset = (options.bootstrapTicket ?? '').trim();
    if (preset !== '') this.registerBootstrap(preset);
  }

  /** 生成一次性 bootstrap 交换码；集合满时淘汰最旧项。 */
  public issueBootstrapTicket(): string {
    this.sweep();
    const ticket = this.uniqueId(this.bootstrapTickets);
    this.registerBootstrap(ticket);
    return ticket;
  }

  /** 消费一次性 bootstrap 并创建会话；未知、过期或重放返回 null。 */
  public exchangeBootstrap(ticket: string): string | null {
    this.sweep();
    const value = ticket.trim();
    if (value === '' || !this.bootstrapTickets.has(value)) return null;
    this.bootstrapTickets.delete(value);
    return this.createSession();
  }

  /** 创建新的浏览器会话；超过上限时淘汰最早创建的会话。 */
  public createSession(): string {
    this.sweep();
    const id = this.uniqueId(this.sessions);
    this.sessions.set(id, this.now() + this.sessionTtlMs);
    while (this.sessions.size > this.maxSessions) {
      const oldest = this.sessions.keys().next();
      if (oldest.done === true) break;
      this.sessions.delete(oldest.value);
    }
    return id;
  }

  /** 校验会话 id；过期项立即移除。 */
  public validateSession(sessionId: string): boolean {
    this.sweep();
    const expiresAt = this.sessions.get(sessionId);
    if (expiresAt === undefined) return false;
    if (expiresAt <= this.now()) {
      this.sessions.delete(sessionId);
      return false;
    }
    return true;
  }

  /** 撤销会话；用于注销、令牌轮换或测试。 */
  public revokeSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /** 从请求 Cookie 读取会话 id。 */
  public sessionIdOf(request: IncomingMessage): string | null {
    const header = request.headers['cookie'];
    if (typeof header !== 'string') return null;
    for (const part of header.split(';')) {
      const eq = part.indexOf('=');
      if (eq === -1) continue;
      if (part.slice(0, eq).trim() !== AUTH.sessionCookieName) continue;
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
    return null;
  }

  /** 构造 HttpOnly 会话 Cookie；TLS/非回环必须带 Secure。 */
  public cookieHeader(sessionId: string, secure: boolean): string {
    return `${AUTH.sessionCookieName}=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
  }

  /** 构造注销 Cookie；清理浏览器侧旧会话。 */
  public clearCookieHeader(secure: boolean): string {
    return `${AUTH.sessionCookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
  }

  /** 一次清理过期项；惰性调用，不创建独立定时器。 */
  private sweep(): void {
    const now = this.now();
    for (const [id, expiresAt] of this.sessions) {
      if (expiresAt <= now) this.sessions.delete(id);
    }
    for (const [ticket, expiresAt] of this.bootstrapTickets) {
      if (expiresAt <= now) this.bootstrapTickets.delete(ticket);
    }
  }

  /** 登记 bootstrap，并保证集合有界。 */
  private registerBootstrap(ticket: string): void {
    this.bootstrapTickets.set(ticket, this.now() + this.bootstrapTtlMs);
    while (this.bootstrapTickets.size > this.maxBootstrapTickets) {
      const oldest = this.bootstrapTickets.keys().next();
      if (oldest.done === true) break;
      this.bootstrapTickets.delete(oldest.value);
    }
  }

  /** 生成不与现有集合碰撞的 opaque id。 */
  private uniqueId(existing: ReadonlyMap<string, number>): string {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const id = this.randomId();
      if (id !== '' && !existing.has(id)) return id;
    }
    throw AppError.internal(AppText.t('无法生成唯一浏览器会话标识'), 'none');
  }

  /** 将选项转为正数；缺省/非法值使用生产默认值。 */
  private static positive(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  }
}

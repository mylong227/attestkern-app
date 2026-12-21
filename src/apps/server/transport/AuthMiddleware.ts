import { AUTH, CACHE_CONTROL, HEADER, ROUTE, isFilesPath } from '@attestkern/app-contracts';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AppText } from '../../i18n/AppText.ts';
import { AppError } from '../runtime/AppError.ts';
import type { AppRequestContext } from '../runtime/RequestContext.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../services/DigestAlgorithm.ts';
import { EnterpriseSubjectPolicy } from './EnterpriseSubjectPolicy.ts';
import { BrowserAuthSession } from './BrowserAuthSession.ts';
import { HttpErrorWriter } from './HttpErrorWriter.ts';
import type { HttpServerOptions } from './HttpTransportTypes.ts';
import { ServerAuthGuard } from './ServerAuthGuard.ts';

/** Server-token, browser-session, origin, and enterprise-cookie admission. */
export class AuthMiddleware {
  private readonly guard: ServerAuthGuard;
  private readonly browserAuth: BrowserAuthSession | undefined;
  private readonly options: HttpServerOptions;
  private readonly errors: HttpErrorWriter;

  public constructor(options: HttpServerOptions, errors: HttpErrorWriter) {
    this.options = options;
    this.errors = errors;
    this.browserAuth = options.authToken === undefined || options.authToken.trim() === ''
      ? undefined
      : new BrowserAuthSession({ bootstrapTicket: options.bootstrapTicket });
    this.guard = new ServerAuthGuard(
      options.authToken,
      options.host ?? ServerAuthGuard.DEFAULT_HOST,
      (sessionId) => this.browserAuth?.validateSession(sessionId) === true,
    );
  }

  public issueBootstrapTicket(): string | undefined {
    return this.browserAuth?.issueBootstrapTicket();
  }

  public verifyUpgrade(request: IncomingMessage): boolean {
    return this.guard.verify(request);
  }

  public authorized(request: IncomingMessage): boolean {
    return this.guard.authorized(request);
  }

  /** Apply the two admission gates; emit the stable 401 body on rejection. */
  public admit(
    request: IncomingMessage,
    response: ServerResponse,
    context: AppRequestContext,
    path: string,
  ): boolean {
    const authRoute = request.method === 'POST' && (path === ROUTE.authSession || path === ROUTE.authLogout);
    const publicStatic = request.method === 'GET'
      && path !== ROUTE.rpc && path !== ROUTE.events && path !== ROUTE.metrics
      && path !== ROUTE.diagnostics
      && path !== ROUTE.healthz && path !== ROUTE.readyz && !isFilesPath(path);
    if (!authRoute && !publicStatic && !this.guard.verify(request)) {
      this.errors.write(response, AppError.unauthorized(AppText.t('需要授权：请用服务端新输出的一次性地址重新打开')), context, {
        [AUTH.challengeHeader]: AUTH.challengeScheme,
      });
      return false;
    }
    if ((path === ROUTE.events || isFilesPath(path)) && !this.enterpriseSessionAllowed(request)) {
      this.errors.write(response, AppError.unauthorized(AppText.t('未认证或令牌无效（需 Authorization: Bearer <token>）')), context);
      return false;
    }
    return true;
  }

  /** Exchange one-time bootstrap or CLI Bearer token for an HttpOnly browser session. */
  public handleAuthSession(request: IncomingMessage, response: ServerResponse, context: AppRequestContext): void {
    if (!this.guard.sameOrigin(request)) {
      this.errors.write(response, AppError.forbidden(AppText.t('请求来源与当前服务不同源')), context);
      return;
    }
    const auth = this.browserAuth;
    if (auth === undefined) {
      response.writeHead(204, { [HEADER.cacheControl]: CACHE_CONTROL.noStore });
      response.end();
      return;
    }
    const bootstrapHeader = request.headers[AUTH.bootstrapHeader.toLowerCase()];
    const bootstrap = typeof bootstrapHeader === 'string' ? bootstrapHeader.trim() : '';
    let sessionId: string | null = null;
    if (bootstrap !== '') sessionId = auth.exchangeBootstrap(bootstrap);
    else if (this.guard.acceptsBearer(request)) sessionId = auth.createSession();
    if (sessionId === null) {
      this.errors.write(response, AppError.unauthorized(AppText.t('需要授权：请用服务端新输出的一次性地址重新打开')), context);
      return;
    }
    const secure = ServerAuthGuard.secureCookies(this.options.host ?? ServerAuthGuard.DEFAULT_HOST);
    response.writeHead(204, {
      [HEADER.cacheControl]: CACHE_CONTROL.noStore,
      'Set-Cookie': auth.cookieHeader(sessionId, secure),
    });
    response.end();
  }

  /** Revoke the browser session idempotently; cross-origin logout is rejected. */
  public handleAuthLogout(request: IncomingMessage, response: ServerResponse, context: AppRequestContext): void {
    if (!this.guard.sameOrigin(request)) {
      this.errors.write(response, AppError.forbidden(AppText.t('请求来源与当前服务不同源')), context);
      return;
    }
    const auth = this.browserAuth;
    if (auth !== undefined) {
      const sessionId = auth.sessionIdOf(request);
      if (sessionId !== null) auth.revokeSession(sessionId);
      const secure = ServerAuthGuard.secureCookies(this.options.host ?? ServerAuthGuard.DEFAULT_HOST);
      response.writeHead(204, {
        [HEADER.cacheControl]: CACHE_CONTROL.noStore,
        'Set-Cookie': auth.clearCookieHeader(secure),
      });
      response.end();
      return;
    }
    response.writeHead(204, { [HEADER.cacheControl]: CACHE_CONTROL.noStore });
    response.end();
  }

  private static readonly ENTERPRISE_COOKIE = 'attestkern_sso';

  /** Enterprise session cookie signed by the serve token. */
  public enterpriseCookie(subject: string): string {
    const key = this.options.authToken ?? '';
    const signature = createHmac(DIGEST_ALGORITHM.sha256, key).update(subject).digest(DIGEST_ENCODING.base64url);
    const secure = ServerAuthGuard.secureCookies(this.options.host ?? ServerAuthGuard.DEFAULT_HOST);
    return `${AuthMiddleware.ENTERPRISE_COOKIE}=${encodeURIComponent(subject)}.${signature}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
  }

  private enterpriseSessionAllowed(request: IncomingMessage): boolean {
    if (this.options.enterprise !== true) return true;
    const key = this.options.authToken;
    if (key === undefined || key === '') return false;
    const header = request.headers['cookie'];
    if (typeof header !== 'string') return false;
    let raw: string | undefined;
    for (const part of header.split(';')) {
      const eq = part.indexOf('=');
      if (eq === -1) continue;
      if (part.slice(0, eq).trim() !== AuthMiddleware.ENTERPRISE_COOKIE) continue;
      raw = part.slice(eq + 1).trim();
      break;
    }
    if (raw === undefined) return false;
    const dot = raw.lastIndexOf('.');
    if (dot <= 0) return false;
    let subject: string;
    try {
      subject = decodeURIComponent(raw.slice(0, dot));
    } catch {
      return false;
    }
    const provided = Buffer.from(raw.slice(dot + 1), 'utf8');
    const expected = Buffer.from(
      createHmac(DIGEST_ALGORITHM.sha256, key).update(subject).digest(DIGEST_ENCODING.base64url),
      'utf8',
    );
    return provided.length === expected.length && timingSafeEqual(provided, expected)
      && EnterpriseSubjectPolicy.allowed(subject);
  }
}

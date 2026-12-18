import { AUTH, CACHE_CONTROL, EXT_MIME, HEADER, MIME, ROUTE, isFilesPath } from '@attestkern/app-contracts';
import type { HealthStatus } from '@attestkern/app-contracts';
import { AppText } from '../../i18n/AppText.ts';
import { HttpBridgeTransport } from './HttpBridgeTransport.ts';
import { PreviewServer } from './PreviewServer.ts';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { basename, extname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { AppServer } from '../core/AppServer.ts';
import { WsServer } from '../../../host/kernel/runtime.ts';
import { ServerAuthGuard } from './ServerAuthGuard.ts';
import { BrowserAuthSession } from './BrowserAuthSession.ts';
import { EnterpriseAuth } from '../../enterprise/index.ts';
import type { Metrics } from '../services/Metrics.ts';
import { log } from '../../../host/kernel/util.ts';
import { SafeFs } from '../services/SafeFs.ts';
import { AppError } from '../runtime/AppError.ts';
import { RequestContext, type AppRequestContext } from '../runtime/RequestContext.ts';
import { runtimeLimits } from '../../../host/kernel/util.ts';
import type {
  ResolvedRuntimeLimits,
  RuntimeLimitsConfig,
} from '../../../host/kernel/contracts.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../services/DigestAlgorithm.ts';

/** HTTP 桥接传输：POST/WS 请求关联响应，通知广播到 SSE/WS 客户端。 */

/** HTTP 服务选项。 */
export interface HttpServerOptions {
  readonly app: AppServer;
  readonly bridge: HttpBridgeTransport;
  readonly webDir: string;
  readonly metrics?: Metrics;
  /**
   * 工作区根目录（#OBS-11）：用于 GET /files 工作区文件下载的越界校验。
   * 注入为方法而非值：AppServer 切换工作区时无需重启 HTTP 服务。
   */
  readonly workspaceRoot?: () => string;
  /**
   * 绑定地址（缺省回环 `127.0.0.1`）。
   *
   * 为什么显式给默认值：`server.listen(port)` 不传地址时 Node 会绑 `0.0.0.0`——
   * 这等于把一个能驱动 agent 执行任意工具（含 `--auto-approve`）的 RPC 暴露到局域网。
   */
  readonly host?: string | undefined;
  /** 访问令牌（配了才启用鉴权；非回环绑定必须配，见 `ServerAuthGuard.assertBindSafe`）。 */
  readonly authToken?: string | undefined;
  /** daemon 父进程生成并只经受控环境传入的一次性 bootstrap；普通启动在监听后自行签发。 */
  readonly bootstrapTicket?: string | undefined;
  /**
   * 是否启用了企业 OIDC 鉴权（`--auth-required`）。
   *
   * 开启后 `/rpc`/WS 已由桥接层验签 IdP 令牌；`/events` 与 `/files` 是浏览器自动带凭据的
   * 数据面，必须额外要求「本次会话确实通过 IdP 认证」的签名 cookie，否则只拿到 serve token
   * 的人仍可读全量事件与工作区文件。
   */
  readonly enterprise?: boolean | undefined;
  /**
   * 是否同时启动「工作区网页预览」源（缺省：注入了 `workspaceRoot` 即启用；显式 `false` 关闭）。
   *
   * 预览源是**独立的回环端口**（见 `previewServer.ts` 的安全边界说明）：右栏 iframe 用它渲染
   * 工作区里的 HTML/CSS/JS，而它不带主服务的会话 cookie、也不转发 RPC。
   * 默认跟随 `workspaceRoot` 存在性，是为了让 CLI 的 serve 接线**不增代码行**——
   * `cliServerCmds.ts` 已顶在上帝类行数线上，新增代码行会被增量门禁挡下。
   */
  readonly preview?: boolean | undefined;
  /**
   * 运维限制段（`attestkern.json` 的 `limits`，2026-10-30 数据化）。
   *
   * 缺省为 undefined ⇒ 用 `defaults/limits.json` 的出厂值（与迁移前逐字一致）；
   * 解析优先级：本段 > 数据里声明的环境变量（如 `ATTESTKERN_HTTP_HEADERS_TIMEOUT_MS`）> 出厂值。
   */
  readonly limits?: RuntimeLimitsConfig | undefined;
}

/** 健康检查结果（供容器编排探针消费）。 */
interface HealthStatusBody {
  /** `ok` 可接流；`degraded` 核心组件缺失，不应接流。 */
  readonly status: HealthStatus;
  /** 进程已运行秒数。 */
  readonly uptimeSeconds: number;
  /**
   * 进程 PID（2026-10-11 加）。
   *
   * 为什么健康体里要带 PID：`serve` 绑定端口失败（`EADDRINUSE`）时，调用方需要一个**跨平台**的办法
   * 认出"占着这个端口的是不是另一个 AttestKernel serve、是哪一个"。原先只能看 Node 那句
   * `listen EADDRINUSE`，用户既不知道占用者是谁、也不知道该怎么让路——实测就是这么卡住的
   * （旧 serve 在后台活了 48 小时，每次 `npm start` 都只回一句 EADDRINUSE）。
   * 有 PID 后既可以给出可行动的提示，也能让显式接管（`--take-port`）**只杀确认是自己人**的进程。
   */
  readonly pid: number;
  /** 当前进程运行角色；read-only 实例仍可提供查询和既有状态。 */
  readonly runtimeRole: 'owner' | 'read-only';
  /** 本进程是否持有效工作区所有权；read-only 借用现有 owner 的状态。 */
  readonly workspaceOwner: boolean;
  /**
   * 工作区网页预览源的端口（2026-10-19 加）。
   *
   * 前端从本探针读它，拼出 `http://<与 UI 不同的回环主机名>:<port>/…` 给右栏 iframe。
   * 未启用预览（或预览源启动失败）时**整个字段不出现**——前端据此如实显示「本地预览不可用」，
   * 而不是猜一个端口。
   */
  readonly previewPort?: number;
  /**
   * 各组件检查结果。`app` 与 `bridge` 是**核心项**，决定 `status`；
   * `webDir`/`metrics` 仅为诊断信息，缺失不影响就绪判定（属可选能力）。
   */
  readonly checks: Readonly<Record<string, boolean>>;
}

/** 静态资源缓存条目（原始字节 + 按需压缩结果；键为 `mtime:size`）。 */
interface StaticAsset {
  /** 文件版本键；变化即重建。 */
  readonly key: string;
  /** 内容 ETag（强校验，base64 编码的 sha1）。 */
  readonly etag: string;
  /** MIME。 */
  readonly contentType: string;
  /** 原始字节。 */
  readonly raw: Buffer;
  /** gzip 结果（首次请求才计算）。 */
  gzip?: Buffer;
  /** brotli 结果（首次请求才计算）。 */
  br?: Buffer;
}

/** HTTP + SSE + WebSocket 服务：静态页 + JSON-RPC + 事件推送（无第三方依赖）。 */
export class HttpServer {
  /**
   * 静态资源缓存条目（2026-10-25）。
   *
   * 为什么需要：主服务原先每个请求 `readFile` + `no-store`，2.37 MB 首屏每次刷新全量重下，
   * 且无 gzip/br。这里按 `(mtime,size)` 缓存原始字节与压缩结果，命中时零读盘、可 304。
   * 条目有界（64 条 / 64 MB），哈希资源与 index 都够用。
   */
  private readonly staticCache = new Map<string, StaticAsset>();
  /** 静态缓存总字节（粗略，按原始 + 压缩后计）。 */
  private staticBytes = 0;
  /**
   * 生效的运维限制（构造期解析一次，全程只读）。
   *
   * 请求体上限 / 收头与请求时限 / 连接数 / 静态缓存上限**不再写死在本类**：
   * 出厂值在 `defaults/limits.json`，用户经 `attestkern.json` 的 `limits` 段或环境变量覆盖。
   * 改这些值不应要求改代码重发——它们全是部署环境相关的运维旋钮。
   */
  private readonly limits: ResolvedRuntimeLimits;

  /**
   * 浏览器 / undici 明确禁用的端口（WHATWG bad ports 的子集）。
   *
   * `listen(0)` 可能分配到这些端口：服务端能 bind，但浏览器 fetch / WebSocket 会直接报
   * "bad port"，用户看到的是「服务起来了但什么都连不上」。端口 0 时由 {@link start} 重试。
   */
  private static readonly BROWSER_BLOCKED_PORTS: ReadonlySet<number> = new Set([
    4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
  ]);

  /** node:http 原生服务器实例（承载静态页 / RPC / SSE / WS 升级）。 */
  private readonly server: Server;
  /** WS 服务端：close 时须先强制断开 upgrade 连接，否则 server.close 永不回调。 */
  private readonly ws: WsServer;
  /** 暴露守卫：绑定地址与 Bearer 令牌的唯一裁决点（HTTP 与 WS 共用）。 */
  private readonly guard: ServerAuthGuard;
  /** 浏览器短期会话与一次性 bootstrap；禁用鉴权时为 undefined。 */
  private readonly browserAuth: BrowserAuthSession | undefined;
  /** 启动时刻（用于 uptime，构造即计时）。 */
  private readonly startedAt = Date.now();
  /** 工作区网页预览源（未启用 / 启动失败时为 null）。 */
  private previewServer: PreviewServer | null = null;
  /** 预览源端口（0 = 未启用）。 */
  private previewPort = 0;

  /**
   * 创建 HTTP 服务：装配请求路由与 WS 升级处理。
   * @param options 服务选项（app、bridge、webDir、metrics、workspaceRoot、host、authToken），同时作为参数属性持有为实例字段
   */
  public constructor(private readonly options: HttpServerOptions) {
    this.browserAuth =
      options.authToken === undefined || options.authToken.trim() === ''
        ? undefined
        : new BrowserAuthSession({ bootstrapTicket: options.bootstrapTicket });
    this.guard = new ServerAuthGuard(
      options.authToken,
      options.host ?? ServerAuthGuard.DEFAULT_HOST,
      (sessionId) => this.browserAuth?.validateSession(sessionId) === true,
    );
    // 运维限制（2026-10-30 数据化）：配置 > 环境变量 > defaults/limits.json 出厂值。
    // 解析失败（坏 env / 越界）在构造期**响亮失败**，绝不带着错口径起服务。
    this.limits = runtimeLimits.resolve(options.limits);
    // 路由是异步的：浮动 Promise 一旦抛出（例如 readBody 后的解析异常），既不会写出响应，
    // 也会变成 unhandledRejection —— Node 22 默认**终止进程**（2026-09-26 审计 S21）。
    // 这里统一收口：写一次 500（若尚未写出）并记结构化日志，进程不受影响。
    this.server = createServer((request, response) => {
      // 客户端在响应写出前断开时，`response` 的 'error' 事件若无人处理会升级为 uncaughtException
      // 直接终止进程（Node 22 默认行为，2026-09-28 审计）。此处统一吞掉写失败，进程不受影响。
      response.on('error', () => {});
      const context = this.requestContext(request, response);
      void RequestContext.run(context, () =>
        log.withTrace(context.traceId, () => this.route(request, response, context)),
      ).catch((error: unknown) => this.handleRouteFailure(request, response, error, context));
    });
    this.ws = new WsServer(
      this.server,
      (connection) => this.options.bridge.registerWs(connection),
      (request) => this.guard.verify(request),
    );
    // 连接级防护（2026-09-28 审计）：防 Slowloris（慢速头/体耗尽连接）与 fd 耗尽。
    // - headersTimeout：收齐完整 HTTP 头的时限（慢速头攻击）。
    // - requestTimeout：收齐整段请求的时限；SSE 在 writeHead 后即进入响应阶段，不再受此约束，长连接不受影响。
    // - maxConnections：并发打开连接上限，防 fd 耗尽。
    // 三个值自 2026-10-30 起走 `limits.http`（出厂值见 defaults/limits.json，不再写死在代码里）。
    this.server.headersTimeout = this.limits.http.headersTimeoutMs;
    this.server.requestTimeout = this.limits.http.requestTimeoutMs;
    this.server.maxConnections = this.limits.http.maxConnections;
  }

  /** 为 CLI 打印地址签发一次性 bootstrap；未启用鉴权时没有交换码。 */
  public issueBootstrapTicket(): string | undefined {
    return this.browserAuth?.issueBootstrapTicket();
  }

  /** 为每条 HTTP 请求建立关联 ID、断连信号与响应头。 */
  private requestContext(request: IncomingMessage, response: ServerResponse): AppRequestContext {
    const disconnect = new AbortController();
    const abort = (): void => {
      if (!response.writableEnded) {
        disconnect.abort(AppError.aborted(AppText.t('客户端连接已断开')));
      }
    };
    request.once('aborted', abort);
    response.once('close', abort);
    const context = RequestContext.fromHeaders(request.headers, disconnect.signal);
    response.setHeader(HEADER.requestId, context.requestId);
    response.setHeader(HEADER.traceId, context.traceId);
    if (context.traceparent !== undefined) {
      response.setHeader(HEADER.traceparent, context.traceparent);
    }
    return context;
  }

  /** 路由未捕获异常：只写稳定错误体，不在日志中倾倒可能含秘密的原始消息。 */
  private handleRouteFailure(
    request: IncomingMessage,
    response: ServerResponse,
    error: unknown,
    context: AppRequestContext,
  ): void {
    const normalized =
      error instanceof AppError
        ? error
        : context.signal.aborted
          ? AppError.fromUnknown(context.signal.reason)
          : AppError.fromUnknown(error);
    log.warn('http.route.failed', {
      requestId: context.requestId,
      method: request.method ?? '',
      url: HttpServer.redactUrlToken(request.url ?? ''),
      errorCode: normalized.appCode,
      category: normalized.category,
    });
    if (!response.headersSent) {
      this.writeHttpError(response, normalized, context);
      return;
    }
    if (!response.writableEnded) response.destroy();
  }

  /** HTTP 与 JSON-RPC 共用同一结构化错误体。 */
  private writeHttpError(
    response: ServerResponse,
    error: AppError | unknown,
    context: AppRequestContext,
    extraHeaders: Readonly<Record<string, string>> = {},
    statusOverride?: number,
  ): void {
    if (response.destroyed || response.headersSent || response.writableEnded) return;
    const normalized = error instanceof AppError ? error : AppError.fromUnknown(error);
    response.writeHead(statusOverride ?? HttpServer.httpStatusFor(normalized), {
      [HEADER.contentType]: MIME.jsonPlain,
      [HEADER.cacheControl]: CACHE_CONTROL.noStore,
      ...extraHeaders,
    });
    response.end(
      JSON.stringify({
        error: { ...normalized.toData(context), message: normalized.message },
      }),
    );
  }

  /** 稳定应用错误码 → HTTP 状态码。 */
  private static httpStatusFor(error: AppError): number {
    switch (error.appCode) {
      case 'parse_error':
      case 'invalid_request':
      case 'validation_failed':
        return 400;
      case 'method_not_found':
      case 'not_found':
        return 404;
      case 'unauthorized':
        return 401;
      case 'forbidden':
        return 403;
      case 'conflict':
        return 409;
      case 'rate_limited':
        return 429;
      case 'unavailable':
        return 503;
      case 'timeout':
        return 504;
      case 'aborted':
        return 499;
      case 'internal':
        return 500;
    }
  }

  /**
   * 启动并返回端口。
   * @param port 期望监听的端口（0 表示由操作系统分配）
   * @returns 实际生效的监听端口（port 为 0 时是系统分配值）
   */
  public async start(port: number): Promise<number> {
    // 端口 0 由 OS 分配，可能落到浏览器/undici 的**禁用端口**（6000、6665–6669、10080…）。
    // 那种端口上服务能 listen，但浏览器 fetch 会直接报 "bad port"，表现为「服务起来了但请求全失败」。
    // 只在 port=0 时重试；显式指定端口的调用方应自己看到真实错误，不被静默换端口。
    for (let attempt = 0; ; attempt += 1) {
      const actual = await this.listenOnce(port);
      if (port !== 0 || !HttpServer.BROWSER_BLOCKED_PORTS.has(actual)) {
        // 主服务绑定成功后才起预览源：预览失败**不拖垮**主服务（前端会如实显示不可用），
        // 但必须把失败收成一条告警——静默缺失会让用户以为"网页标签坏了"。
        await this.startPreview();
        return actual;
      }
      await this.close();
      if (attempt >= 4) {
        throw new Error(`连续分配到浏览器禁用端口（最后 ${String(actual)}），拒绝启动`);
      }
    }
  }

  /**
   * 启动工作区网页预览源（独立回环端口；未启用 / 无工作区根时为空操作）。
   *
   * 失败只告警不抛出：预览是**可选能力**，不能让一个端口分配失败把整个 UI 服务打掉
   * （与 `/healthz` 里 `webDir`/`metrics` 不参与就绪判定同一口径）。
   * @returns 启动尝试完成后 resolve
   */
  private async startPreview(): Promise<void> {
    // 默认跟随 workspaceRoot（serve 注入它）；显式 false 关闭，没有根则无从预览。
    if (this.options.preview === false) return;
    const workspaceRoot = this.options.workspaceRoot;
    if (workspaceRoot === undefined) return;
    const preview = new PreviewServer({ workspaceRoot, limits: this.limits.preview });
    try {
      this.previewPort = await preview.start(0);
      this.previewServer = preview;
      log.info('http.preview.started', { port: this.previewPort });
    } catch (error) {
      this.previewPort = 0;
      await preview.close().catch(() => undefined);
      log.warn('http.preview.start.failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * 单次监听。
   * @param port 监听端口（0 = 系统分配）
   * @returns 实际监听端口
   */
  private listenOnce(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      const host = this.options.host ?? ServerAuthGuard.DEFAULT_HOST;
      try {
        // 起服务前先过绑定安全裁决：非回环且无令牌 → 直接拒绝（fail-closed，不起半个服务）。
        ServerAuthGuard.assertBindSafe(host, this.options.authToken);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      // 监听失败（EADDRINUSE / EACCES）不走 listen 回调，而是把 'error' 事件抛到该 Server
      // 对象上——**无人监听时它就是 uncaughtException（进程直接死）**，同时 start() 的 Promise
      // 永不 settle（调用方连报错的机会都没有）。故必须显式接一次并 reject；监听成功后立刻摘下，
      // 免得留一个长期吞掉后续 'error' 的监听器。
      const onListenError = (error: Error): void => reject(error);
      this.server.once('error', onListenError);
      this.server.listen(port, host, () => {
        this.server.removeListener('error', onListenError);
        const address = this.server.address();
        resolve(typeof address === 'object' && address !== null ? address.port : port);
      });
    });
  }

  /**
   * 关闭（强制断开全部连接）。
   *
   * 顺序有讲究：先断 WS——upgrade 后的 socket 已脱离 HTTP 连接管辖，
   * `closeAllConnections` 覆盖不到，漏掉会让 `server.close()` 永不回调（服务关不掉）；
   * 再断普通 HTTP 连接，最后关监听。
   * @returns 监听关闭后 resolve，无载荷
   */
  public async close(): Promise<void> {
    const preview = this.previewServer;
    this.previewServer = null;
    this.previewPort = 0;
    if (preview !== null) await preview.close().catch(() => undefined);
    await new Promise<void>((resolve) => {
      this.ws.closeAll();
      this.server.closeAllConnections?.();
      this.server.close(() => resolve());
    });
  }

  /** 路由。每条请求建独立 traceId，全程日志自动携带，便于跨调用串联。
   * @param request 原始 HTTP 请求（方法 + URL 决定分支）
   * @param response 响应对象（各分支直接写头写体后 end）
   * @returns 本请求处理完毕（含异步 RPC / 文件读取）后 resolve，无载荷
   */
  private async route(
    request: IncomingMessage,
    response: ServerResponse,
    context: AppRequestContext,
  ): Promise<void> {
    const url = request.url ?? '/';
    const path = url.split('?')[0] ?? '/';
    const started = Date.now();
    const method = request.method ?? 'GET';
    // 纵深防御：即使旧客户端仍拼查询参数，也不让凭据进入日志；新协议本身拒收查询凭据。
    const safeUrl = HttpServer.redactUrlToken(url);
    log.info('http.request.start', { requestId: context.requestId, method, url: safeUrl });
    let failure: unknown;
    try {
      const authRoute =
        request.method === 'POST' &&
        (path === ROUTE.authSession || path === ROUTE.authLogout);
      const publicStatic =
        request.method === 'GET' &&
        path !== ROUTE.rpc &&
        path !== ROUTE.events &&
        path !== ROUTE.metrics &&
        path !== ROUTE.healthz &&
        path !== ROUTE.readyz &&
        !isFilesPath(path);
      if (!authRoute && !publicStatic && !this.guard.verify(request)) {
        // 鉴权门禁（配令牌时生效）：401 + WWW-Authenticate，让客户端知道该怎么补头。
        this.writeHttpError(
          response,
          AppError.unauthorized(AppText.t('需要授权：请用服务端新输出的一次性地址重新打开')),
          context,
          { [AUTH.challengeHeader]: AUTH.challengeScheme },
        );
        return;
      }
      if (
        (path === ROUTE.events || isFilesPath(path)) &&
        !this.enterpriseSessionAllowed(request)
      ) {
        // 企业鉴权开启后，数据面必须由「已通过 IdP 的会话」访问，而不是仅凭 serve token。
        this.writeHttpError(
          response,
          AppError.unauthorized(AppText.t('未认证或令牌无效（需 Authorization: Bearer <token>）')),
          context,
        );
        return;
      }
      if (request.method === 'POST' && path === ROUTE.authSession) {
        this.handleAuthSession(request, response, context);
      } else if (request.method === 'POST' && path === ROUTE.authLogout) {
        this.handleAuthLogout(request, response, context);
      } else if (request.method === 'GET' && path === ROUTE.events) {
        this.openSse(request, response);
      } else if (request.method === 'GET' && path === ROUTE.metrics) {
        this.serveMetrics(response);
      } else if (request.method === 'GET' && path === ROUTE.healthz) {
        this.serveHealth(request, response, 'live');
      } else if (request.method === 'GET' && path === ROUTE.readyz) {
        this.serveHealth(request, response, 'ready');
      } else if (request.method === 'POST' && path === ROUTE.rpc) {
        await this.handleRpc(request, response, context);
      } else if (request.method === 'GET' && isFilesPath(path)) {
        // #OBS-11：工作区文件下载（Agent 写出的产物、前端 artifact 卡片 download 走这里）。
        // 路径校验复用 WorkspaceGuard（与 RPC fs.read 同一套安全逻辑），越界/缺失统一 403/404。
        await this.serveWorkspaceFile(url, response, context);
      } else if (request.method === 'GET') {
        await this.serveStatic(request, url, response);
      } else {
        response.writeHead(405).end('Method Not Allowed');
      }
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      const status = failure === undefined ? response.statusCode : 500;
      const outcome =
        failure !== undefined
          ? 'error'
          : context.signal.aborted && !response.writableEnded
          ? 'aborted'
          : status >= 500
            ? 'error'
            : status >= 400
              ? 'rejected'
              : 'ok';
      log.info('http.request.end', {
        requestId: context.requestId,
        method,
        url: safeUrl,
        status,
        outcome,
        ms: Date.now() - started,
      });
    }
  }

  /**
   * 浏览器会话交换：一次性 fragment bootstrap 或 CLI Bearer 只在此入口换取 HttpOnly 会话。
   * 长期令牌不写入 Cookie、不进入 URL 查询串，也不返回响应体。
   */
  private handleAuthSession(
    request: IncomingMessage,
    response: ServerResponse,
    context: AppRequestContext,
  ): void {
    if (!this.guard.sameOrigin(request)) {
      this.writeHttpError(
        response,
        AppError.forbidden(AppText.t('请求来源与当前服务不同源')),
        context,
      );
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
    if (bootstrap !== '') {
      sessionId = auth.exchangeBootstrap(bootstrap);
    } else if (this.guard.acceptsBearer(request)) {
      sessionId = auth.createSession();
    }
    if (sessionId === null) {
      this.writeHttpError(
        response,
        AppError.unauthorized(AppText.t('需要授权：请用服务端新输出的一次性地址重新打开')),
        context,
      );
      return;
    }
    const secure = ServerAuthGuard.secureCookies(
      this.options.host ?? ServerAuthGuard.DEFAULT_HOST,
    );
    response.writeHead(204, {
      [HEADER.cacheControl]: CACHE_CONTROL.noStore,
      'Set-Cookie': auth.cookieHeader(sessionId, secure),
    });
    response.end();
  }

  /** 注销并清理浏览器会话；跨源调用拒绝，重复注销幂等。 */
  private handleAuthLogout(
    request: IncomingMessage,
    response: ServerResponse,
    context: AppRequestContext,
  ): void {
    if (!this.guard.sameOrigin(request)) {
      this.writeHttpError(
        response,
        AppError.forbidden(AppText.t('请求来源与当前服务不同源')),
        context,
      );
      return;
    }
    const auth = this.browserAuth;
    if (auth !== undefined) {
      const sessionId = auth.sessionIdOf(request);
      if (sessionId !== null) auth.revokeSession(sessionId);
      const secure = ServerAuthGuard.secureCookies(
        this.options.host ?? ServerAuthGuard.DEFAULT_HOST,
      );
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

  /**
   * 指标端点。
   * @param response 响应对象（Prometheus 文本格式写出）
   * @returns 无返回值。
   */
  private serveMetrics(response: ServerResponse): void {
    const body = this.options.metrics?.toPrometheus() ?? '';
    response.writeHead(200, { [HEADER.contentType]: 'text/plain; version=0.0.4' });
    response.end(body);
  }

  /**
   * 健康探针（`/healthz` 存活 / `/readyz` 就绪）。
   *
   * - 存活：进程能响应即视为存活，恒 200。
   * - 就绪：核心组件（`app`/`bridge`）齐备才 200，否则 **503**（容器编排据此摘流量）。
   *   `webDir`/`metrics` 是可选能力，只报诊断信息，不参与就绪判定——
   *   否则「没配 metrics」会被误判成「服务不可用」。
   * @param request 原始请求（判断是否携带有效凭据）
   * @param response 响应对象（JSON 状态体 + 200/503 状态码）
   * @param mode `'live'` 存活探针（恒 200）| `'ready'` 就绪探针（核心组件齐备才 200）
   * @returns 无返回值。
   */
  private serveHealth(
    request: IncomingMessage,
    response: ServerResponse,
    mode: 'live' | 'ready',
  ): void {
    const core = {
      app: this.options.app !== undefined,
      bridge: this.options.bridge !== undefined,
    };
    const checks: Record<string, boolean> = {
      ...core,
      webDir: existsSync(this.staticRoot()),
      metrics: this.options.metrics !== undefined,
    };
    const ok = mode === 'live' || Object.values(core).every(Boolean);
    const ownership = this.options.app.ownershipStatus();
    const body: HealthStatusBody = {
      status: ok ? 'ok' : 'degraded',
      uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1000),
      // PID 供"端口占用者是谁"的诊断与显式接管用（见 HealthStatus.pid 的说明）。
      pid: process.pid,
      runtimeRole: ownership.role,
      workspaceOwner: ownership.role === 'owner' ? ownership.held : false,
      checks,
      // 预览源端口只回给已认证调用方：`/healthz` 是公开探针，匿名请求能读到端口就等于
      // 把「无令牌的整工作区静态源」地址交给任意网页（DNS rebinding 的第一步）。
      // 前端拿的是同源已鉴权请求（cookie），因此不影响正常使用。
      ...(this.previewPort > 0 && this.guard.authorized(request)
        ? { previewPort: this.previewPort }
        : {}),
    };
    response.writeHead(ok ? 200 : 503, { [HEADER.contentType]: MIME.jsonPlain });
    response.end(JSON.stringify(body));
  }

  /**
   * SSE 长连接。
   * @param request 原始请求（读取断线重连的 `Last-Event-ID`）。
   * @param response 响应对象（切换为 event-stream 后交给 bridge 注册广播）
   * @returns 无返回值。
   */
  private openSse(request: IncomingMessage, response: ServerResponse): void {
    // 客户端断开后 bridge 向该 response 写 SSE 帧会抛 'error'，若无人处理即 uncaughtException
    // 终止进程（每帧通知都可能触发，2026-09-28 审计）。吞掉写失败，进程不受影响。
    response.on('error', () => {});
    response.writeHead(200, {
      [HEADER.contentType]: MIME.eventStream,
      [HEADER.cacheControl]: CACHE_CONTROL.noCache,
      Connection: 'keep-alive',
    });
    // SSE 重连建议值（协议常量，不是运维旋钮）。
    response.write('retry: 1000\n\n'); // hardcode-exempt
    // EventSource 重连会自动带 Last-Event-ID 头；数值非法（或首次连接）时不重放。
    const raw = request.headers[AUTH.lastEventIdHeader.toLowerCase()];
    let lastEventId = typeof raw === 'string' ? Number(raw) : NaN;
    if (!Number.isFinite(lastEventId)) {
      // 前端显式重建 EventSource 时无法设置请求头，改用 `?lastEventId=` 携带水位。
      const queryStart = request.url?.indexOf('?') ?? -1;
      if (queryStart >= 0) {
        const fromQuery = new URLSearchParams(request.url!.slice(queryStart + 1)).get(
          'lastEventId',
        );
        if (fromQuery !== null) lastEventId = Number(fromQuery);
      }
    }
    this.options.bridge.sse.register(
      response,
      Number.isFinite(lastEventId) ? lastEventId : undefined,
    );
  }

  /**
   * JSON-RPC 处理。
   * @param request POST /rpc 请求（读取完整请求体）
   * @param response 响应对象（JSON 序列化的 RPC 结果）
   * @returns 响应写出完成后 resolve，无载荷
   */
  private async handleRpc(
    request: IncomingMessage,
    response: ServerResponse,
    context: AppRequestContext,
  ): Promise<void> {
    const body = await this.readBody(request);
    const authHeader =
      typeof request.headers['authorization'] === 'string'
        ? request.headers['authorization']
        : undefined;
    const result = await this.options.bridge.handlePost(
      body,
      authHeader,
      (subject) => {
        // 已验签主体写入签名 cookie：SSE/文件请求由浏览器自动携带，无法伪造（HMAC 用 serve token）。
        response.setHeader('Set-Cookie', this.enterpriseCookie(subject));
      },
      {
        requestId: context.requestId,
        traceId: context.traceId,
        traceparent: context.traceparent,
        signal: context.signal,
        ...(context.deadlineAt === undefined ? {} : { deadlineAt: context.deadlineAt }),
      },
    );
    if (response.destroyed || response.writableEnded) return;
    response.writeHead(200, { [HEADER.contentType]: MIME.jsonPlain });
    response.end(JSON.stringify(result));
  }

  /**
   * 解析静态根：**优先 `webDir/dist`（Vite 产物），否则 `webDir`**。
   *
   * 2026-10-26 白屏事故：serve 启动那一刻 `web/dist` 正被并发的 `vite build` 清空，
   * 于是静态根被定在 `web/`；之后产物已生成，进程仍把源码目录的 `index.html`
   * （`<script src="./src/main.ts">`）当首页发出去 ⇒ 浏览器加载 TS 失败、整页白屏。
   * 现在每次请求都先看 `webDir/dist/index.html`：产物一旦就绪就自动切换，不必重启服务。
   * @returns 静态根绝对路径
   */
  private staticRoot(): string {
    // 生产形态 fail-closed：**绝不**把 `web/` 源码目录当站点根（它的 index.html 引用
    // `./src/main.ts`，浏览器加载 TS 只会白屏）。没有构建产物就 404，让运维看到「未构建」。
    const base = resolve(this.options.webDir);
    if (basename(base) === 'dist' && existsSync(join(base, 'index.html'))) return base;
    return join(base, 'dist');
  }

  /**
   * 静态文件（防目录穿越；带缓存/压缩/ETag/304）。
   *
   * 2026-10-25：从「每请求 readFile + no-store」改为：
   *  - 按 `(mtime,size)` 缓存原始字节（命中零读盘）；
   *  - `/assets/*`（内容哈希文件名）→ `public, max-age=31536000, immutable`；
   *  - 其余（index.html / 源码回落）→ `no-cache` + ETag，可 304；
   *  - 文本类按 `Accept-Encoding` 提供 br/gzip（首次请求压缩并缓存）。
   *
   * @param request 请求对象（读 Accept-Encoding / If-None-Match）。
   * @param url 请求 URL（映射到 webDir 下相对路径，`/` 回退 index.html）
   * @param response 响应对象（命中 200 返回文件内容，越界 403，缺失 404）
   * @returns 响应写出完成后 resolve，无载荷
   */
  private async serveStatic(
    request: IncomingMessage,
    url: string,
    response: ServerResponse,
  ): Promise<void> {
    // 去掉 query string，让 `?v=时间戳` 这类缓存破坏参数不影响文件查找。
    const cleanUrl = url.split('?')[0] ?? url;
    const relativePath = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\//, '');
    const root = this.staticRoot();
    const file = normalize(join(root, relativePath));
    const rel = relative(root, file);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    try {
      const info = await stat(file);
      if (!info.isFile()) {
        response.writeHead(404).end('Not Found');
        return;
      }
      const key = `${String(info.mtimeMs)}:${String(info.size)}`;
      let asset = this.staticCache.get(file);
      if (asset === undefined || asset.key !== key) {
        const raw = await readFile(file);
        asset = {
          key,
          etag: `"${createHash(DIGEST_ALGORITHM.sha1).update(raw).digest(DIGEST_ENCODING.base64)}"`,
          contentType: this.contentType(file),
          raw,
        };
        this.rememberStatic(file, asset);
      }
      const headers: Record<string, string> = {
        [HEADER.contentType]: asset.contentType,
        [HEADER.cacheControl]: relativePath.startsWith('assets/')
          ? CACHE_CONTROL.immutable
          : CACHE_CONTROL.noCache,
        ETag: asset.etag,
      };
      // 静态工作台壳可公开加载；真正的数据面由 /auth/session 换取 HttpOnly 会话后访问。
      // 防点击劫持：审批 UI 可被任意站点用 iframe 叠层诱导点击（尤其鉴权关闭的嵌入形态）。
      if (relativePath === 'index.html') {
        headers[HEADER.frameOptions] = 'DENY';
        headers['Content-Security-Policy'] = "frame-ancestors 'none'";
        headers['Referrer-Policy'] = 'no-referrer';
      }
      if (HttpServer.compressible(asset)) headers.Vary = 'Accept-Encoding';
      const ifNoneMatch = request.headers['if-none-match'];
      if (typeof ifNoneMatch === 'string' && HttpServer.matchesEtag(ifNoneMatch, asset.etag)) {
        response.writeHead(304, headers);
        response.end();
        return;
      }
      const encoding = HttpServer.encodingFor(request, asset);
      if (encoding !== undefined) headers['Content-Encoding'] = encoding;
      const body = encoding === undefined ? asset.raw : this.compressedOf(asset, encoding);
      headers['Content-Length'] = String(body.length);
      response.writeHead(200, headers);
      response.end(body);
    } catch {
      response.writeHead(404).end('Not Found');
    }
  }

  /**
   * 记住一个静态资源（有界：条数 / 总量上限见 `limits.http.staticCache*`；超限淘汰最旧）。
   * @param file 文件绝对路径。
   * @param asset 新条目。
   * @returns 无返回值。
   */
  private rememberStatic(file: string, asset: StaticAsset): void {
    const previous = this.staticCache.get(file);
    if (previous !== undefined) this.staticBytes -= HttpServer.assetBytes(previous);
    this.staticCache.delete(file);
    this.staticCache.set(file, asset);
    this.staticBytes += HttpServer.assetBytes(asset);
    while (
      this.staticCache.size > this.limits.http.staticCacheMaxEntries ||
      this.staticBytes > this.limits.http.staticCacheMaxBytes
    ) {
      const oldest = this.staticCache.keys().next();
      if (oldest.done === true) break;
      const evicted = this.staticCache.get(oldest.value);
      if (evicted !== undefined) this.staticBytes -= HttpServer.assetBytes(evicted);
      this.staticCache.delete(oldest.value);
    }
  }

  /**
   * 取压缩后的字节（首次按需压缩并计入缓存占用）。
   * @param asset 静态资源。
   * @param encoding 编码。
   * @returns 压缩后字节。
   */
  private compressedOf(asset: StaticAsset, encoding: 'br' | 'gzip'): Buffer {
    if (encoding === 'gzip') {
      if (asset.gzip === undefined) {
        asset.gzip = gzipSync(asset.raw);
        this.staticBytes += asset.gzip.length;
      }
      return asset.gzip;
    }
    if (asset.br === undefined) {
      asset.br = brotliCompressSync(asset.raw, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 },
      });
      this.staticBytes += asset.br.length;
    }
    return asset.br;
  }

  /** 条目占用字节（原始 + 已生成压缩）。 */
  private static assetBytes(asset: StaticAsset): number {
    return asset.raw.length + (asset.gzip?.length ?? 0) + (asset.br?.length ?? 0);
  }

  /**
   * 选择压缩编码（只对文本类且 >1 KB 的资源压缩）。
   * @param request 请求。
   * @param asset 资源。
   * @returns 选中的编码；不压缩为 undefined。
   */
  private static encodingFor(
    request: IncomingMessage,
    asset: StaticAsset,
  ): 'br' | 'gzip' | undefined {
    if (!HttpServer.compressible(asset)) return undefined;
    const accept = String(request.headers['accept-encoding'] ?? '');
    if (/\bbr\b/u.test(accept)) return 'br';
    if (/\bgzip\b/u.test(accept)) return 'gzip';
    return undefined;
  }

  /**
   * 资源是否值得压缩（文本类且 >1 KB）。
   * @param asset 资源。
   * @returns 可压缩为 true。
   */
  private static compressible(asset: StaticAsset): boolean {
    return (
      asset.raw.length >= 1024 &&
      /^(?:text\/|application\/(?:javascript|json|xml)|image\/svg\+xml)/u.test(asset.contentType)
    );
  }

  /**
   * `If-None-Match` 是否命中（支持弱校验前缀与逗号分隔列表）。
   * @param header 请求头值。
   * @param etag 资源 ETag。
   * @returns 命中为 true。
   */
  private static matchesEtag(header: string, etag: string): boolean {
    return header.split(',').some((item) => item.trim().replace(/^W\//u, '') === etag);
  }

  /**
   * 日志用 URL 脱敏：抹掉 `?token=`/`&token=` 的值（保留其它参数便于排障）。
   * @param url 原始 URL。
   * @returns 脱敏 URL。
   */
  private static redactUrlToken(url: string): string {
    return url.replace(/([?&]token=)[^&\s]+/gu, '$1***');
  }

  /** 企业会话 cookie 名（HttpOnly；签名绑定 serve token）。 */
  private static readonly ENTERPRISE_COOKIE = 'attestkern_sso';

  /**
   * 构造企业会话 cookie：`<subject>.<HMAC-SHA256(serveToken, subject)>`。
   * @param subject 已验签 IdP 主体
   * @returns Set-Cookie 头值
   */
  private enterpriseCookie(subject: string): string {
    const key = this.options.authToken ?? '';
    const signature = createHmac(DIGEST_ALGORITHM.sha256, key).update(subject).digest(DIGEST_ENCODING.base64url);
    const secure = ServerAuthGuard.secureCookies(
      this.options.host ?? ServerAuthGuard.DEFAULT_HOST,
    );
    return `${HttpServer.ENTERPRISE_COOKIE}=${encodeURIComponent(subject)}.${signature}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
  }

  /**
   * 企业会话是否有效（未启用企业鉴权时恒放行）。
   * @param request 原始请求
   * @returns 允许访问数据面时为 true
   */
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
      if (part.slice(0, eq).trim() !== HttpServer.ENTERPRISE_COOKIE) continue;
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
    return (
      provided.length === expected.length &&
      timingSafeEqual(provided, expected) &&
      EnterpriseAuth.subjectAllowed(subject)
    );
  }

  /**
   * 工作区文件下载（#OBS-11）：GET /files?path=<rel>，路径越界/缺失统一 403/404。
   *
   * 2026-10-25：从 `safeReadFile`（整文件 `readSync`，上限 64 MiB）改为
   * `safeResolve` + `createReadStream` + `pipeline`：64 MiB 文件不再一次性进内存，
   * 也不再让事件循环为读盘阻塞。安全判定仍复用 `WorkspaceGuard`（同一实现来源）。
   * @param url 请求 URL（query 中的 path 为工作区相对路径）
   * @param response 响应对象（以附件形式返回文件内容）
   * @returns 响应写出完成后 resolve，无载荷
   */
  private async serveWorkspaceFile(
    url: string,
    response: ServerResponse,
    context: AppRequestContext,
  ): Promise<void> {
    const ws = this.options.workspaceRoot?.();
    if (ws === undefined || ws === '') {
      this.writeHttpError(
        response,
        new AppError({ code: 'unavailable', message: AppText.t('工作区未配置') }),
        context,
      );
      return;
    }
    const queryStart = url.indexOf('?');
    if (queryStart === -1) {
      this.writeHttpError(
        response,
        AppError.validation(AppText.t('缺少 path 查询参数')),
        context,
      );
      return;
    }
    const params = new URLSearchParams(url.slice(queryStart + 1));
    const rel = params.get('path');
    if (rel === null || rel === '') {
      this.writeHttpError(
        response,
        AppError.validation(AppText.t('缺少 path 查询参数')),
        context,
      );
      return;
    }
    // URLSearchParams 已按查询参数规则解码；再次解码会改变合法文件名中的百分号。
    const resolved = SafeFs.safeResolve(ws, rel);
    if (!resolved.ok) {
      if (resolved.reason === 'too_large') {
        this.writeHttpError(
          response,
          AppError.validation(resolved.error, { reason: resolved.reason }),
          context,
          {},
          413,
        );
        return;
      }
      const error =
        resolved.reason === 'outside_workspace'
          ? AppError.forbidden(resolved.error)
          : resolved.reason === 'workspace_unconfigured'
            ? new AppError({ code: 'unavailable', message: resolved.error })
            : resolved.reason === 'not_found' || resolved.reason === 'not_file'
              ? new AppError({ code: 'not_found', message: resolved.error })
              : AppError.validation(resolved.error, { reason: resolved.reason });
      this.writeHttpError(response, error, context);
      return;
    }
    const fileName = rel.split(/[\\/]/).pop() || 'download';
    // RFC 5987 中文/特殊字符文件名：用 ASCII 兜底 + utf-8 编码（浏览器双解析时取 utf-8）。
    response.writeHead(200, {
      [HEADER.contentType]: this.contentType(rel) || MIME.octetStream,
      'Content-Length': String(resolved.size),
      'Content-Disposition': HttpServer.attachmentDisposition(fileName),
      [HEADER.cacheControl]: CACHE_CONTROL.noStore,
    });
    try {
      await pipeline(createReadStream(resolved.target), response);
    } catch {
      // 客户端中断 / 读盘失败：headers 已发出，直接销毁连接；路由层不再写第二份响应。
      response.destroy();
    }
  }

  /** ASCII 兜底用于 HTTP 头，原文件名只放入 RFC 5987 编码字段。 */
  private static attachmentDisposition(fileName: string): string {
    const fallback = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
    const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (character) =>
      '%' + character.charCodeAt(0).toString(16).toUpperCase());
    return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
  }

  /**
   * 读取请求体（带**总量上限**）。
   *
   * 为什么要上限（2026-09-26 审计 S21）：原实现无界累积分块，一个不封口的 POST 就能把
   * 服务端内存吃光（OOM），而请求体在上限内本应是小 JSON。超限即销毁连接（fail-closed），
   * 不再等对端把余下字节吐完。
   * @param request 请求流（收集 data 分块直到 end）
   * @returns 完整请求体的 UTF-8 字符串
   */
  private readBody(request: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      request.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > this.limits.http.maxBodyBytes) {
          // 先拒后断：让调用方拿到明确的「请求体过大」，而不是一个连接重置。
          request.destroy();
          reject(
            AppError.validation(
              AppText.t('请求体超过上限 {limit} 字节', {
                limit: this.limits.http.maxBodyBytes,
              }),
              { limitBytes: this.limits.http.maxBodyBytes },
            ),
          );
          return;
        }
        chunks.push(chunk);
      });
      request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      request.on('error', reject);
    });
  }

  /**
   * 内容类型。
   * @param file 文件路径（按扩展名判定）
   * @returns 对应 MIME 类型；未识别扩展名回退 application/octet-stream
   */
  private contentType(file: string): string {
    // 表在 contracts `EXT_MIME`（预览源与静态分发共用一张，避免同仓两套 MIME 口径）。
    return EXT_MIME[extname(file)] ?? MIME.octetStream;
  }
}

export { HttpBridgeTransport };

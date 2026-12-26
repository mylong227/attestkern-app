import {
  APP_ERROR_CATEGORIES,
  APP_ERROR_CODES,
  APP_ERROR_EFFECTS,
  HEADER,
} from '@attestkern/app-contracts';
import { RpcError } from './RpcError.ts';
import type { RpcAppErrorMetadata } from './RpcError.ts';
import { L } from './Localize.ts';
import { FetchHttpTransport } from './FetchHttpTransport.ts';

const HEX = '0123456789abcdef';

/** 生成 W3C traceparent；同一逻辑请求的重试复用同一个 trace-id。 */
function newTraceparent(): string {
  const bytes = new Uint8Array(24);
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  const hex = (start: number, length: number): string => {
    let output = '';
    for (let index = start; index < start + length; index += 1) {
      const byte = bytes[index] ?? 0;
      output += HEX[(byte >> 4) & 0x0f]! + HEX[byte & 0x0f]!;
    }
    return output;
  };
  let traceId = hex(0, 16);
  let parentId = hex(16, 8);
  if (/^0+$/u.test(traceId)) traceId = `1${traceId.slice(1)}`;
  if (/^0+$/u.test(parentId)) parentId = `1${parentId.slice(1)}`;
  return `00-${traceId}-${parentId}-01`;
}

/** HTTP 传输抽象：生产用 fetch，测试或嵌入宿主注入；每次调用都按名取，兼容测试替换 globalThis.fetch。 */
export interface HttpTransport {
  send(url: string, init: { readonly method: string; readonly headers: Readonly<Record<string, string>>; readonly body?: string; readonly signal?: AbortSignal }): Promise<Response>;
}

/** 单次请求元数据；requestId 供服务端日志/错误对齐，deadline 使用本地单调时钟。 */
export interface RequestOptions {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
  readonly requestId?: string | undefined;
  /** 仅幂等读可声明 retryable；写和长操作必须显式用相同幂等键，不在此自动重试。 */
  readonly retry?: { readonly maxAttempts: number; readonly baseDelayMs?: number | undefined } | undefined;
  /** 资源归属（视图/会话），切换后可主动取消其未完成请求，防止迟到响应回写新视图。 */
  readonly owner?: string | undefined;
  /** 响应的解析方式（JSON-RPC 为 json，/metrics 为 text）。 */
  readonly parse?: 'json' | 'text' | undefined;
}

/** 管理器统一错误映射输出；ApiClient 再把成功体收窄为生成契约类型。 */
export interface RequestOutcome {
  readonly value: unknown;
  readonly requestId: string;
  readonly status: number;
  readonly traceId: string | undefined;
}

/**
 * 浏览器请求管理：一个请求一个 AbortController，支持截止时间/取消、稳定错误分类、
 * 401 单列与读请求指数退避重试。不重试网络写或长操作，不把成功结果写入调用方 UI。
 */
export class RequestManager {
  private readonly active = new Set<AbortController>();
  private readonly owned = new Map<string, Set<AbortController>>();
  private readonly transport: HttpTransport;
  private readonly newRequestId: () => string;
  private readonly onUnauthorized: () => void;

  public constructor(
    newRequestId: () => string,
    onUnauthorized: () => void,
    transport: HttpTransport = new FetchHttpTransport(),
  ) {
    this.newRequestId = newRequestId;
    this.onUnauthorized = onUnauthorized;
    this.transport = transport;
  }

  public async request(
    url: string,
    init: { readonly method: string; readonly headers: Readonly<Record<string, string>>; readonly body?: string },
    options: RequestOptions = {},
  ): Promise<RequestOutcome> {
    const attempts = Math.max(1, Math.min(4, options.retry?.maxAttempts ?? 1));
    const requestId = options.requestId ?? this.newRequestId();
    const traceparent = newTraceparent();
        if (options.signal?.aborted) throw this.abortedError(requestId);
    let attempt = 0;
    for (;;) {
      attempt += 1;
      try {
        const outcome = await this.once(url, init, options, requestId, traceparent);
        return outcome;
      } catch (error) {
    if (options.signal?.aborted) throw this.abortedError(requestId);
        if (attempt >= attempts || !(error instanceof RpcError) || !this.retryable(error)) throw error;
        const delay = (options.retry?.baseDelayMs ?? 150) * 2 ** (attempt - 1);
        await this.waitForRetry(delay, options.signal, requestId);
      }
    }
  }

  /** 取消某视图/会话拥有的全部在途请求（切换工作区或会话后旧响应不得回写新视图）。 */
  public cancelOwner(owner: string): void {
    const owned = this.owned.get(owner);
    if (owned === undefined) return;
    for (const controller of owned) controller.abort();
    this.owned.delete(owner);
  }

  /** 只有调用方声明为幂等的读请求才重试网络/超时错误；401/参数/业务冲突从不重试。 */
  private retryable(error: RpcError): boolean {
    if (error.appCode === 'aborted') return false;
    if (error.kind === 'network' || error.kind === 'bad-json') return true;
    return error.kind === 'http-status'
      && ((error.status ?? 0) >= 500 || error.status === 429);
  }

  private abortedError(requestId: string): RpcError {
    return new RpcError('network', L('请求已取消'), undefined, undefined, {
      requestId,
      appCode: 'aborted',
      category: 'cancellation',
      retryable: false,
      effect: 'none',
    });
  }

  private timeoutError(requestId: string, traceId?: string): RpcError {
    return new RpcError('network', L('请求超时；结果可能未知，请先查询操作快照'), undefined, undefined, {
      requestId,
      ...(traceId === undefined ? {} : { traceId }),
      appCode: 'timeout',
      category: 'availability',
      retryable: true,
      effect: 'possible',
    });
  }

  private waitForRetry(delayMs: number, signal: AbortSignal | undefined, requestId: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(this.abortedError(requestId));
        return;
      }
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(this.abortedError(requestId));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, delayMs);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async once(
    url: string,
    init: { readonly method: string; readonly headers: Readonly<Record<string, string>>; readonly body?: string },
    options: RequestOptions,
    requestId: string,
    traceparent: string,
  ): Promise<RequestOutcome> {
    if (options.signal?.aborted) throw this.abortedError(requestId);
    const controller = new AbortController();
    this.active.add(controller);
    if (options.owner !== undefined) {
      const owned = this.owned.get(options.owner) ?? new Set<AbortController>();
      owned.add(controller);
      this.owned.set(options.owner, owned);
    }
    let timedOut = false;
    const timeout = options.timeoutMs !== undefined && options.timeoutMs > 0
      ? setTimeout(() => { timedOut = true; controller.abort(); }, options.timeoutMs)
      : undefined;
    const abort = (): void => controller.abort(options.signal?.reason);
    if (options.signal?.aborted) abort();
    else options.signal?.addEventListener('abort', abort, { once: true });
    try {
      let res: Response;
      try {
        res = await this.transport.send(url, {
          ...init,
          headers: {
            ...init.headers,
            [HEADER.requestId]: requestId,
            [HEADER.traceparent]: traceparent,
          },
          signal: controller.signal,
        });
      } catch (error) {
        throw this.classifyTransportFailure(error, options, timedOut, requestId);
      }
      const resolvedRequestId = this.header(res, HEADER.requestId) ?? requestId;
      const traceId = this.header(res, HEADER.traceId);
      // 401 必须在正文解析前按 HTTP 状态判定：AuthMiddleware 的 401 响应体同样是
      // {"error": …}，若先走 JSON-RPC 解析会被当作普通 rpc-error（既不触发 onUnauthorized，
      // 也丢失统一授权文案）；text 解析（/metrics）也必须覆盖同样的鉴权失败路径。
      if (res.status === 401) {
        this.onUnauthorized();
        throw new RpcError('auth', L('需要授权：会话缺失或已失效——请用服务端新输出的一次性地址重新打开'), res.status, undefined, {
          requestId: resolvedRequestId,
          appCode: 'unauthorized',
          category: 'authentication',
          ...(traceId === undefined ? {} : { traceId }),
        });
      }
      if (options.parse === 'text') {
        if (res.ok === false) {
          throw new RpcError('http-status', L('metrics 请求失败：{status}', { status: res.status }), res.status, undefined, {
            requestId: resolvedRequestId,
            ...(traceId === undefined ? {} : { traceId }),
          });
        }
        try {
          const text = await res.text();
          if (timedOut || options.signal?.aborted) throw this.classifyBodyFailure(new Error('response read interrupted'), options, timedOut, resolvedRequestId, traceId);
          return { value: text, requestId: resolvedRequestId, status: res.status, traceId: traceId ?? undefined };
        } catch (error) {
          throw this.classifyBodyFailure(error, options, timedOut, resolvedRequestId, traceId);
        }
      }
      let data: unknown;
      try {
        data = await res.json();
        if (timedOut || options.signal?.aborted) throw this.classifyBodyFailure(new Error('response read interrupted'), options, timedOut, resolvedRequestId, traceId);
      } catch (error) {
        if (timedOut || options.signal?.aborted) {
          throw this.classifyBodyFailure(error, options, timedOut, resolvedRequestId, traceId);
        }
        data = undefined;
      }
      const envelope = typeof data === 'object' && data !== null ? data as {
        readonly result?: unknown;
        readonly error?: { readonly message?: unknown; readonly code?: unknown; readonly data?: unknown };
      } : undefined;
      if (envelope !== undefined && typeof envelope.error === 'object' && envelope.error !== null) {
        const errorCode = typeof envelope.error.code === 'number' ? envelope.error.code : -32000;
        const meta = this.errorMetadata(envelope.error.data, resolvedRequestId, traceId);
        throw new RpcError('rpc-error', typeof envelope.error.message === 'string' ? envelope.error.message : L('RPC 错误（code {code}）', { code: errorCode }), undefined, errorCode, meta);
      }
      if (res.ok === false) {
        throw new RpcError('http-status', L('RPC 请求失败：HTTP {status}', { status: res.status }), res.status, undefined, {
          requestId: resolvedRequestId,
          ...(traceId === undefined ? {} : { traceId }),
        });
      }
      if (envelope === undefined) {
        throw new RpcError('bad-json', L('RPC 响应不是合法 JSON'), undefined, undefined, { requestId: resolvedRequestId });
      }
      return { value: envelope.result, requestId: resolvedRequestId, status: res.status, traceId: traceId ?? undefined };
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      options.signal?.removeEventListener('abort', abort);
      this.active.delete(controller);
      if (options.owner !== undefined) {
        const owned = this.owned.get(options.owner);
        owned?.delete(controller);
        if (owned?.size === 0) this.owned.delete(options.owner);
      }
    }
  }

  private classifyTransportFailure(
    error: unknown,
    options: RequestOptions,
    timedOut: boolean,
    requestId: string,
  ): RpcError {
    if (timedOut) return this.timeoutError(requestId);
    if (options.signal?.aborted) return this.abortedError(requestId);
    const reason = error instanceof Error ? error.message : String(error);
    return new RpcError('network', L('无法连接服务端（服务未运行或网络不可达）：{reason}', { reason }), undefined, undefined, {
      requestId,
    });
  }

  private classifyBodyFailure(
    error: unknown,
    options: RequestOptions,
    timedOut: boolean,
    requestId: string,
    traceId?: string,
  ): RpcError {
    if (timedOut) return this.timeoutError(requestId, traceId);
    if (options.signal?.aborted) return this.abortedError(requestId);
    const reason = error instanceof Error ? error.message : String(error);
    return new RpcError('network', L('读取响应失败：{reason}', { reason }), undefined, undefined, {
      requestId,
      ...(traceId === undefined ? {} : { traceId }),
    });
  }

  private errorMetadata(raw: unknown, fallbackRequestId: string, fallbackTraceId?: string): RpcAppErrorMetadata {
    const data = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {};
    const app = typeof data['appError'] === 'object' && data['appError'] !== null ? data['appError'] as Record<string, unknown> : {};
    const appCode = typeof app['code'] === 'string' && (APP_ERROR_CODES as readonly string[]).includes(app['code'])
      ? app['code'] as NonNullable<RpcAppErrorMetadata['appCode']>
      : undefined;
    const category = typeof app['category'] === 'string' && (APP_ERROR_CATEGORIES as readonly string[]).includes(app['category'])
      ? app['category'] as NonNullable<RpcAppErrorMetadata['category']>
      : undefined;
    const effect = typeof app['effect'] === 'string' && (APP_ERROR_EFFECTS as readonly string[]).includes(app['effect'])
      ? app['effect'] as NonNullable<RpcAppErrorMetadata['effect']>
      : undefined;
    const detailsValue = app['details'] ?? data['details'];
    const details = typeof detailsValue === 'object' && detailsValue !== null && !Array.isArray(detailsValue)
      ? detailsValue as Readonly<Record<string, unknown>>
      : undefined;
    return {
      requestId: typeof app['requestId'] === 'string' && app['requestId'] !== '' ? app['requestId'] : fallbackRequestId,
      ...(typeof app['traceId'] === 'string' && app['traceId'] !== ''
        ? { traceId: app['traceId'] }
        : fallbackTraceId === undefined || fallbackTraceId === '' ? {} : { traceId: fallbackTraceId }),
      ...(appCode === undefined ? {} : { appCode }),
      ...(category === undefined ? {} : { category }),
      ...(typeof app['retryable'] === 'boolean' ? { retryable: app['retryable'] } : {}),
      ...(effect === undefined ? {} : { effect }),
      ...(typeof app['operationId'] === 'string' && app['operationId'] !== '' ? { operationId: app['operationId'] } : {}),
      ...(details === undefined ? {} : { details }),
    };
  }

  private header(response: Response, name: string): string | undefined {
    try {
      return response.headers.get(name) ?? undefined;
    } catch {
      return undefined;
    }
  }
}

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { ENV, HEADER } from '@attestkern/app-contracts';

/** 单次入站请求的关联字段与等待生命周期信号。 */
export interface AppRequestContext {
  readonly requestId: string;
  readonly traceId: string;
  readonly traceparent: string | undefined;
  readonly deadlineAt: number | undefined;
  /** 只表示连接/等待生命周期；写操作是否可取消由业务策略另判。 */
  readonly signal: AbortSignal;
}

/** 构造请求关联上下文时可注入的字段。 */
export interface AppRequestContextInput {
  readonly requestId?: string | undefined;
  readonly traceId?: string | undefined;
  readonly traceparent?: string | undefined;
  readonly deadlineAt?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** X-Request-Id / X-Trace-Id 的安全字符集与上限（拒绝日志注入与无界字段）。 */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/u;
const ZERO_TRACE = '0'.repeat(32);
const ZERO_PARENT = '0'.repeat(16);

/**
 * 入站请求上下文：AsyncLocalStorage 让日志、业务用例和受控子进程共享同一关联字段。
 * 这里只传播 requestId/traceId/traceparent，不读取或传播认证凭据。
 */
export class RequestContext {
  private static readonly storage = new AsyncLocalStorage<AppRequestContext>();

  /** 创建已校验/补全的请求上下文。 */
  public static create(input: AppRequestContextInput = {}): AppRequestContext {
    const traceparent = RequestContext.normalizeTraceparent(input.traceparent);
    const requestId = RequestContext.validId(input.requestId) ?? randomUUID();
    const traceId =
      RequestContext.validId(input.traceId) ??
      RequestContext.traceIdFromTraceparent(traceparent) ??
      randomBytes(16).toString('hex');
    return {
      requestId,
      traceId,
      traceparent: traceparent ?? RequestContext.outboundTraceparent(traceId),
      deadlineAt: input.deadlineAt,
      signal: input.signal ?? new AbortController().signal,
    };
  }

  /** 从 HTTP 头解析上下文；调用方负责连接断开信号。 */
  public static fromHeaders(
    headers: IncomingHttpHeaders,
    signal: AbortSignal,
    deadlineAt?: number,
  ): AppRequestContext {
    return RequestContext.create({
      requestId: RequestContext.headerText(headers[HEADER.requestId.toLowerCase()]),
      traceId: RequestContext.headerText(headers[HEADER.traceId.toLowerCase()]),
      traceparent: RequestContext.headerText(headers[HEADER.traceparent.toLowerCase()]),
      ...(deadlineAt === undefined ? {} : { deadlineAt }),
      signal,
    });
  }

  /** 在当前异步调用链内运行。 */
  public static run<T>(context: AppRequestContext, action: () => T): T {
    return RequestContext.storage.run(context, action);
  }

  /** 读取当前上下文；非请求调用（启动/定时任务）返回 undefined。 */
  public static current(): AppRequestContext | undefined {
    return RequestContext.storage.getStore();
  }

  /** 受控子进程只接收允许的关联字段，不继承父进程其余环境。 */
  public static propagationEnv(): NodeJS.ProcessEnv {
    const current = RequestContext.current();
    if (current === undefined) return {};
    return {
      [ENV.requestId]: current.requestId,
      [ENV.traceId]: current.traceId,
      ...(current.traceparent === undefined ? {} : { [ENV.traceparent]: current.traceparent }),
    };
  }

  /** 继承既有子进程环境并叠加允许的关联字段；调用方无需自行拼环境表。 */
  public static inheritedEnv(): NodeJS.ProcessEnv {
    return { ...process.env, ...RequestContext.propagationEnv() };
  }

  /** 校验 W3C traceparent；非法或全零标识一律拒绝。 */
  public static normalizeTraceparent(raw: string | undefined): string | undefined {
    const value = raw?.trim().toLowerCase();
    if (value === undefined || value === '') return undefined;
    const match = TRACEPARENT.exec(value);
    if (match === null || match[1] === 'ff') return undefined;
    if (match[2] === ZERO_TRACE || match[3] === ZERO_PARENT) return undefined;
    return value;
  }

  /** 输入头中的第一个字符串值。 */
  private static headerText(value: string | string[] | undefined): string | undefined {
    return typeof value === 'string' ? value : undefined;
  }

  /** 只接受短、安全、可打印的关联 ID；非法入站值改为服务端生成。 */
  private static validId(raw: string | undefined): string | undefined {
    const value = raw?.trim();
    return value !== undefined && SAFE_ID.test(value) ? value : undefined;
  }

  /** 从合法 traceparent 提取 32 位十六进制 trace-id。 */
  private static traceIdFromTraceparent(traceparent: string | undefined): string | undefined {
    return traceparent === undefined ? undefined : TRACEPARENT.exec(traceparent)?.[2];
  }

  /** 新 trace 生成合法 W3C traceparent；保留已有 32 位 trace-id 时只生成新 span-id。 */
  private static outboundTraceparent(traceId: string): string | undefined {
    if (!/^[0-9a-f]{32}$/u.test(traceId) || traceId === ZERO_TRACE) return undefined;
    return `00-${traceId}-${randomBytes(8).toString('hex')}-01`;
  }
}

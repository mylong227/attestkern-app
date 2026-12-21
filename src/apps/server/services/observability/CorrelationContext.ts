import { AsyncLocalStorage } from 'node:async_hooks';
import { RequestContext } from '../../runtime/RequestContext.ts';

/** 跨后台操作/工作区任务的关联字段；不携带 token、认证头或 payload。 */
export interface CorrelationFields {
  readonly requestId?: string;
  readonly traceId?: string;
  readonly operationId?: string;
  readonly workspaceId?: string;
}

/**
 * 范围化关联上下文：在既有请求级 RequestContext 之上补 operationId/workspaceId。
 * 读取时请求级 requestId/traceId 优先（与 HTTP/RPC 回传一致），无请求上下文时使用范围值。
 */
export class CorrelationContext {
  private static readonly storage = new AsyncLocalStorage<CorrelationFields>();

  /** 在合并后的关联上下文中执行异步/同步工作；作用域结束后自动恢复。 */
  public static run<T>(fields: CorrelationFields, action: () => T): T {
    const parent = CorrelationContext.storage.getStore() ?? {};
    const next: {
      requestId?: string;
      traceId?: string;
      operationId?: string;
      workspaceId?: string;
    } = {};
    for (const key of ['requestId', 'traceId', 'operationId', 'workspaceId'] as const) {
      const value = fields[key] ?? parent[key];
      if (typeof value === 'string' && value.trim() !== '') next[key] = value.trim();
    }
    return CorrelationContext.storage.run(next, action);
  }

  /** 当前调用链的关联字段；请求内自动带上 RequestContext 的 requestId/traceId。 */
  public static current(): CorrelationFields {
    const scoped = CorrelationContext.storage.getStore();
    const request = RequestContext.current();
    const merged: {
      requestId?: string;
      traceId?: string;
      operationId?: string;
      workspaceId?: string;
    } = {};
    for (const key of ['operationId', 'workspaceId'] as const) {
      const value = scoped?.[key];
      if (value !== undefined) merged[key] = value;
    }
    const requestId = request?.requestId ?? scoped?.requestId;
    const traceId = request?.traceId ?? scoped?.traceId;
    if (requestId !== undefined) merged.requestId = requestId;
    if (traceId !== undefined) merged.traceId = traceId;
    return merged;
  }
}

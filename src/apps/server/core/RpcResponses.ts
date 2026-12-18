import type { RpcResponse, RpcMessage } from '../../../host/kernel/runtime.ts';
import { AppError } from '../runtime/AppError.ts';
import type { AppRequestContext } from '../runtime/RequestContext.ts';

/**
 * 构造唯一形态的 JSON-RPC 错误响应。
 *
 * 数字码只用于 JSON-RPC 2.0 兼容；稳定应用语义统一放在 `error.data.appError`。
 */
export function rpcErrorResponse(
  id: number | string,
  error: AppError,
  message: string = error.message,
  context?: AppRequestContext,
): RpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: error.jsonRpcCode,
      message,
      data: { appError: error.toData(context) },
    },
  };
}

/** 把异常归一后构造 JSON-RPC 错误响应。 */
export function rpcErrorFromUnknown(
  id: number | string,
  error: unknown,
  context?: AppRequestContext,
): RpcResponse {
  const normalized = AppError.fromUnknown(error);
  return rpcErrorResponse(id, normalized, normalized.message, context);
}

/** 传输接口只要求 RpcMessage；结构化错误响应与其同形。 */
export function asRpcMessage(response: RpcResponse): RpcMessage {
  return response;
}

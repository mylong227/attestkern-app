/**
 * 应用错误目录（前后端、HTTP、JSON-RPC 与嵌入 API 共用）。
 *
 * 稳定语义只由 `AppErrorCode` 表达；`message` 可以本地化，`messageKey` 用于诊断与后续翻译，
 * 调用方不得再从自然语言文案反推错误类别。
 */

/** JSON-RPC 2.0 保留错误码。 */
export const PARSE_ERROR_CODE = -32700;
export const INVALID_REQUEST_CODE = -32600;
export const METHOD_NOT_FOUND_CODE = -32601;
export const INVALID_PARAMS_CODE = -32602;
export const INTERNAL_ERROR_CODE = -32603;

/** 应用服务端扩展错误码（保持既有兼容值）。 */
export const SERVER_ERROR_CODE = -32000;
export const UNAUTHORIZED_CODE = -32001;
export const SERVER_WAIT_TIMEOUT_CODE = -32002;
export const FORBIDDEN_CODE = -32003;

/** 应用稳定错误码。 */
export const APP_ERROR_CODES = [
  'parse_error',
  'invalid_request',
  'method_not_found',
  'validation_failed',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'rate_limited',
  'unavailable',
  'timeout',
  'aborted',
  'internal',
] as const;

/** 稳定应用错误码联合。 */
export type AppErrorCode = (typeof APP_ERROR_CODES)[number];

/** 错误大类（调用方据此决定恢复路径，不读取展示文案）。 */
export const APP_ERROR_CATEGORIES = [
  'protocol',
  'validation',
  'authentication',
  'authorization',
  'resource',
  'conflict',
  'capacity',
  'availability',
  'cancellation',
  'internal',
] as const;

/** 错误类别联合。 */
export type AppErrorCategory = (typeof APP_ERROR_CATEGORIES)[number];

/** 操作副作用状态：调用方据此决定是否可以安全重试。 */
export const APP_ERROR_EFFECTS = ['none', 'possible', 'committed'] as const;

/** 副作用状态联合。 */
export type AppErrorEffect = (typeof APP_ERROR_EFFECTS)[number];

/** 单个错误码的稳定元数据。 */
export interface AppErrorDefinition {
  readonly category: AppErrorCategory;
  readonly messageKey: string;
  readonly retryable: boolean;
  readonly effect: AppErrorEffect;
  /** JSON-RPC 兼容码；稳定应用语义始终读取 `data.appError.code`。 */
  readonly jsonRpcCode: number;
}

/** 稳定错误目录：新增错误码必须在这里一次声明，不允许调用点各自猜码。 */
export const APP_ERROR_CATALOG: Readonly<Record<AppErrorCode, AppErrorDefinition>> = {
  parse_error: {
    category: 'protocol',
    messageKey: 'error.protocol.parse',
    retryable: false,
    effect: 'none',
    jsonRpcCode: PARSE_ERROR_CODE,
  },
  invalid_request: {
    category: 'protocol',
    messageKey: 'error.protocol.invalid_request',
    retryable: false,
    effect: 'none',
    jsonRpcCode: INVALID_REQUEST_CODE,
  },
  method_not_found: {
    category: 'protocol',
    messageKey: 'error.protocol.method_not_found',
    retryable: false,
    effect: 'none',
    jsonRpcCode: METHOD_NOT_FOUND_CODE,
  },
  validation_failed: {
    category: 'validation',
    messageKey: 'error.validation.failed',
    retryable: false,
    effect: 'none',
    jsonRpcCode: INVALID_PARAMS_CODE,
  },
  unauthorized: {
    category: 'authentication',
    messageKey: 'error.auth.unauthorized',
    retryable: false,
    effect: 'none',
    jsonRpcCode: UNAUTHORIZED_CODE,
  },
  forbidden: {
    category: 'authorization',
    messageKey: 'error.auth.forbidden',
    retryable: false,
    effect: 'none',
    jsonRpcCode: FORBIDDEN_CODE,
  },
  not_found: {
    category: 'resource',
    messageKey: 'error.resource.not_found',
    retryable: false,
    effect: 'none',
    jsonRpcCode: SERVER_ERROR_CODE,
  },
  conflict: {
    category: 'conflict',
    messageKey: 'error.conflict',
    retryable: false,
    effect: 'none',
    jsonRpcCode: SERVER_ERROR_CODE,
  },
  rate_limited: {
    category: 'capacity',
    messageKey: 'error.capacity.rate_limited',
    retryable: true,
    effect: 'none',
    jsonRpcCode: SERVER_ERROR_CODE,
  },
  unavailable: {
    category: 'availability',
    messageKey: 'error.availability.unavailable',
    retryable: true,
    effect: 'none',
    jsonRpcCode: SERVER_ERROR_CODE,
  },
  timeout: {
    category: 'availability',
    messageKey: 'error.availability.timeout',
    retryable: true,
    effect: 'possible',
    jsonRpcCode: SERVER_WAIT_TIMEOUT_CODE,
  },
  aborted: {
    category: 'cancellation',
    messageKey: 'error.cancellation.aborted',
    retryable: false,
    effect: 'none',
    jsonRpcCode: SERVER_ERROR_CODE,
  },
  internal: {
    category: 'internal',
    messageKey: 'error.internal',
    retryable: false,
    effect: 'possible',
    jsonRpcCode: SERVER_ERROR_CODE,
  },
};

/** 应用错误的线上结构；HTTP 响应与 JSON-RPC `error.data.appError` 共用。 */
export interface AppErrorData {
  readonly code: AppErrorCode;
  readonly category: AppErrorCategory;
  readonly messageKey: string;
  readonly retryable: boolean;
  readonly effect: AppErrorEffect;
  readonly requestId?: string;
  readonly traceId?: string;
  readonly operationId?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** JSON-RPC 兼容码位联合。 */
export type RpcErrorCode = number;

/** 应用错误码 → JSON-RPC 兼容码。 */
export function jsonRpcCodeForAppError(code: AppErrorCode): number {
  return APP_ERROR_CATALOG[code].jsonRpcCode;
}

/** 兼容旧调用：传入已分类的 JSON-RPC 码判断是否值得原样重试。 */
export function isRetryableRpcError(code: number): boolean {
  const matches = Object.values(APP_ERROR_CATALOG).filter(
    (definition) => definition.jsonRpcCode === code,
  );
  return matches.length > 0 && matches.every((definition) => definition.retryable);
}

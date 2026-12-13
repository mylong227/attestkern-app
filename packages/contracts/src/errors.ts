/**
 * JSON-RPC 错误码单一真源（前后端共享）。
 *
 * 码位语义沿用 JSON-RPC 2.0 与既有服务端区间；`retryable` 只表达“同一请求重试是否有意义”，
 * 不表达“用户是否应立刻重试”（超时可能仍在后台执行，见 `-32002` 的说明）。
 */

/** 服务端等待超时码（回合可能仍在后台继续）。 */
export const SERVER_WAIT_TIMEOUT_CODE = -32002;
/** 调用方参数问题码（JSON-RPC 2.0 Invalid params）。 */
export const INVALID_PARAMS_CODE = -32602;
/** 未认证 / 令牌无效。 */
export const UNAUTHORIZED_CODE = -32001;
/** 主体无权访问（企业鉴权允许列表拒绝）。 */
export const FORBIDDEN_CODE = -32003;
/** 其它服务端错误（兜底）。 */
export const SERVER_ERROR_CODE = -32000;

/** 应用可识别的错误码联合。 */
export type RpcErrorCode =
  | typeof SERVER_WAIT_TIMEOUT_CODE
  | typeof INVALID_PARAMS_CODE
  | typeof UNAUTHORIZED_CODE
  | typeof FORBIDDEN_CODE
  | typeof SERVER_ERROR_CODE;

/** 每个错误码的可重试性与用户提示分类。 */
export const RPC_ERROR_CATALOG: Readonly<
  Record<RpcErrorCode, { readonly retryable: boolean; readonly kind: string }>
> = {
  [SERVER_WAIT_TIMEOUT_CODE]: { retryable: true, kind: 'timeout' },
  [INVALID_PARAMS_CODE]: { retryable: false, kind: 'invalid_params' },
  [UNAUTHORIZED_CODE]: { retryable: false, kind: 'unauthorized' },
  [FORBIDDEN_CODE]: { retryable: false, kind: 'forbidden' },
  [SERVER_ERROR_CODE]: { retryable: false, kind: 'server' },
};

/**
 * 调用方参数问题的消息形态（域模块约定：出错即抛这些前缀形态的 Error）。
 * 保守只认三类已被判据钉住的真实形态，漏网的继续落 `-32000` 兜底。
 */
const CALLER_FAULT_RE = /^(?:[^：\n]{1,80} 需要 |未找到|[^：\n]{1,80} 拒绝)/u;

/**
 * 把失败原因文本分类成 JSON-RPC 错误码（纯函数）。
 * @param text 失败原因文本（Error.message）
 * @returns 等待超时 / 调用方参数问题 / 其它服务端错误
 */
export function rpcErrorCodeFor(text: string): RpcErrorCode {
  if (text.startsWith('RPC 超时')) return SERVER_WAIT_TIMEOUT_CODE;
  if (CALLER_FAULT_RE.test(text)) return INVALID_PARAMS_CODE;
  return SERVER_ERROR_CODE;
}

/**
 * 该错误码是否值得原样重试。
 * @param code 错误码
 * @returns 可重试为 true
 */
export function isRetryableRpcError(code: number): boolean {
  return (RPC_ERROR_CATALOG as Record<number, { retryable: boolean } | undefined>)[code]
    ?.retryable === true;
}
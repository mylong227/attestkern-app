/** 兼容转发：错误目录单一真源在 `@attestkern/app-contracts/errors`。 */
export {
  APP_ERROR_CATALOG,
  APP_ERROR_CODES,
  FORBIDDEN_CODE,
  INTERNAL_ERROR_CODE,
  INVALID_PARAMS_CODE,
  INVALID_REQUEST_CODE,
  METHOD_NOT_FOUND_CODE,
  PARSE_ERROR_CODE,
  SERVER_ERROR_CODE,
  SERVER_WAIT_TIMEOUT_CODE,
  UNAUTHORIZED_CODE,
  isRetryableRpcError,
  jsonRpcCodeForAppError,
} from '@attestkern/app-contracts/errors';
export type {
  AppErrorCategory,
  AppErrorCode,
  AppErrorData,
  AppErrorEffect,
  RpcErrorCode,
} from '@attestkern/app-contracts/errors';

/**
 * JSON-RPC 错误码：**单一真源已迁至 `@attestkern/app-contracts/errors`**。
 *
 * 本文件只保留兼容转发，调用点零改动；新增码位/重试语义请改 contracts 包，
 * 前后端会同时获得同一份定义。
 */
export {
  FORBIDDEN_CODE,
  INVALID_PARAMS_CODE,
  RPC_ERROR_CATALOG,
  SERVER_ERROR_CODE,
  SERVER_WAIT_TIMEOUT_CODE,
  UNAUTHORIZED_CODE,
  isRetryableRpcError,
  rpcErrorCodeFor,
} from '@attestkern/app-contracts/errors';
export type { RpcErrorCode } from '@attestkern/app-contracts/errors';
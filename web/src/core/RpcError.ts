// RPC 错误的**稳定分类**（kind/status/code）+ 错误码转发。传输本体在 `ApiClient.ts`，
// 两者拆开是因为它们的变化原因不同：错误分类被渲染层/调用方消费，传输本体是域组合根。
//
// 错误码单一真源在 contracts/errors（前后端共享）；此处只做兼容 re-export，
// 禁止在本文件新增字面量码位——新码进 contracts 后两边同时获得。
import {
  SERVER_WAIT_TIMEOUT_CODE,
  INVALID_PARAMS_CODE,
} from '@attestkern/app-contracts/errors';
import type { RpcErrorCode } from '@attestkern/app-contracts/errors';

export { SERVER_WAIT_TIMEOUT_CODE, INVALID_PARAMS_CODE };
export type { RpcErrorCode };

/** RPC 失败的稳定种类（渲染层据此给**可执行**建议；文案与判定解耦）。 */
export type RpcErrorKind = 'rpc-error' | 'auth' | 'http-status' | 'bad-json' | 'network';

/** 带稳定种类的 RPC 错误：`kind`/`status`/`code` 供调用方分类，`message` 是已本地化的展示文案。 */
export class RpcError extends Error {
  /** 稳定种类。 */
  public readonly kind: RpcErrorKind;
  /** HTTP 状态码（kind = 'http-status' 时存在）。 */
  public readonly status: number | undefined;
  /** JSON-RPC 协议错误码（后端回 error 对象时存在；如桥接超时 -32002）。 */
  public readonly code: number | undefined;

  /**
   * @param kind 稳定种类。
   * @param message 已本地化的展示文案。
   * @param status HTTP 状态码（可选）。
   * @param code JSON-RPC 协议错误码（可选）。
   */
  public constructor(kind: RpcErrorKind, message: string, status?: number, code?: number) {
    super(message);
    this.name = 'RpcError';
    this.kind = kind;
    this.status = status;
    this.code = code;
  }

  /**
   * 把任意抛出值分类成稳定种类（非 RpcError 的未知错误返回 undefined）。
   * @param error 抛出值。
   * @returns 稳定种类；未知错误 undefined。
   */
  public static kindOf(error: unknown): RpcErrorKind | undefined {
    return error instanceof RpcError ? error.kind : undefined;
  }
}

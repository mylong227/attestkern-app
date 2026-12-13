import type { RpcMethod } from './rpc-methods.ts';

/** RPC 参数（对象；具体字段由方法 schema 约束，生成客户端后续收紧）。 */
export type RpcParams = Readonly<Record<string, unknown>>;

/** 传输层唯一入口：方法名 + 参数 → 结果。 */
export type RpcCall = <T = unknown>(method: RpcMethod, params?: RpcParams) => Promise<T>;

/** 应用 RPC 客户端（方法名受 139 条清单约束，避免手写字符串漂移）。 */
export interface AppRpcClient {
  readonly call: RpcCall;
}

/**
 * 用注入的传输构造客户端。
 * @param call 传输实现（HTTP/WS/嵌入均可）
 * @returns 类型化客户端
 */
export function createAppRpcClient(call: RpcCall): AppRpcClient {
  return { call };
}
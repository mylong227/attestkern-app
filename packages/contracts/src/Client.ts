import type { RpcMethod } from './RpcMethods.ts';
import type { RpcParamsOf } from './RpcParamsOf.ts';

/** RPC 参数（对象；具体字段由方法 schema 约束）。 */
export type RpcParams = Readonly<Record<string, unknown>>;

/** 传输层唯一入口：方法名 + 参数 → 结果。 */
export type RpcCall = <T = unknown>(method: RpcMethod, params?: RpcParams) => Promise<T>;

/**
 * 按方法类型化的调用入口（P1-3 收紧）：`call('threads.get', { threadId: 'x' })` 的参数
 * 形状受 {@link RpcParamsOf} 约束——前端传错字段名/类型在 tsc 直接红，不再等到运行期。
 * 泛型 `T` 仍由调用方标注返回类型（域 API 类已逐方法标注）。
 */
export type TypedRpcCall = <M extends RpcMethod>(
  method: M,
  params?: RpcParamsOf[M],
) => Promise<unknown>;

/** 应用 RPC 客户端（方法名 + 参数均受契约约束，避免手写字符串/字段漂移）。 */
export interface AppRpcClient {
  readonly call: TypedRpcCall;
}

/**
 * 用注入的传输构造客户端。
 * @param call 传输实现（HTTP/WS/嵌入均可）；宽松 RpcCall 可直接赋给 TypedRpcCall
 * @returns 类型化客户端
 */
export function createAppRpcClient(call: RpcCall): AppRpcClient {
  return { call };
}

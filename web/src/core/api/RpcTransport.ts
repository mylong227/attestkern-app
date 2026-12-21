/** ApiClient 对域对象暴露的传输面（W4 域拆分）：统一 JSON-RPC 入口的**可调用函数型**——
 * 域类 `this.rpc('x.y', params)` 直呼形态保留（apiClientParity 按该字面量提取）；错误分类、
 * 鉴权头与 nextId 仍归 ApiClient 本体（构造时以泛型箭头绑定 `this.rpc`）。
 *
 * P1-3 收紧（2026-12-14）：入参形状受 `RpcParamsOf` 按方法约束（传错字段名/类型 tsc 红）；
 * 返回值经泛型 `T` 由域 API 方法标注——`Promise<unknown>` 逐域清零。 */
import type { RpcMethod, RpcParamsOf } from '@attestkern/app-contracts';
import type { RequestOptions } from '../RequestManager.ts';
export type ApiTransport = <M extends RpcMethod, T = unknown>(
  method: M,
  params?: RpcParamsOf[M],
  options?: RequestOptions,
) => Promise<T>;

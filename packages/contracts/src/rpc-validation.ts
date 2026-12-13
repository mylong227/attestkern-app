import type { RpcMethod } from './rpc-methods.ts';
import { RPC_PARAM_SCHEMAS } from './rpc-params.ts';

/** 参数校验问题（路径 + 可读原因）。 */
export interface RpcParamIssue {
  /** 字段路径（如 `params.sessionId`）。 */
  readonly path: string;
  /** 可读原因。 */
  readonly message: string;
}

/**
 * 校验 RPC 参数（边界层，fail-closed）。
 *
 * 只校验 schema 已声明的字段类型；未知字段放行（`additionalProperties: true`），
 * 避免把尚未声明的扩展参数误杀。空 schema 的方法只要求 params 是普通对象。
 * @param method 方法名
 * @param params 原始参数（undefined 视为空对象）
 * @returns 第一个问题；通过时 null
 */
export function validateRpcParams(
  method: RpcMethod | string,
  params: unknown,
): RpcParamIssue | null {
  if (params === undefined || params === null) return null;
  if (typeof params !== 'object' || Array.isArray(params)) {
    return { path: 'params', message: '必须是对象' };
  }
  const schema = RPC_PARAM_SCHEMAS[method as RpcMethod];
  if (schema === undefined) return null;
  const record = params as Record<string, unknown>;
  for (const [name, field] of Object.entries(schema)) {
    const value = record[name];
    if (value === undefined || field.type === 'unknown') continue;
    const ok =
      field.type === 'string'
        ? typeof value === 'string'
        : field.type === 'number'
          ? typeof value === 'number' && Number.isFinite(value)
          : field.type === 'boolean'
            ? typeof value === 'boolean'
            : field.type === 'array'
              ? Array.isArray(value)
              : typeof value === 'object' && value !== null && !Array.isArray(value);
    if (!ok) {
      return { path: `params.${name}`, message: `必须是 ${field.type}` };
    }
  }
  return null;
}
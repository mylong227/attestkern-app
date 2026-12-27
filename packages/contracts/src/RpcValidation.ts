import type { RpcMethod } from './RpcMethods.ts';
import type { RpcParamField } from './RpcParams.ts';
import { RPC_PARAM_SCHEMAS } from './RpcParams.ts';

/** 参数校验问题（路径 + 可读原因）。 */
export interface RpcParamIssue {
  readonly path: string;
  readonly message: string;
}

/**
 * 校验 RPC 参数（边界层，fail-closed）。
 *
 * 已声明字段递归校验类型、必填、枚举、格式与嵌套；未知字段继续放行以兼容扩展参数。
 */
export function validateRpcParams(
  method: RpcMethod | string,
  params: unknown,
): RpcParamIssue | null {
  if (params === undefined || params === null) {
    const schema = RPC_PARAM_SCHEMAS[method as RpcMethod];
    return schema === undefined ? null : validateObject(schema, {}, 'params');
  }
  if (typeof params !== 'object' || Array.isArray(params)) {
    return { path: 'params', message: '必须是对象' };
  }
  const schema = RPC_PARAM_SCHEMAS[method as RpcMethod];
  if (schema === undefined) return null;
  return validateObject(schema, params as Record<string, unknown>, 'params');
}

function validateObject(
  fields: Readonly<Record<string, RpcParamField>>,
  value: Record<string, unknown>,
  path: string,
  additionalProperties = true,
): RpcParamIssue | null {
  for (const [name, field] of Object.entries(fields)) {
    const fieldValue = value[name];
    if (fieldValue === undefined) {
      if (field.required === true) return { path: `${path}.${name}`, message: '必填字段缺失' };
      continue;
    }
    const issue = validateField(field, fieldValue, `${path}.${name}`);
    if (issue !== null) return issue;
  }
  if (!additionalProperties) {
    for (const name of Object.keys(value)) {
      if (!Object.prototype.hasOwnProperty.call(fields, name)) {
        return { path: `${path}.${name}`, message: '不允许的扩展字段' };
      }
    }
  }
  return null;
}

function validateField(field: RpcParamField, value: unknown, path: string): RpcParamIssue | null {
  // null 的语义是**显式清除覆盖**（config.update 的 persistable 键），只对声明 nullable 的字段放行；
  // 其余字段收到 null 仍按类型校验失败——这样「清空」是可表达的，而误传 null 不会被静默吞掉。
  if (value === null) {
    return field.nullable === true ? null : { path, message: `必须是 ${field.type}（不接受 null）` };
  }
  if (field.enum !== undefined && !field.enum.includes(value as string | number | boolean)) {
    return { path, message: `必须是枚举值之一：${field.enum.map(String).join(', ')}` };
  }
  if (field.type === 'string') {
    if (typeof value !== 'string') return { path, message: '必须是 string' };
    return validateString(field, value, path);
  }
  if (field.type === 'number') {
    return typeof value === 'number' && Number.isFinite(value) ? null : { path, message: '必须是 number' };
  }
  if (field.type === 'boolean') {
    return typeof value === 'boolean' ? null : { path, message: '必须是 boolean' };
  }
  if (field.type === 'array') {
    if (!Array.isArray(value)) return { path, message: '必须是 array' };
    if (field.items === undefined) return null;
    for (let index = 0; index < value.length; index += 1) {
      const issue = validateField(field.items, value[index], `${path}[${String(index)}]`);
      if (issue !== null) return issue;
    }
    return null;
  }
  if (field.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { path, message: '必须是 object' };
    }
    return validateObject(
      field.properties ?? {},
      value as Record<string, unknown>,
      path,
      field.additionalProperties ?? true,
    );
  }
  return null;
}

function validateString(field: RpcParamField, value: string, path: string): RpcParamIssue | null {
  if (field.format === undefined) return null;
  if (field.format === 'path') {
    const normalized = value.replace(/\\/gu, '/');
    if (normalized === '' || normalized.startsWith('/') || /^[A-Za-z]:\//u.test(normalized)) {
      return { path, message: '必须是工作区相对路径' };
    }
    if (normalized.split('/').includes('..')) return { path, message: '路径不得越过工作区' };
    return null;
  }
  if (field.format === 'id' || field.format === 'id-or-empty') {
    if (field.format === 'id-or-empty' && value === '') return null;
    return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u.test(value)
      ? null
      : { path, message: '必须是稳定 id' };
  }
  if (field.format === 'iso-time') {
    return Number.isNaN(Date.parse(value)) ? { path, message: '必须是 ISO 时间' } : null;
  }
  if (field.format === 'sha256') {
    return /^(?:sha256:)?[a-f0-9]{64}$/iu.test(value)
      ? null
      : { path, message: '必须是 SHA-256' };
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? null
      : { path, message: '必须是 http(s) URL' };
  } catch {
    return { path, message: '必须是 http(s) URL' };
  }
}

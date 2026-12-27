import type { JsonSchema, ProtocolValidationIssue } from './ProtocolTypes.ts';

/**
 * 无依赖 JSON Schema 2020-12 子集校验器（协议用：type/required/properties/
 * additionalProperties/enum/const/anyOf/oneOf/items/string/number 限制）。
 * 不支持的关键字保持忽略，不假装覆盖完整 JSON Schema 规范。
 */
export class ProtocolValidator {
  public static validate(schema: JsonSchema, value: unknown, root: JsonSchema = schema, path = 'value'): ProtocolValidationIssue[] {
    if (schema === true) return [];
    if (schema === false) return [{ path, message: '不允许出现' }];
    if (schema.$ref !== undefined) {
      if (!schema.$ref.startsWith('#/')) return [{ path, message: `不支持的外部引用 ${schema.$ref}` }];
      let target: unknown = root;
      for (const part of schema.$ref.slice(2).split('/')) {
        target = typeof target === 'object' && target !== null
          ? (target as Record<string, unknown>)[part.replace(/~1/gu, '/').replace(/~0/gu, '~')]
          : undefined;
      }
      if (target === undefined) return [{ path, message: `引用不存在 ${schema.$ref}` }];
      return ProtocolValidator.validate(target as JsonSchema, value, root, path);
    }
    if (schema.anyOf !== undefined) {
      if (!schema.anyOf.some((branch) => ProtocolValidator.validate(branch, value, root, path).length === 0)) {
        return [{ path, message: '不满足任一允许的联合类型' }];
      }
      return [];
    }
    if (schema.oneOf !== undefined) {
      if (schema.oneOf.filter((branch) => ProtocolValidator.validate(branch, value, root, path).length === 0).length !== 1) {
        return [{ path, message: '必须且只能满足一个联合分支' }];
      }
      return [];
    }
    if (schema.allOf !== undefined) {
      return schema.allOf.flatMap((branch) => ProtocolValidator.validate(branch, value, root, path));
    }
    if (schema.const !== undefined && value !== schema.const) return [{ path, message: `必须等于 ${JSON.stringify(schema.const)}` }];
    if (schema.enum !== undefined && !schema.enum.includes(value)) return [{ path, message: '不在允许的枚举值中' }];
    if (value === null) {
      if (schema.nullable === true || (Array.isArray(schema.type) ? schema.type.includes('null') : schema.type === 'null')) return [];
      return [{ path, message: '不能为 null' }];
    }
    if (schema.type !== undefined) {
      const types = Array.isArray(schema.type) ? schema.type : [schema.type];
      if (!types.some((type) => ProtocolValidator.matchesType(type, value))) {
        return [{ path, message: `类型应为 ${types.join('|')}` }];
      }
    }
    if (typeof value === 'string') {
      if (schema.minLength !== undefined && value.length < schema.minLength) return [{ path, message: `长度不能小于 ${String(schema.minLength)}` }];
      if (schema.maxLength !== undefined && value.length > schema.maxLength) return [{ path, message: `长度不能大于 ${String(schema.maxLength)}` }];
      if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) return [{ path, message: '格式不合法' }];
      const formatIssue = schema.format === undefined ? undefined : ProtocolValidator.formatIssue(schema.format, value);
      if (formatIssue !== undefined) return [{ path, message: formatIssue }];
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return [{ path, message: '必须是有限数字' }];
      if (schema.minimum !== undefined && value < schema.minimum) return [{ path, message: `不能小于 ${String(schema.minimum)}` }];
      if (schema.maximum !== undefined && value > schema.maximum) return [{ path, message: `不能大于 ${String(schema.maximum)}` }];
    }
    if (Array.isArray(value)) {
      if (schema.minItems !== undefined && value.length < schema.minItems) return [{ path, message: `数组不能少于 ${String(schema.minItems)} 项` }];
      if (schema.maxItems !== undefined && value.length > schema.maxItems) return [{ path, message: `数组不能多于 ${String(schema.maxItems)} 项` }];
      if (schema.items !== undefined) {
        for (const [index, item] of value.entries()) {
          const issues = ProtocolValidator.validate(schema.items, item, root, `${path}[${String(index)}]`);
          if (issues.length > 0) return issues;
        }
      }
    }
    if (typeof value === 'object' && value !== null && !Array.isArray(value) && (schema.properties !== undefined || schema.required !== undefined || schema.additionalProperties === false)) {
      const object = value as Record<string, unknown>;
      for (const key of schema.required ?? []) {
        if (!Object.prototype.hasOwnProperty.call(object, key) || object[key] === undefined) {
          return [{ path: `${path}.${key}`, message: '必填字段缺失' }];
        }
      }
      for (const [key, child] of Object.entries(object)) {
        if (child === undefined) continue;
        const propertySchema = schema.properties?.[key];
        if (propertySchema !== undefined) {
          const issues = ProtocolValidator.validate(propertySchema, child, root, `${path}.${key}`);
          if (issues.length > 0) return issues;
        } else if (schema.additionalProperties === false) {
          return [{ path: `${path}.${key}`, message: '不允许的扩展字段' }];
        } else if (typeof schema.additionalProperties === 'object') {
          const issues = ProtocolValidator.validate(schema.additionalProperties, child, root, `${path}.${key}`);
          if (issues.length > 0) return issues;
        }
      }
    }
    return [];
  }

  private static matchesType(type: string, value: unknown): boolean {
    switch (type) {
      case 'object': return typeof value === 'object' && value !== null && !Array.isArray(value);
      case 'array': return Array.isArray(value);
      case 'string': return typeof value === 'string';
      case 'number': return typeof value === 'number' && Number.isFinite(value);
      case 'integer': return typeof value === 'number' && Number.isInteger(value);
      case 'boolean': return typeof value === 'boolean';
      case 'null': return value === null;
      default: return false;
    }
  }

  /** JSON Schema format 是注解；协议只对公开的参数格式（与 RpcValidation 同义）执行语义校验。 */
  private static formatIssue(format: string, value: string): string | undefined {
    if (format === 'path') {
      const normalized = value.replace(/\\/gu, '/');
      if (normalized === '' || normalized.startsWith('/') || /^[A-Za-z]:\//u.test(normalized)) {
        return '必须是工作区相对路径';
      }
      if (normalized.split('/').includes('..')) return '路径不得越过工作区';
      return undefined;
    }
    if (format === 'id' || format === 'id-or-empty') {
      if (format === 'id-or-empty' && value === '') return undefined;
      return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u.test(value) ? undefined : '必须是稳定 id';
    }
    if (format === 'iso-time') return Number.isNaN(Date.parse(value)) ? '必须是 ISO 时间' : undefined;
    if (format === 'sha256') return /^(?:sha256:)?[a-f0-9]{64}$/iu.test(value) ? undefined : '必须是 SHA-256';
    if (format === 'url') {
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? undefined : '必须是 http(s) URL';
      } catch {
        return '必须是 http(s) URL';
      }
    }
    return undefined;
  }
}

/** 结构化契约差异：仅比较同一 major 内的方法/入参/结果必填约束。 */
function schemaKinds(schema: JsonSchema): readonly string[] {
  if (schema === true || schema === false) return [String(schema)];
  if (schema.anyOf !== undefined) return ['anyOf', ...schema.anyOf.flatMap(schemaKinds)];
  if (schema.oneOf !== undefined) return ['oneOf', ...schema.oneOf.flatMap(schemaKinds)];
  if (schema.const !== undefined) return [`const:${JSON.stringify(schema.const)}`];
  if (schema.enum !== undefined) return [`enum:${schema.enum.map((entry) => JSON.stringify(entry)).sort().join('|')}`];
  if (schema.type !== undefined) return Array.isArray(schema.type) ? schema.type.map(String).sort() : [String(schema.type)];
  return ['any'];
}

export function diffProtocol(
  previous: { readonly methods: Readonly<Record<string, { readonly request: JsonSchema; readonly result: JsonSchema; readonly errors: readonly string[] }>> },
  current: { readonly methods: Readonly<Record<string, { readonly request: JsonSchema; readonly result: JsonSchema; readonly errors: readonly string[] }>> },
  allowBreaking = false,
): string[] {
  const changes: string[] = [];
  for (const [name, before] of Object.entries(previous.methods)) {
    const after = current.methods[name];
    if (after === undefined) {
      changes.push(`${name}: 方法已移除`);
      continue;
    }
    const beforeReq = before.request === true || before.request === false ? [] : before.request.required ?? [];
    const afterReq = after.request === true || after.request === false ? [] : after.request.required ?? [];
    for (const field of afterReq) {
      if (!beforeReq.includes(field)) changes.push(`${name}: 入参新增必填字段 ${field}`);
    }
    const beforeOut = before.result === true || before.result === false ? [] : before.result.required ?? [];
    const afterOut = after.result === true || after.result === false ? [] : after.result.required ?? [];
    for (const field of beforeOut) {
      if (!afterOut.includes(field)) changes.push(`${name}: 结果移除必填字段 ${field}`);
    }
    if (before.request === false && after.request !== false) changes.push(`${name}: 入参契约由拒绝变为接受`);
    if (before.result === false && after.result !== false) changes.push(`${name}: 结果契约由拒绝变为接受`);
    for (const code of before.errors) {
      if (!after.errors.includes(code)) changes.push(`${name}: 移除错误码 ${code}`);
    }
    for (const field of ['cancel', 'effect', 'idempotency', 'scope', 'sensitivity', 'timeoutMs'] as const) {
      const prior = before as unknown as Record<string, unknown>;
      const next = after as unknown as Record<string, unknown>;
      if (prior[field] !== undefined && JSON.stringify(prior[field]) !== JSON.stringify(next[field])) {
        changes.push(`${name}: 方法语义 ${field} 变化`);
      }
    }
    for (const direction of ['request', 'result'] as const) {
      const oldSchema = before[direction] === true || before[direction] === false ? undefined : before[direction];
      const newSchema = after[direction] === true || after[direction] === false ? undefined : after[direction];
      if (oldSchema === undefined || newSchema === undefined) continue;
      const oldKinds = schemaKinds(oldSchema);
      const newKinds = schemaKinds(newSchema);
      if (direction === 'result' && JSON.stringify(oldKinds) !== JSON.stringify(newKinds)) {
        changes.push(`${name}: 结果类型/联合分支变化`);
      }
      if (direction === 'request') {
        for (const removed of oldKinds.filter((kind) => !newKinds.includes(kind))) changes.push(`${name}: 入参不再接受 ${removed}`);
        for (const added of newKinds.filter((kind) => !oldKinds.includes(kind))) {
          if (added !== 'any') changes.push(`${name}: 入参收紧或替换为 ${added}`);
        }
        for (const field of oldSchema.enum ?? []) {
          if (newSchema.enum !== undefined && !newSchema.enum.includes(field)) changes.push(`${name}: 入参枚举移除 ${JSON.stringify(field)}`);
        }
      }
      for (const [field, prop] of Object.entries(oldSchema.properties ?? {})) {
        const replacement = newSchema.properties?.[field];
        if (replacement !== undefined && JSON.stringify(schemaKinds(prop)) !== JSON.stringify(schemaKinds(replacement))) {
          changes.push(`${name}: ${direction} 字段 ${field} 类型变化`);
        }
      }
      for (const [field, prop] of Object.entries(oldSchema.properties ?? {})) {
        if (typeof prop !== 'object' || typeof newSchema.properties?.[field] !== 'object') continue;
        const oldRequired = oldSchema.required?.includes(field) ?? false;
        const newRequired = newSchema.required?.includes(field) ?? false;
        if (direction === 'request' && !oldRequired && newRequired) changes.push(`${name}: 入参可选字段 ${field} 变为必填`);
        if (direction === 'result' && oldRequired && !newRequired) changes.push(`${name}: 结果必填字段 ${field} 变为可选`);
      }
    }
    if (before.request !== true && before.request !== false && after.request !== true && after.request !== false) {
      const beforeProps = before.request.properties ?? {};
      const afterProps = after.request.properties ?? {};
      for (const [field, oldProp] of Object.entries(beforeProps)) {
        const newProp = afterProps[field];
        if (newProp === undefined) {
          changes.push(`${name}: 入参移除字段 ${field}`);
          continue;
        }
        if (JSON.stringify(oldProp) !== JSON.stringify(newProp)) changes.push(`${name}: 入参字段类型/约束变化 ${field}`);
      }
      if (before.request.additionalProperties !== false && after.request.additionalProperties === false) {
        changes.push(`${name}: 入参由允许扩展变为严格`);
      }
    }
  }
  for (const name of Object.keys(current.methods)) {
    if (previous.methods[name] === undefined) changes.push(`${name}: 新增方法`);
  }
  void allowBreaking;
  return changes;
}

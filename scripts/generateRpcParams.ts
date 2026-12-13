#!/usr/bin/env node
/**
 * 生成 139 个 RPC 方法的**参数 schema 基线**。
 *
 * 数据来源（只做保守推断，不猜）：
 *  - Web 域客户端里 `this.rpc('method', { ... })` 的字面量对象：字段名与简单字面量类型；
 *  - 条件分支里的对象字面量（`x === undefined ? {} : { x }`）；
 *  - 无法推断的字段标 `unknown`；没有任何字面量调用的方法给空 schema（只校验 params 是对象）。
 *
 * 运行时只校验**已知字段出现时的类型**，未知字段仍放行（`additionalProperties: true`）——
 * 先消灭「0 schema」，字段必填/枚举/嵌套逐域收紧。
 *
 * 用法：`node scripts/generateRpcParams.ts`
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RPC_METHODS } from '../packages/contracts/src/rpc-methods.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API_DIR = join(ROOT, 'web', 'src', 'core', 'api');
const EXTRA = [join(ROOT, 'web', 'src', 'core', 'ApiClient.ts')];

type FieldType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'unknown';
type Schema = Record<string, FieldType>;

/** 合并类型：冲突降级 unknown。 */
function mergeType(left: FieldType | undefined, right: FieldType): FieldType {
  if (left === undefined || left === right) return right;
  return 'unknown';
}

/** 从值文本首 token 保守推断类型。 */
function inferType(value: string): FieldType {
  const text = value.trim();
  if (/^['"`]/u.test(text)) return 'string';
  if (/^-?\d+(?:\.\d+)?$/u.test(text)) return 'number';
  if (/^(?:true|false)$/u.test(text)) return 'boolean';
  if (text.startsWith('[')) return 'array';
  if (text.startsWith('{')) return 'object';
  return 'unknown';
}

/**
 * 解析从 `{` 开始的对象字面量，取顶层字段。
 * @param text 源文本
 * @param start `{` 的下标
 * @returns 字段表与结束下标
 */
function parseObject(text: string, start: number): { schema: Schema; end: number } {
  const schema: Schema = {};
  let index = start + 1;
  let depth = 0;
  let quote = '';
  let fieldStart = index;
  let expectKey = true;
  const flush = (end: number): void => {
    const segment = text.slice(fieldStart, end).trim();
    fieldStart = end + 1;
    if (segment === '' || segment.startsWith('...')) return;
    const colon = segment.indexOf(':');
    if (colon === -1) {
      const name = /^[A-Za-z_$][\w$]*$/u.exec(segment)?.[0];
      if (name !== undefined) schema[name] = mergeType(schema[name], 'unknown');
      return;
    }
    const rawName = segment.slice(0, colon).trim();
    const name =
      /^['"]([^'"]+)['"]$/u.exec(rawName)?.[1] ??
      /^[A-Za-z_$][\w$]*$/u.exec(rawName)?.[0];
    if (name === undefined) return;
    schema[name] = mergeType(schema[name], inferType(segment.slice(colon + 1)));
  };
  while (index < text.length) {
    const char = text[index]!;
    const next = text[index + 1] ?? '';
    if (quote !== '') {
      if (char === '\\') index += 1;
      else if (char === quote) quote = '';
      index += 1;
      continue;
    }
    if (char === '/' && next === '/') {
      const nl = text.indexOf('\n', index);
      index = nl === -1 ? text.length : nl + 1;
      continue;
    }
    if (char === '/' && next === '*') {
      const close = text.indexOf('*/', index + 2);
      index = close === -1 ? text.length : close + 2;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      index += 1;
      continue;
    }
    if (char === '{' || char === '[' || char === '(') {
      depth += 1;
      index += 1;
      continue;
    }
    if (char === '}' || char === ']' || char === ')') {
      if (depth === 0 && char === '}') {
        flush(index);
        return { schema, end: index + 1 };
      }
      depth -= 1;
      index += 1;
      continue;
    }
    if (char === ',' && depth === 0) {
      flush(index);
      expectKey = true;
      index += 1;
      continue;
    }
    if (expectKey) expectKey = false;
    index += 1;
  }
  flush(text.length);
  return { schema, end: text.length };
}

/** 扫描一个文件，填充 method → schema。 */
function scanFile(file: string, schemas: Map<string, Schema>): void {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return;
  }
  const call = /\.rpc\s*(?:<[^>]*>)?\s*\(\s*'([^']+)'\s*,/gu;
  let match: RegExpExecArray | null;
  while ((match = call.exec(text)) !== null) {
    const method = match[1]!;
    const schema = schemas.get(method) ?? {};
    const rest = text.slice(match.index + match[0].length);
    const firstBrace = rest.indexOf('{');
    if (firstBrace === -1) {
      schemas.set(method, schema);
      continue;
    }
    // 只接受「参数位置紧邻的对象/条件分支」：中间若出现 `)`，说明第二参不是字面量对象。
    const before = rest.slice(0, firstBrace);
    if (before.includes(')')) {
      schemas.set(method, schema);
      continue;
    }
    let cursor = firstBrace;
    while (cursor !== -1 && cursor < rest.length) {
      const parsed = parseObject(rest, cursor);
      Object.assign(schema, parsed.schema);
      // 条件分支：继续找下一个 `{`（同一参数表达式内）。
      const nextBrace = rest.indexOf('{', parsed.end);
      const nextClose = rest.indexOf(')', parsed.end);
      if (nextBrace === -1 || (nextClose !== -1 && nextClose < nextBrace)) break;
      cursor = nextBrace;
    }
    schemas.set(method, schema);
  }
}

const schemas = new Map<string, Schema>();
const files = [
  ...readdirSync(API_DIR)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => join(API_DIR, name)),
  ...EXTRA,
];
for (const file of files) scanFile(file, schemas);

const missing = RPC_METHODS.filter((method) => !schemas.has(method));
for (const method of missing) schemas.set(method, {});

const allFields = [...schemas.values()].flatMap((schema) => Object.values(schema));
const typedFields = allFields.filter((type) => type !== 'unknown').length;
const typedMethods = [...schemas.values()].filter((schema) =>
  Object.values(schema).some((type) => type !== 'unknown'),
).length;

const rows = RPC_METHODS.map((method) => {
  const schema = schemas.get(method) ?? {};
  const fields = Object.entries(schema)
    .map(([name, type]) => `    ${JSON.stringify(name)}: { type: '${type}' },`)
    .join('\n');
  return `  '${method}': {\n${fields}\n  },`;
}).join('\n');

writeFileSync(
  join(ROOT, 'packages', 'contracts', 'src', 'rpc-params.ts'),
  `// 由 scripts/generateRpcParams.ts 生成，勿手改。
// 重新生成：node scripts/generateRpcParams.ts
import type { RpcMethod } from './rpc-methods.ts';

/** 参数字段类型（unknown = 已知字段名但类型无法从字面量推断，不校验）。 */
export type RpcParamFieldType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'unknown';

/** 单个字段 schema。 */
export interface RpcParamField {
  readonly type: RpcParamFieldType;
}

/** 方法 → 参数字段表；空对象表示该方法的入参尚未声明（只校验 params 是对象）。 */
export const RPC_PARAM_SCHEMAS: Readonly<
  Record<RpcMethod, Readonly<Record<string, RpcParamField>>>
> = {
${rows}
};
`,
  'utf8',
);

process.stdout.write(
  `rpc-params: ${String(RPC_METHODS.length)} 方法 / ${String(typedMethods)} 个有类型字段 / ${String(typedFields)} 个已推断字段 / ${String(missing.length)} 个空 schema\n`,
);
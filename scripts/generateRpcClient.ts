#!/usr/bin/env node
/**
 * 生成按方法类型化的 RPC 调用面（`RpcParamsOf.ts`）。
 *
 * 数据来源 = 生成脚本里的同一张 OVERRIDES 表（服务端 handler 消费点）+ 字面量推断：
 * schema 有字段的 → 真实形状（required → 必填；enum → 字面量联合）；无入参方法 →
 * `Record<string, never>`（调用处传 `{}`）。生成物由 `tests/contractsParity.test.ts`
 * 与 tsc 共同把关：漏方法 = keyof 缺失即红。
 *
 * 用法：`node scripts/generateRpcClient.ts`（内部先跑 generateRpcParams 的推导逻辑）。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'packages', 'contracts', 'src', 'RpcParamsOf.ts');

/** 从生成脚本文本中抠出 OVERRIDES 对象字面量并求值（同一次单源，不做第二份手写）。 */
function loadOverrides(): Record<string, Record<string, unknown>> {
  const src = readFileSync(join(ROOT, 'scripts', 'generateRpcParams.ts'), 'utf8');
  const start = src.indexOf('const OVERRIDES');
  const objStart = src.indexOf('{', start);
  const endMarker = src.indexOf("'workspace.list': {}", objStart);
  const entryEnd = src.indexOf('},', endMarker) + 2;
  const body = src.slice(objStart, entryEnd) + '\n}';
  // OVERRIDES 字面量里用到 generateRpcParams 的字段构造助手（clearable* / KERNEL_ENUMS）——
  // 求值时连同这些助手一起注入，避免第二份实现漂移。
  const kernelEnums = evalKernelEnums(src);
  const fn = new Function(
    'id', 'text', 'bool', 'number', 'strings', 'clearable', 'clearableEnum', 'clearableSection', 'KERNEL_ENUMS',
    `return (${body});`,
  );
  return fn(
    (r = true) => ({ type: 'string', format: 'id', required: r }),
    (r = true) => ({ type: 'string', required: r }),
    (r = true) => ({ type: 'boolean', required: r }),
    (r = true) => ({ type: 'number', required: r }),
    (r = true) => ({ type: 'array', required: r, items: { type: 'string', required: r } }),
    (field: Record<string, unknown>) => ({ ...field, required: false, nullable: true }),
    (values: readonly string[]) => ({ type: 'string', enum: values, required: false, nullable: true }),
    () => ({ type: 'object', required: false, nullable: true }),
    kernelEnums,
  ) as Record<string, Record<string, unknown>>;
}

/** 取 `generateRpcParams.ts` 里 KERNEL_ENUMS 的求值结果（同一单一来源）。 */
function evalKernelEnums(src: string): Record<string, readonly string[]> {
  const start = src.indexOf('const KERNEL_ENUMS');
  const objStart = src.indexOf('{', start);
  const objEnd = src.indexOf('\n} as const;', objStart);
  const body = src.slice(objStart, objEnd + 2);
  return new Function(`return (${body});`)() as Record<string, readonly string[]>;
}

/** 把 OVERRIDES 字段表渲染成 TS 类型行。 */
function renderMethod(method: string, fields: Record<string, unknown>): string {
  const keys = Object.keys(fields);
  if (keys.length === 0) return `  '${method}': Record<string, never>;`;
  const rows = keys.map((name) => {
    const field = fields[name] as {
      type: string; required?: boolean; enum?: (string | number | boolean)[];
      items?: { type: string; format?: string };
      format?: string; nullable?: boolean;
    };
    const optional = field.required === true ? '' : '?';
    let ts: string;
    if (field.enum !== undefined) {
      ts = field.enum.map((value) => (typeof value === 'string' ? `'${value}'` : String(value))).join(' | ');
    } else if (field.type === 'array') {
      // 数组元素是对象时（delivery.plan 的 tasks / question.respond 的 answers 等）用
      // unknown[]；其余数组按 string[]。
      ts = field.items?.type === 'object' ? 'unknown[]' : 'string[]';
    } else if (field.type === 'object') {
      ts = 'Record<string, unknown>';
    } else if (field.format === 'id') {
      ts = 'string';
    } else {
      ts = field.type;
    }
    // nullable：null 是「显式清除该键」的合法值（config.update），调用方必须能表达。
    if (field.nullable === true) ts += ' | null';
    return `    ${name}${optional}: ${ts};`;
  });
  return `  '${method}': {\n${rows.join('\n')}\n  };`;
}

const overrides = loadOverrides();

// 全量方法清单（从 RpcMethods.ts 读取，避免再起 coreModules 进程）。
const methodsSrc = readFileSync(join(ROOT, 'packages', 'contracts', 'src', 'RpcMethods.ts'), 'utf8');
const methods = [...methodsSrc.matchAll(/'([a-z]+\.[a-zA-Z.]+)',/gu)].map((match) => match[1]!);

const lines = methods.map((method) => {
  const fields = overrides[method] ?? {};
  return renderMethod(method, fields as Record<string, unknown>);
});

writeFileSync(
  OUT,
  `// 由 scripts/generateRpcClient.ts 生成，勿手改。
// 重新生成：node scripts/generateRpcClient.ts
import type { RpcMethod } from './RpcMethods.ts';

/**
 * 方法入参映射（窄化自 RPC_PARAM_SCHEMAS + 服务端 handler 消费点）。
 * 空对象 schema 的方法参数为 \`Record<string, never>\`（调用处传 \`{}\`）；
 * 收紧域方法给出**真实字段形状**——前端传错字段名/类型时 tsc 直接红。
 */
export interface RpcParamsOf {
${lines.join('\n')}
}

/** 按 RpcMethod 全集校验映射完整性（漏方法 = keyof 不到，tsc 红）。 */
export type RpcParamsByMethod = { readonly [M in RpcMethod]: RpcParamsOf[M] };
`,
  'utf8',
);

process.stdout.write(`RpcParamsOf: ${String(methods.length)} 方法入参映射 → packages/contracts/src/RpcParamsOf.ts\n`);

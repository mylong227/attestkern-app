#!/usr/bin/env node
/**
 * 生成按方法类型化的 RPC 调用面（`RpcParamsOf.ts`）。
 *
 * 数据来源 = 生成脚本里的同一张 OVERRIDES 表（服务端 handler 消费点）+ 字面量推断；
 * 协作 scoped 方法直接读取生成后的 `RPC_PARAM_SCHEMAS`（与服务端校验/协议契约同源）：
 * schema 有字段的 → 真实形状（required → 必填）；无入参方法 → `Record<string, never>`
 * （调用处传 `{}`）。生成物由 `tests/contractsParity.test.ts` 与 tsc 共同把关：
 * 漏方法 = keyof 缺失即红。
 *
 * 枚举字段**只引用类型名**（`ModelAdapterId` / `ReasoningEffort` / …）：值表与派生类型都在
 * contracts `ConfigEnums.ts` 声明一次，生成物不再展开十个字面量联合。
 *
 * 用法：`node scripts/GenerateRpcClient.ts`（写盘）或加 `--check` 只校验不写盘（`npm run contracts:check`）。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_ENUMS } from '../packages/contracts/src/ConfigEnums.ts';
import { RPC } from '../packages/contracts/src/RpcMethods.ts';
import { DEPENDENCY_POLICY_VALUES, FINDING_RESOLUTION_VALUES } from '../packages/contracts/src/Vocabulary.ts';
import { CollaborationRpcMethods } from '../packages/contracts/src/collaboration/CollaborationRpcMethods.ts';
import { RPC_PARAM_SCHEMAS } from '../packages/contracts/src/RpcParams.ts';
import type { RpcMethod } from '../packages/contracts/src/RpcMethods.ts';
import type { RpcParamField } from '../packages/contracts/src/RpcParams.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'packages', 'contracts', 'src', 'RpcParamsOf.ts');

/** 字段 schema（与 `FieldOverride` 同形；生成期只读）。 */
interface FieldShape {
  readonly type: string;
  readonly required?: boolean;
  readonly enum?: readonly (string | number | boolean)[];
  readonly enumConst?: string;
  readonly enumType?: string;
  readonly enumModule?: string;
  readonly items?: { readonly type: string; readonly format?: string };
  readonly nullable?: boolean;
  readonly format?: string;
}

/** 从生成脚本文本中抠出 OVERRIDES 对象字面量并求值（同一次单源，不做第二份手写）。 */
function loadOverrides(): Record<string, Record<string, unknown>> {
  const src = readFileSync(join(ROOT, 'scripts', 'GenerateRpcParams.ts'), 'utf8');
  const start = src.indexOf('const OVERRIDES');
  const objStart = src.indexOf('{', start);
  const entryEnd = src.indexOf('\n};', objStart);
  if (entryEnd < 0) throw new Error('找不到 OVERRIDES 结束位置');
  const body = src.slice(objStart, entryEnd) + '\n}';
  // OVERRIDES 字面量里用到 generateRpcParams 的字段构造助手（clearable / clearableEnum /
  // clearableSection / vocabularyEnum）与 RPC 方法名表，以及 `vocabularyEnum` 实参里引用的
  // 词表值（如 `DEPENDENCY_POLICY_VALUES`）——求值时注入等价实现与同一份值表，
  // 方法名直接引用 contracts 的 `RPC`（不做第二份字面量）。
  const fn = new Function(
    'RPC', 'id', 'idOrEmpty', 'text', 'bool', 'number', 'strings', 'clearable', 'clearableEnum', 'clearableSection',
    'vocabularyEnum', 'DEPENDENCY_POLICY_VALUES', 'FINDING_RESOLUTION_VALUES',
    `return (${body});`,
  );
  return fn(
    RPC,
    (r = true) => ({ type: 'string', format: 'id', required: r }),
    (r = true) => ({ type: 'string', format: 'id-or-empty', required: r }),
    (r = true) => ({ type: 'string', required: r }),
    (r = true) => ({ type: 'boolean', required: r }),
    (r = true) => ({ type: 'number', required: r }),
    (r = true) => ({ type: 'array', required: r, items: { type: 'string', required: r } }),
    (field: Record<string, unknown>) => ({ ...field, required: false, nullable: true }),
    (key: keyof typeof CONFIG_ENUMS) => {
      const entry = CONFIG_ENUMS[key];
      return {
        type: 'string',
        required: false,
        nullable: true,
        enum: entry.values,
        enumConst: entry.constName,
        enumType: entry.typeName,
        enumModule: 'ConfigEnums.ts',
      };
    },
    () => ({ type: 'object', required: false, nullable: true }),
    (values: readonly string[], constName: string, typeName: string, required = true) => ({
      type: 'string',
      required,
      enum: values,
      enumConst: constName,
      enumType: typeName,
      enumModule: 'Vocabulary.ts',
    }),
    DEPENDENCY_POLICY_VALUES,
    FINDING_RESOLUTION_VALUES,
  ) as Record<string, Record<string, unknown>>;
}

/** 生成物需要 import 的枚举类型名（按 contracts 模块分组，只收集实际用到的）。 */
const usedEnumTypes = new Map<string, Set<string>>();
/** 登记一个枚举类型的引用（生成物据模块名分组 import）。 */
function useEnumType(module: string, name: string): void {
  const bucket = usedEnumTypes.get(module) ?? new Set<string>();
  bucket.add(name);
  usedEnumTypes.set(module, bucket);
}

/** 单个字段的 TS 类型表达式。 */
function typeOf(field: Pick<FieldShape, 'enum' | 'enumType' | 'enumModule' | 'type' | 'items' | 'format'>): string {
  if (field.enumType !== undefined) {
    useEnumType(field.enumModule ?? 'ConfigEnums.ts', field.enumType);
    return field.enumType;
  }
  if (field.enum !== undefined) {
    return field.enum.map((value) => (typeof value === 'string' ? `'${value}'` : String(value))).join(' | ');
  }
  if (field.type === 'array') {
    // 数组元素是对象时（delivery.plan 的 tasks / question.respond 的 answers 等）用
    // unknown[]；其余数组按 string[]。
    return field.items?.type === 'object' ? 'unknown[]' : 'string[]';
  }
  if (field.type === 'object') return 'Record<string, unknown>';
  if (field.format === 'id') return 'string';
  return field.type;
}

/** 把 OVERRIDES 字段表渲染成 TS 类型行。 */
function renderMethod(method: string, fields: Record<string, unknown>): string {
  const keys = Object.keys(fields);
  if (keys.length === 0) return `  '${method}': Record<string, never>;`;
  const rows = keys.map((name) => {
    const field = fields[name] as FieldShape;
    const optional = field.required === true ? '' : '?';
    // nullable：null 是「显式清除该键」的合法值（config.update），调用方必须能表达。
    const ts = typeOf(field) + (field.nullable === true ? ' | null' : '');
    return `    ${name}${optional}: ${ts};`;
  });
  return `  '${method}': {\n${rows.join('\n')}\n  };`;
}

const overrides = loadOverrides();

// 全量方法清单（从 RpcMethods.ts 读取，避免再起 coreModules 进程）。
// 该文件里方法名出现两次（`RPC_METHODS` 清单与 `RPC` 嵌套表），去重后顺序即清单顺序。
const methodsSrc = readFileSync(join(ROOT, 'packages', 'contracts', 'src', 'RpcMethods.ts'), 'utf8');
const methods = [
  ...new Set([...methodsSrc.matchAll(/'([a-z]+\.[a-zA-Z.]+)',/gu)].map((match) => match[1]!)),
];

/** Scoped collaboration parameters are generated from their own published schema, not a second field list. */
function renderSchemaMethod(method: string): string {
  const fields = RPC_PARAM_SCHEMAS[method as RpcMethod];
  if (fields === undefined) throw new Error(`Missing generated schema for ${method}`);
  const rows = Object.entries(fields).map(([name, field]: readonly [string, RpcParamField]) =>
    `    ${name}${field.required === true ? '' : '?'}: ${typeOf(field)}${field.nullable === true ? ' | null' : ''};`);
  return `  '${method}': {\n${rows.join('\n')}\n  };`;
}

const scopedMethods = new Set(CollaborationRpcMethods.all().map((definition) => definition.method));
const lines = methods.map((method) => scopedMethods.has(method)
  ? renderSchemaMethod(method)
  : renderMethod(method, (overrides[method] ?? {}) as Record<string, unknown>));

const output = `// 由 scripts/GenerateRpcClient.ts 生成，勿手改。
// 重新生成：node scripts/GenerateRpcClient.ts
${[...usedEnumTypes.entries()]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([module, names]) => `import type { ${[...names].sort().join(', ')} } from './${module}';\n`)
  .join('')}
/**
 * 方法入参映射（窄化自 RPC_PARAM_SCHEMAS + 服务端 handler 消费点）。
 * 空对象 schema 的方法参数为 \`Record<string, never>\`（调用处传 \`{}\`）；
 * 收紧域方法给出**真实字段形状**——前端传错字段名/类型时 tsc 直接红。
 * 枚举字段引用 contracts（\`ConfigEnums\` / \`Vocabulary\`）的派生类型，值表不在本文件展开。
 */
export interface RpcParamsOf {
${lines.join('\n')}
}
`;

const summary = `RpcParamsOf: ${String(methods.length)} 方法入参映射 / ${String(
  [...usedEnumTypes.values()].reduce((sum, names) => sum + names.size, 0),
)} 个枚举类型引用 → packages/contracts/src/RpcParamsOf.ts`;

if (process.argv.includes('--check')) {
  const existing = readFileSync(OUT, 'utf8').replaceAll('\r\n', '\n');
  if (existing !== output.replaceAll('\r\n', '\n')) {
    process.stderr.write(`${summary}\n生成物漂移：请运行 npm run contracts:generate 并提交 packages/contracts/src/RpcParamsOf.ts\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`contracts:check OK —— ${summary}\n`);
  }
} else {
  writeFileSync(OUT, output, 'utf8');
  process.stdout.write(`${summary}\n`);
}

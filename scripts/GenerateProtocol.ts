#!/usr/bin/env node
/**
 * 生成完整协议文档 / 结果类型 / 兼容性快照。
 * 真源：packages/contracts/src/protocol/ProtocolCatalog.ts（入参复用既有生成表）。
 * 用法：node scripts/GenerateProtocol.ts [--check]
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildProtocolDocument } from '../packages/contracts/src/protocol/ProtocolCatalog.ts';
import { diffProtocol } from '../packages/contracts/src/protocol/ProtocolValidator.ts';
import type { JsonSchema, ProtocolDocument } from '../packages/contracts/src/protocol/ProtocolTypes.ts';

const ROOT = join(import.meta.dirname, '..');
const OUT_DIR = join(ROOT, 'packages', 'contracts', 'src', 'protocol');
const SNAPSHOT = join(OUT_DIR, 'compatibility.snapshot.json');
const check = process.argv.includes('--check');
const doc = buildProtocolDocument();
const changed: string[] = [];
function emit(path: string, content: string): void {
  if (check) {
    if (!existsSync(path) || readFileSync(path, 'utf8').replaceAll('\r\n', '\n') !== content.replaceAll('\r\n', '\n')) {
      changed.push(path.slice(ROOT.length + 1).replaceAll('\\', '/'));
    }
  } else {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content, 'utf8');
  }
}

/** 从 JSON Schema 生成可读的 TS 结构。宽松结果生成 Record<string, JsonValue>。 */
function render(schema: JsonSchema, indent = '  ', root: JsonSchema = schema): string {
  if (schema === true) return 'JsonValue';
  if (schema === false) return 'never';
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum !== undefined) return schema.enum.map((item) => JSON.stringify(item)).join(' | ') || 'never';
  if (schema.$ref !== undefined) {
    let target: unknown = root;
    for (const part of schema.$ref.slice(2).split('/')) {
      target = (target as Record<string, unknown>)[part];
    }
    return render(target as JsonSchema, indent, root);
  }
  if (schema === undefined || (typeof schema === 'object' && Object.keys(schema).length === 0)) return 'JsonValue';
  if (schema.anyOf !== undefined) return schema.anyOf.map((part) => render(part, indent, root)).join(' | ');
  if (schema.oneOf !== undefined) return schema.oneOf.map((part) => render(part, indent, root)).join(' | ');
  if (schema.allOf !== undefined) return schema.allOf.map((part) => `(${render(part, indent, root)})`).join(' & ');
  const type = schema.type;
  let result: string;
  if (Array.isArray(type)) {
    result = type.map((part) => render({ ...schema, type: part }, indent, root)).join(' | ');
  } else if (type === 'string') {
    result = 'string';
  } else if (type === 'number' || type === 'integer') {
    result = 'number';
  } else if (type === 'boolean') {
    result = 'boolean';
  } else if (type === 'null') {
    result = 'null';
  } else if (type === 'array') {
    result = `(${render(schema.items ?? {}, indent, root)})[]`;
  } else if (type === 'object' && schema.properties === undefined) {
    result = 'Readonly<Record<string, JsonValue>>';
  } else if (type === 'object' || schema.properties !== undefined) {
    const properties = schema.properties ?? {};
    const required = new Set(schema.required ?? []);
    if (Object.keys(properties).length === 0) {
      result = schema.additionalProperties === false ? 'Record<string, never>' : 'Readonly<Record<string, JsonValue>>';
    } else {
      const next = `${indent}  `;
      const rows = Object.entries(properties).map(([name, property]) =>
        `${next}${JSON.stringify(name)}${required.has(name) ? '' : '?'}: ${render(property, next, root)};`,
      );
      result = `{\n${rows.join('\n')}\n${indent}}`;
    }
  } else {
    result = 'JsonValue';
  }
  if (schema.nullable === true && !result.includes('null')) result += ' | null';
  return result;
}

const lines = [
  '// 由 scripts/GenerateProtocol.ts 根据 protocol/rpc.schema.json 生成，勿手改。',
  "import type { JsonValue } from './JsonValue.ts';",
  '',
  'export interface RpcResultsOf {',
];
for (const [name, contract] of Object.entries(doc.methods)) {
  lines.push(`  ${JSON.stringify(name)}: ${render(contract.result)};`);
}
lines.push('}', '');
emit(join(OUT_DIR, 'rpc.schema.json'), `${JSON.stringify(doc, null, 2)}\n`);
emit(join(OUT_DIR, 'RpcResultsOf.ts'), lines.join('\n'));
const previous = existsSync(SNAPSHOT)
  ? JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as ProtocolDocument
  : undefined;
if (previous !== undefined && previous.compatibility.major === doc.compatibility.major) {
  const breaking = diffProtocol(previous, doc);
  const nonAdditive = breaking.filter((entry) => !entry.endsWith('新增方法'));
  if (nonAdditive.length > 0 && !process.argv.includes('--allow-breaking')) {
    process.stderr.write(`协议破坏性变更（${String(nonAdditive.length)}）：\n${nonAdditive.join('\n')}\n`);
    process.exitCode = 1;
  }
}
emit(SNAPSHOT, `${JSON.stringify(doc, null, 2)}\n`);
if (check) {
  if (changed.length > 0) {
    process.stderr.write(`协议生成物漂移：\n${changed.join('\n')}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`protocol:check OK — ${String(Object.keys(doc.methods).length)} 方法，入参/结果/错误/通知齐备\n`);
  }
} else if (process.exitCode !== 1) {
  process.stdout.write(`protocol: ${String(Object.keys(doc.methods).length)} 方法 → ${OUT_DIR.slice(ROOT.length + 1)}\n`);
}

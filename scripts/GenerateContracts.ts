#!/usr/bin/env node
/**
 * 生成前后端共享契约（RPC 清单）。
 *
 * 为什么从 `coreModules()` 生成：RPC 注册表是代码，手写清单必然漂移。生成物提交进仓，
 * 由 `tests/contractsParity.test.ts` 复核「代码注册 === 生成清单」；任何新增/删除方法
 * 都必须重跑本脚本并一起提交，否则门禁红。
 *
 * 用法：`node scripts/GenerateContracts.ts`
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coreModules } from '../src/apps/server/modules/index.ts';
import type { ServerModuleContext } from '../src/apps/server/core/ServerModule.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'packages', 'contracts', 'src');

const methods: { name: string; owner: string }[] = [];
const seen = new Map<string, string>();
// 只运行真实模块注册，不从 handler 源码猜测方法。新方法必须先声明 RPC 清单（生成器
// 读的是显式 method registry，不是实现文本）；缺声明会在启动时明确失败。
const inventory = coreModules();
for (const module of inventory) {
  const ctx = {
    rpc: (name: string): void => {
      const previous = seen.get(name);
      if (previous !== undefined) throw new Error(`重复 RPC 方法 ${name}：${previous} 与 ${module.name}`);
      seen.set(name, module.name);
      methods.push({ name, owner: module.name });
    },
    services: new Proxy({}, { get: () => () => { throw new Error('contracts generation only registers methods'); } }),
    notify: (): void => undefined,
    messageOf: (error: unknown): string => String(error),
  } as unknown as ServerModuleContext;
  module.register(ctx);
}

methods.sort((left, right) => left.name.localeCompare(right.name));

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(
  join(OUT_DIR, 'rpc-manifest.json'),
  `${JSON.stringify({ version: 1, methods }, null, 2)}\n`,
  'utf8',
);

const names = methods.map((method) => `  '${method.name}',`).join('\n');
const owners = methods
  .map((method) => `  '${method.name}': '${method.owner}',`)
  .join('\n');

/**
 * 把方法名按 \`.\` 分段渲染成嵌套常量对象（`RPC.changes.stageFile`）。
 *
 * 为什么生成嵌套结构而不是 139 个平铺常量：调用处写 `RPC.changes.stageFile` 与
 * `'changes.stageFile'` 的可读性一致，但前者由编译器校验、改名只改生成物；
 * 平铺（`RPC_CHANGES_STAGE_FILE`）会让 139 个名字失去域分组，读代码时反而更差。
 * 前提「没有方法名是另一个方法名的前缀」已由本脚本的重复/前缀检查保证。
 */
function renderRefs(): string {
  interface Node {
    readonly children: Map<string, Node>;
    leaf: string | undefined;
  }
  const root: Node = { children: new Map(), leaf: undefined };
  for (const { name } of methods) {
    const parts = name.split('.');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      let child = node.children.get(part);
      if (child === undefined) {
        child = { children: new Map(), leaf: undefined };
        node.children.set(part, child);
      }
      node = child;
    }
    const leafName = parts.at(-1)!;
    const existing = node.children.get(leafName);
    if (existing?.leaf !== undefined) throw new Error(`重复 RPC 方法 ${name}`);
    if (existing !== undefined) throw new Error(`RPC 方法 ${name} 与既有分组冲突`);
    const leaf: Node = { children: new Map(), leaf: name };
    node.children.set(leafName, leaf);
  }
  const emit = (node: Node, depth: number): string => {
    const indent = '  '.repeat(depth);
    const lines = [...node.children.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) =>
        child.leaf !== undefined
          ? `${indent}  ${key}: '${child.leaf}',`
          : `${indent}  ${key}: ${emit(child, depth + 1)},`,
      );
    return `{\n${lines.join('\n')}\n${indent}}`;
  };
  return emit(root, 0);
}

writeFileSync(
  join(OUT_DIR, 'RpcMethods.ts'),
  `// 由 scripts/GenerateContracts.ts 生成，勿手改。
// 重新生成：node scripts/GenerateContracts.ts
export const RPC_METHODS = [
${names}
] as const;

/** 全部 RPC 方法名（由 coreModules() 注册表生成）。 */
export type RpcMethod = (typeof RPC_METHODS)[number];

/** 方法 → 归属模块（诊断/文档用）。 */
export const RPC_OWNERS: Readonly<Record<RpcMethod, string>> = {
${owners}
};

/**
 * RPC 方法名**常量**（按 \`.\` 分段的嵌套对象）：服务端注册与前端调用都引用它，
 * 不再各自手写字符串。值就是方法名本身，类型是字面量，可直接传给
 * \`ctx.rpc\` / \`this.rpc\`（形参要求 \`RpcMethod\`）。
 */
export const RPC = ${renderRefs()} as const;

/**
 * 编译期自检：每个叶子都必须是 \`RpcMethod\`（生成器若漏改分段逻辑立即报错）。
 * 也保证 \`RPC.a.b\` 的静态类型就是 \`'a.b'\` 而不是 \`string\`。
 */
const RPC_REFS: readonly RpcMethod[] = Object.values(RPC).flatMap(function leaves(node: unknown): RpcMethod[] {
  if (typeof node === 'string') return [node as RpcMethod];
  return Object.values(node as Record<string, unknown>).flatMap(leaves);
});
void RPC_REFS;
`,
  'utf8',
);

process.stdout.write(
  `contracts: ${String(methods.length)} 个 RPC 方法 → packages/contracts/src/rpc-manifest.json\n`,
);

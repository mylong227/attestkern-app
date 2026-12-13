#!/usr/bin/env node
/**
 * 生成前后端共享契约（RPC 清单）。
 *
 * 为什么从 `coreModules()` 生成：RPC 注册表是代码，手写清单必然漂移。生成物提交进仓，
 * 由 `tests/contractsParity.test.ts` 复核「代码注册 === 生成清单」；任何新增/删除方法
 * 都必须重跑本脚本并一起提交，否则门禁红。
 *
 * 用法：`node scripts/generateContracts.ts`
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coreModules } from '../src/apps/server/modules/index.ts';
import type { ServerModuleContext } from '../src/apps/server/core/serverModule.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'packages', 'contracts', 'src');

const methods: { name: string; owner: string }[] = [];
const seen = new Map<string, string>();
for (const module of coreModules()) {
  const ctx = {
    rpc: (name: string): void => {
      const previous = seen.get(name);
      if (previous !== undefined) {
        throw new Error(`重复 RPC 方法 ${name}：${previous} 与 ${module.name}`);
      }
      seen.set(name, module.name);
      methods.push({ name, owner: module.name });
    },
    services: { options: { registry: {} } },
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
writeFileSync(
  join(OUT_DIR, 'rpc-methods.ts'),
  `// 由 scripts/generateContracts.ts 生成，勿手改。
// 重新生成：node scripts/generateContracts.ts
export const RPC_METHODS = [
${names}
] as const;

/** 全部 RPC 方法名（由 coreModules() 注册表生成）。 */
export type RpcMethod = (typeof RPC_METHODS)[number];

/** 方法 → 归属模块（诊断/文档用）。 */
export const RPC_OWNERS: Readonly<Record<RpcMethod, string>> = {
${owners}
};
`,
  'utf8',
);

process.stdout.write(
  `contracts: ${String(methods.length)} 个 RPC 方法 → packages/contracts/src/rpc-manifest.json\n`,
);
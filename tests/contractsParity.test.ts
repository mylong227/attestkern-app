/**
 * 契约生成物与代码注册表的一致性门禁。
 *
 * `packages/contracts/src/rpc-manifest.json` / `RpcMethods.ts` 由
 * `scripts/generateContracts.ts` 从 `coreModules()` 生成。本判据保证：
 *  ① 生成物与代码注册**逐方法**一致（新增/删除/改名必须重跑脚本并一起提交）；
 *  ② Web 端 `RpcMethod` 联合能覆盖全部 139 个方法（前端类型不会少方法）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { coreModules } from '../src/apps/server/modules/index.ts';
import type { ServerModuleContext } from '../src/apps/server/core/serverModule.ts';
import { RPC_METHODS, RPC_OWNERS } from '@attestkern/app-contracts/RpcMethods';
import { RPC_PARAM_SCHEMAS, validateRpcParams } from '@attestkern/app-contracts';

/** 与生成脚本相同的桩：只收集 rpc 注册名。 */
function registered(): { name: string; owner: string }[] {
  const out: { name: string; owner: string }[] = [];
  const seen = new Map<string, string>();
  for (const module of coreModules()) {
    const ctx = {
      rpc: (name: string): void => {
        const previous = seen.get(name);
        assert.equal(previous, undefined, `重复 RPC 方法 ${name}：${String(previous)} 与 ${module.name}`);
        seen.set(name, module.name);
        out.push({ name, owner: module.name });
      },
      services: { options: { registry: {} } },
      notify: (): void => undefined,
      messageOf: (error: unknown): string => String(error),
    } as unknown as ServerModuleContext;
    module.register(ctx);
  }
  return out.sort((left, right) => left.name.localeCompare(right.name));
}

test('契约清单与 coreModules 注册逐方法一致', () => {
  const actual = registered();
  const manifest = JSON.parse(
    readFileSync(join(process.cwd(), 'packages', 'contracts', 'src', 'rpc-manifest.json'), 'utf8'),
  ) as { methods: { name: string; owner: string }[] };
  assert.deepEqual(manifest.methods, actual, '契约清单漂移：重跑 node scripts/generateContracts.ts');
  assert.deepEqual([...RPC_METHODS], actual.map((row) => row.name), 'RpcMethods.ts 漂移');
  for (const row of actual) {
    assert.equal(RPC_OWNERS[row.name as keyof typeof RPC_OWNERS], row.owner);
  }
  assert.equal(actual.length, 139, 'RPC 方法总数变化必须走有意识的契约变更');
});

test('139 个方法都有参数 schema 条目，且边界校验按声明类型拒绝', () => {
  for (const method of RPC_METHODS) {
    assert.ok(RPC_PARAM_SCHEMAS[method] !== undefined, `缺少参数 schema：${method}`);
  }
  assert.equal(validateRpcParams('sessions.list', { includeArchived: true }), null);
  assert.deepEqual(validateRpcParams('sessions.list', ['array']), {
    path: 'params',
    message: '必须是对象',
  });
  assert.deepEqual(validateRpcParams('context.compact', { threadId: 'thread-1', confirm: 'yes' }), {
    path: 'params.confirm',
    message: '必须是 boolean',
  });
  assert.deepEqual(validateRpcParams('delivery.create', { goal: 'x', checks: [] }), {
    path: 'params.requestId',
    message: '必填字段缺失',
  });
  assert.deepEqual(
    validateRpcParams('delivery.resolveFinding', {
      repo: 'repo',
      id: 'order',
      taskId: 'task',
      findingId: 'finding',
      resolution: 'unknown',
      reason: 'why',
    }),
    {
      path: 'params.resolution',
      message: '必须是枚举值之一：dismissed, accepted',
    },
  );
  assert.deepEqual(validateRpcParams('sessions.reorder', { ids: [1] }), {
    path: 'params.ids[0]',
    message: '必须是 string',
  });
});

/**
 * 空schema 白名单（2026-12-14 收口）：这些方法经服务端 handler 核实**确实无入参**
 *（读列表/状态类），空 schema 是显式登记；白名单之外的方法必须在 OVERRIDES 或
 * 客户端字面量里声明字段——新增方法忘声明 schema 时本判据红。
 */
const NO_INPUT_METHODS: ReadonlySet<string> = new Set([
  'agents.list', 'approval.pending', 'approval.tiers', 'automations.list',
  'changes.comments.list', 'config.get', 'context.handoff.clear', 'daemon.status',
  'governance.history', 'graph.list', 'kernel.health', 'memory.facts', 'memory.list',
  'model.adapters', 'model.catalog', 'model.pricing', 'plugins.list', 'plugins.reload',
  'profile.active', 'profile.list', 'question.pending', 'quota.get', 'rpc.list',
  'skills.list', 'usage.stats', 'vault.list', 'workspace.list',
]);

test('空 schema 只允许白名单内的无入参方法（新方法必须声明字段或登记白名单）', () => {
  const emptySchemas = RPC_METHODS.filter(
    (method) => Object.keys(RPC_PARAM_SCHEMAS[method] ?? {}).length === 0,
  );
  const undeclared = emptySchemas.filter((method) => !NO_INPUT_METHODS.has(method));
  assert.deepEqual(
    undeclared,
    [],
    `这些方法没有参数 schema 也不在无入参白名单：${undeclared.join(', ')}`,
  );
  // 服务端消费点收紧抽查：此前 37 个空 schema 里的写方法现在必须有字段。
  assert.ok(Object.keys(RPC_PARAM_SCHEMAS['automations.create'] ?? {}).length >= 3, 'automations.create 必须声明字段');
  assert.ok(Object.keys(RPC_PARAM_SCHEMAS['audit.query'] ?? {}).length >= 5, 'audit.query 必须声明字段');
  assert.ok(Object.keys(RPC_PARAM_SCHEMAS['trace.read'] ?? {}).length >= 2, 'trace.read 必须声明字段');
  assert.ok(Object.keys(RPC_PARAM_SCHEMAS['config.update'] ?? {}).length >= 10, 'config.update 必须声明字段');
});

test('delivery.create 嵌套结构收紧：checks 数组元素与 budget 对象按声明校验', () => {
  // checks 元素必须是对象（此前只声明数组，非法嵌套可穿透边界）
  assert.deepEqual(
    validateRpcParams('delivery.create', { requestId: 'r', goal: 'g', checks: ['not-an-object'] }),
    { path: 'params.checks[0]', message: '必须是 object' },
  );
});

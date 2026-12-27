/**
 * 契约生成物与代码注册表的一致性门禁。
 *
 * `packages/contracts/src/rpc-manifest.json` / `RpcMethods.ts` 由
 * `scripts/generateContracts.ts` 从 `coreModules()` 生成。本判据保证：
 *  ① 生成物与代码注册**逐方法**一致（新增/删除/改名必须重跑脚本并一起提交）；
 *  ② Web 端 `RpcMethod` 联合能覆盖全部 181 个方法（前端类型不会少方法）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { coreModules } from '../src/apps/server/modules/index.ts';
import type { ServerModuleContext } from '../src/apps/server/core/ServerModule.ts';
import { RPC_METHODS, RPC_OWNERS } from '@attestkern/app-contracts/RpcMethods';
import { CONFIG_ENUMS, RPC_PARAM_SCHEMAS, validateRpcParams } from '@attestkern/app-contracts';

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
  assert.equal(actual.length, 181, 'RPC 方法总数变化必须走有意识的契约变更');
});

test('181 个方法都有参数 schema 条目，且边界校验按声明类型拒绝', () => {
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

test('可选工作区参数：changes.list / doctor.report / model.probe 缺省时按 handler 语义放行', () => {
  // 缺省路径 = 列整仓（changes.list 传 path 反而是单文件 patch）；缺省根/厂商由服务端取当前值。
  assert.equal(validateRpcParams('changes.list', {}), null);
  assert.equal(validateRpcParams('changes.list', undefined), null);
  assert.equal(validateRpcParams('doctor.report', {}), null);
  assert.equal(validateRpcParams('model.probe', {}), null);
  // 出现时仍按声明类型严格校验。
  assert.deepEqual(validateRpcParams('changes.list', { path: 123 }), {
    path: 'params.path',
    message: '必须是 string',
  });
  assert.deepEqual(validateRpcParams('doctor.report', { workspaceRoot: 123 }), {
    path: 'params.workspaceRoot',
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

/**
 * config.update 真实补丁回归（2026-12-15 CR P0）。
 *
 * 此前整表按 `{ type: 'object' }` 声明，把 maxSteps / baseUrl / approval 等**标量键**
 * 全部误判为对象 ⇒ AppServer 边界以 -32602 拒绝设置页的任何保存（模型/预算/语言全挂）。
 * 本判据用**前端真实会发的补丁**逐个过 `validateRpcParams`：
 *  - 正向：标量类型、枚举、null 清除、对象段都放行；
 *  - 负向：错误枚举/类型仍然拦住（校验没有退化成「一律放行」）。
 */
test('config.update 接受前端真实补丁（标量/枚举/null 清除/对象段），且错误值仍被拒', () => {
  const accepted: readonly Record<string, unknown>[] = [
    // SettingsModel.saveField 的 number 分支
    { maxSteps: 50 },
    { maxSteps: null },
    { costBudgetUsd: 5 },
    { costBudgetSoftRatio: 0.5 },
    { modelCircuitBreakerThreshold: 3 },
    { modelCircuitBreakerOpenMs: 60000 },
    // switch 分支
    { modelCircuitBreaker: true },
    { longTermMemoryEncryption: true },
    { autoApprove: true, approval: 'auto' },
    // 文本/清除分支
    { baseUrl: 'https://api.example.com' },
    { baseUrl: null },
    { storageDir: 'D:/data' },
    { apiKey: 'sk-test' },
    { model: 'gpt-4o' },
    { reasoning: 'high' },
    // 枚举（内核 ENUM_VALUES）
    { modelAdapter: 'gemini' },
    { storageAdapter: 'sqlite' },
    { sandbox: 'windows-native' },
    { escalation: 'ask' },
    { elevatedSandbox: 'restricted' },
    { costBudgetOnExceed: 'fail' },
    { locale: 'en' },
    { chatMode: 'steer' },
    // 对象段（SECTION_REPLACE_KEYS）与特殊动作
    { permission: { rules: [] } },
    { retrievalContext: { enabled: true } },
    { skills: null },
    { setProviderKey: { vendor: 'openai', key: 'sk-1' } },
    { setProviderKey: { vendor: 'openai', key: '' } },
    { enableProvider: 'openai', model: 'gpt-4o' },
    { providerKeys: { openai: 'sk' } },
  ];
  for (const patch of accepted) {
    assert.equal(
      validateRpcParams('config.update', patch),
      null,
      `真实的 config.update 补丁被误判：${JSON.stringify(patch)}`,
    );
  }
  // 负向：枚举外/类型不符仍然拦住（不因 nullable 放宽而失去约束）
  assert.notEqual(validateRpcParams('config.update', { costBudgetOnExceed: 'explode' }), null);
  assert.notEqual(validateRpcParams('config.update', { reasoning: 'ultra' }), null);
  assert.notEqual(validateRpcParams('config.update', { maxSteps: 'many' }), null);
  assert.notEqual(validateRpcParams('config.update', { approval: 'sometimes' }), null);
  // null 不是「万能放行」：非 nullable 字段（delivery.create.goal）收到 null 仍拒绝
  assert.notEqual(validateRpcParams('delivery.create', { requestId: 'r', goal: null, checks: [] }), null);
});

/**
 * 内核枚举镜像一致性（2026-12-15）：contracts `ConfigEnums` 的值表必须与
 * `@attestkern/kernel` 的 `configFieldSpecs.ENUM_VALUES` 逐项相同，且 RPC schema 与
 * 枚举派生类型**引用同一份值表**（不是各自抄一遍）。
 *
 * 为什么不在 contracts 里直接 import 内核值：contracts 只依赖自身（架构门禁）。镜像靠本
 * 判据钉住——内核新增一个枚举值而应用侧没跟，这里红。
 *
 * 实现说明：内核 `exports` 未开放 `configFieldSpecs` 子路径，故按**文件路径**加载 dist 产物
 * （`@vite-ignore` 绕过打包期解析）。加载失败必须显式失败，不允许静默跳过。
 */
test('config.update 枚举镜像与内核 ENUM_VALUES 一致（值表单源）', async () => {
  const specUrl = pathToFileURL(
    resolve('node_modules', '@attestkern', 'kernel', 'dist', 'kernel', 'config', 'configFieldSpecs.js'),
  ).href;
  const spec = (await import(/* @vite-ignore */ specUrl)) as {
    ENUM_VALUES: Record<string, readonly string[]>;
  };
  assert.ok(spec.ENUM_VALUES !== undefined, '未能加载内核 ENUM_VALUES：镜像判据必须能对照，不允许静默跳过');
  // alpha.66 起 costBudgetOnExceed 移入 costBudgetSlice 独占校验，枚举值改读 slice schema。
  const costBudgetSpecUrl = pathToFileURL(
    resolve('node_modules', '@attestkern', 'kernel', 'dist', 'kernel', 'config', 'slices', 'costBudgetSlice.js'),
  ).href;
  const costBudgetSlice = (await import(/* @vite-ignore */ costBudgetSpecUrl)) as {
    costBudgetOnExceedSchema: { readonly options: readonly string[] };
  };
  const kernelEnums: Readonly<Record<string, readonly string[] | undefined>> = {
    ...spec.ENUM_VALUES,
    costBudgetOnExceed: costBudgetSlice.costBudgetOnExceedSchema.options,
  };
  for (const [key, entry] of Object.entries(CONFIG_ENUMS)) {
    const kernelValues = kernelEnums[key];
    assert.ok(kernelValues !== undefined, `内核 ENUM_VALUES / slice schema 未登记枚举键 ${key}`);
    // ① contracts 值表 == 内核 ENUM_VALUES
    assert.deepEqual(
      [...entry.values].sort(),
      [...kernelValues].sort(),
      `ConfigEnums.${key} 的值表与内核 ENUM_VALUES 漂移`,
    );
    // ② RPC schema 引用同一份值表（生成物里是常量引用，值相等即证明未另抄）
    const field = RPC_PARAM_SCHEMAS['config.update']?.[key];
    assert.ok(field?.enum !== undefined, `config.update.${key} 必须声明枚举`);
    assert.deepEqual([...field.enum], [...entry.values], `config.update.${key} 未引用 ConfigEnums 值表`);
    // ③ 派生类型与值表同名登记（生成物 import 的是 entry.typeName）
    assert.equal(
      typeof entry.typeName,
      'string',
      `ConfigEnums.${key} 必须登记派生类型名（RpcParamsOf 引用它而不是展开字面量）`,
    );
  }
});

test('config.update 枚举在 RpcParamsOf 中按类型引用（不再展开字面量联合）', () => {
  const source = readFileSync(join('packages', 'contracts', 'src', 'RpcParamsOf.ts'), 'utf8');
  const block = source.slice(source.indexOf("'config.update': {"), source.indexOf("'context.compact': {"));
  for (const [key, entry] of Object.entries(CONFIG_ENUMS)) {
    assert.match(
      block,
      new RegExp(`\\b${key}\\?: ${entry.typeName} \\| null;`, 'u'),
      `RpcParamsOf.config.update.${key} 必须引用 ${entry.typeName} 而不是展开字面量`,
    );
  }
});


test('context.usage 无会话首回合：省略或空串 threadId 放行，非空仍按稳定 id 严格校验', () => {
  // 新会话第一回合进行中，客户端还拿不到 threadId；服务端 usageThreadId('') 回落到在跑会话。
  assert.equal(validateRpcParams('context.usage', {}), null);
  assert.equal(validateRpcParams('context.usage', { threadId: '' }), null);
  assert.equal(validateRpcParams('context.usage', { threadId: 'thread-1' }), null);
  assert.deepEqual(validateRpcParams('context.usage', { threadId: '../bad' }), {
    path: 'params.threadId',
    message: '必须是稳定 id',
  });
  assert.deepEqual(validateRpcParams('context.usage', { threadId: 123 }), {
    path: 'params.threadId',
    message: '必须是 string',
  });
});

test('RpcParamsOf 生成物与生成器一致（漂移直接红，--check 不写盘）', () => {
  const before = readFileSync(join(process.cwd(), 'packages', 'contracts', 'src', 'RpcParamsOf.ts'), 'utf8');
  const stdout = execFileSync(process.execPath, [join('scripts', 'GenerateRpcClient.ts'), '--check'], {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.match(stdout, /contracts:check OK/u);
  assert.equal(readFileSync(join(process.cwd(), 'packages', 'contracts', 'src', 'RpcParamsOf.ts'), 'utf8'), before);
});

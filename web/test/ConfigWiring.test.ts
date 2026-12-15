// F5 配置 UI 收敛：设置模型（SettingsModel）↔ config.get / config.update 接线契约。
//
// 2026-10-17 迁移说明：本文件原先把 `SettingsTab` 组件渲染成 vnode 再模拟 onChange。
// 设置面板重构成模态后，读写逻辑搬进了 `models/SettingsModel.ts`（零 React），
// 于是这条判据**改为直接测模型**——比原先更强，因为：
//   · 原先只能测"渲染出来的第 0 个 select 是适配器"这种**位置耦合**的断言，
//     重排字段就会假红；现在按语义断言"保存哪个键、刷不刷厂商目录"。
//   · 原先那条 `runtime.get(0) === cfg()`（断言"重拉结果落回组件 state"）现在由
//     `model.getSnapshot().cfg` 直接回答——不再是"某个 hook 槽位的值"。
// 判据条目保持四条：① 适配器落盘 + 重拉 + 刷目录 ② 审批落盘 + 重拉 + 不刷目录
// ③ 模型名与 base-url 落盘（含 trim 与"留空＝清除覆盖"）④ 保存失败只提示、不重拉。
//
// 直跑 web/dist（web:build 编译后），node --test web/test/*.test.mjs。

import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import type { Config } from '../src/types/Models.ts';

const { SettingsModel, SETTINGS_FIELDS, fieldId } = await import('../src/ui/models/SettingsModel.ts');

/** 让排队的 promise 全部落地（含 await 链上的多跳）。 */
async function flush() {
  for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** 造一份"服务端配置"桩 + 记录调用。 */
function makeDeps(overrides = {}) {
  const calls = {
    updates: [] as Record<string, unknown>[],
    saved: [] as Record<string, unknown>[],
    getConfig: 0,
    catalog: 0,
    toasts: [] as { m: string; k: 'ok' | 'err' }[],
    applyProfile: [] as string[],
  };
  let cfg: Config = {
    model: 'gpt-4o',
    modelAdapter: 'openai',
    approval: 'rules',
    sandbox: 'policy',
    escalation: 'deny',
    autoApprove: false,
    workspace: '/workspace',
    baseUrl: 'https://old.test/v1',
    // 结构化段初始值（alpha.19 上下文三段）：验证"提交完整段"不会丢掉段内其它键。
    retrievalContext: { mode: 'off', maxSnippets: 8 },
    contextPolicy: { degradeLadder: { shapersAggressive: false }, cacheGuard: { hitRateFloor: 0.5 } },
    toolCache: { enabled: false },
    capflow: { mode: 'off' },
  };
  const deps = {
    async getConfig() {
      calls.getConfig += 1;
      return cfg;
    },
    async updateConfig(patch: Record<string, unknown>) {
      calls.updates.push(patch);
      // 模拟服务端落盘：把补丁并进 cfg，这样"重拉回填"拿到的是新值而不是旧值。
      cfg = { ...cfg, ...patch };
      return { ok: true };
    },
    async listProfiles() {
      return [{ id: 'p1', name: '默认' }];
    },
    async getActiveProfile() {
      return { plugins: ['demo'] };
    },
    async applyProfile(id: string) {
      calls.applyProfile.push(id);
      return { ok: true };
    },
    refreshModelCatalog: () => {
      calls.catalog += 1;
    },
    onConfigSaved: (patch: Record<string, unknown>) => {
      calls.saved.push(patch);
    },
    toast: (m: string, k: 'ok' | 'err') => calls.toasts.push({ m, k }),
    ...overrides,
  };
  const model = new SettingsModel(deps);
  return { model, calls, deps };
}

/** 按 key 取字段定义（测试里不写死下标；结构化段取第一行）。 */
function field(key: string) {
  const f = SETTINGS_FIELDS.find((x) => x.key === key);
  assert.ok(f !== undefined, `SETTINGS_FIELDS 必须声明字段 ${key}`);
  return f;
}

/** 按字段 id（段名.路径）取字段定义（结构化段多行时用它，避免取错行）。 */
function fieldAt(id: string) {
  const f = SETTINGS_FIELDS.find((x) => fieldId(x) === id);
  assert.ok(f !== undefined, `SETTINGS_FIELDS 必须声明字段 ${id}`);
  return f;
}

test('① 适配器改动：落盘后重拉配置并刷新厂商目录', async () => {
  const { model, calls } = makeDeps();
  await model.load();
  assert.strictEqual(model.valueOf('modelAdapter'), 'openai', '首拉必须回填当前值');

  await model.saveField(field('modelAdapter'), 'anthropic');
  await flush();
  assert.deepEqual(calls.updates, [{ modelAdapter: 'anthropic' }], '适配器改动必须走 config.update');
  assert.strictEqual(calls.getConfig, 2, '首拉 1 次 + 保存后重拉 1 次');
  assert.strictEqual(calls.catalog, 1, '命中 modelAdapter 必须刷新厂商目录（模型下拉即时同步）');
  assert.strictEqual(model.valueOf('modelAdapter'), 'anthropic', '重拉结果必须落回快照');
  assert.strictEqual(
    model.getSnapshot().savedField,
    'modelAdapter',
    '保存成功后必须记下字段 id，供行级「已保存」徽标使用',
  );
  model.dispose();
});

test('② 审批模式改动：落盘并重拉，但不刷厂商目录', async () => {
  const { model, calls } = makeDeps();
  await model.load();
  await model.saveField(field('approval'), 'ask');
  await flush();
  assert.deepEqual(calls.updates, [{ approval: 'ask' }]);
  assert.deepEqual(
    calls.saved,
    [{ approval: 'ask' }],
    '审批档位落盘后必须回写壳层（权限 chip 与设置页共用一份配置，不回写就是「切了不生效」）',
  );
  assert.strictEqual(calls.getConfig, 2, '任何改动都要重拉配置');
  assert.strictEqual(calls.catalog, 0, '与模型无关的改动不该刷厂商目录');
  model.dispose();
});

test('③ 模型名与自定义 base-url 落盘：trim + 留空即清除覆盖', async () => {
  const { model, calls } = makeDeps();
  await model.load();

  await model.saveField(field('model'), '  gpt-4o-mini  ');
  await flush();
  await model.saveField(field('baseUrl'), ' https://example.test/v1 ');
  await flush();
  assert.deepEqual(calls.updates, [
    { model: 'gpt-4o-mini' },
    { baseUrl: 'https://example.test/v1' },
  ]);
  assert.strictEqual(calls.getConfig, 3, '首拉 1 次 + 两次保存各一次');
  assert.strictEqual(calls.catalog, 1, '只有模型名改动需要刷厂商目录');

  // base-url 留空必须是**显式清除**（null），不是 no-op（undefined）也不是空串。
  await model.saveField(field('baseUrl'), '   ');
  await flush();
  assert.deepEqual(calls.updates[2], { baseUrl: null }, '留空＝清除覆盖，服务端约定 null');
  model.dispose();
});

test('④ 保存失败：只提示错误，不重拉配置（避免假刷新）', async () => {
  const { model, calls, deps } = makeDeps();
  await model.load();
  deps.updateConfig = async () => {
    throw new Error('config.update 拒绝');
  };

  await model.saveField(field('modelAdapter'), 'mock');
  await flush();
  assert.deepEqual(calls.toasts, [{ m: '保存失败：config.update 拒绝', k: 'err' }]);
  assert.deepEqual(calls.saved, [], '保存失败不得回写壳层（否则 chip 会显示一个并未生效的档位）');
  assert.strictEqual(calls.getConfig, 1, '保存失败不得重拉配置（否则表单会被回填成旧值）');
  assert.strictEqual(calls.catalog, 0);
  assert.ok(model.getSnapshot().error !== '', '失败文案必须进快照（模态顶部要显示）');
  model.dispose();
});

test('⑤ 自动审批开关：同时切换审批档位（不再只是运行态摆设）', async () => {
  const { model, calls } = makeDeps();
  await model.load();
  // 初始 approval=rules，开关应为关。
  assert.strictEqual(model.boolOf('autoApprove'), false, '档位非 auto 时开关为关');
  await model.saveField(field('autoApprove'), true);
  await flush();
  assert.deepEqual(calls.updates, [{ autoApprove: true, approval: 'auto' }]);
  assert.strictEqual(model.boolOf('autoApprove'), true, '档位 auto 时开关为开');
  await model.saveField(field('autoApprove'), false);
  await flush();
  assert.deepEqual(
    calls.updates[1],
    { autoApprove: false, approval: 'rules' },
    '关掉开关必须落到一个真实生效的审批档位（rules），否则 approval=auto 时等于没关',
  );
  model.dispose();
});

test('⑥ 配置集应用：走 profile.apply 并刷新生效插件回显', async () => {
  const { model, calls } = makeDeps();
  await model.load();
  assert.strictEqual(model.getSnapshot().activePlugins, 'demo');
  await model.applyProfile('p1');
  await flush();
  assert.deepEqual(calls.applyProfile, ['p1']);
  assert.strictEqual(model.getSnapshot().profiles.length, 1);
  model.dispose();
});

test('⑦ 「已保存」提示会自动消隐（dispose 后不再有挂起定时器）', async () => {
  // 只 fake setTimeout：flush() 用的是 setImmediate，仍需真实执行。
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    const { model } = makeDeps();
    await model.load();
    let notified = 0;
    const unsub = model.subscribe(() => {
      notified += 1;
    });
    await model.saveField(field('approval'), 'auto');
    await flush();
    assert.strictEqual(model.getSnapshot().savedHint, '已保存', '保存成功后闪现提示');
    model.dispose();
    notified = 0;
    await vi.advanceTimersByTimeAsync(2000);
    assert.strictEqual(notified, 0, 'dispose 之后不该再有通知（订阅已清、迟到定时器也不得回写）');
    unsub();
  } finally {
    vi.useRealTimers();
  }
});

test('⑧ 首次装载失败：原因进快照（表单全空时必须可见），重拉成功后清掉', async () => {
  const failDeps = makeDeps({
    async getConfig() {
      throw new Error('未知配置项 providerKeysDpapi');
    },
  });
  await failDeps.model.load();
  await flush();
  assert.match(
    failDeps.model.getSnapshot().loadError,
    /读取配置失败：未知配置项 providerKeysDpapi/,
    '首次装载失败必须留下可读原因，不能只显示空表单',
  );
  failDeps.model.dispose();

  const okDeps = makeDeps();
  await okDeps.model.load();
  await flush();
  assert.strictEqual(okDeps.model.getSnapshot().loadError, '', '成功装载后必须清掉错误');
  assert.strictEqual(okDeps.model.valueOf('model'), 'gpt-4o', '成功装载后表单必须回填');
  okDeps.model.dispose();
});

// ---- 设置页内核能力补全（2026-11-14，docs/design/settings-completion §4）----

test('⑨ number 字段：合法值翻译成数字落盘，留空发 null 显式清除覆盖', async () => {
  const { model, calls } = makeDeps();
  await model.load();
  await model.saveField(field('costBudgetUsd'), ' 5 ');
  await flush();
  await model.saveField(field('maxSteps'), '');
  await flush();
  assert.deepEqual(calls.updates, [{ costBudgetUsd: 5 }, { maxSteps: null }]);
  model.dispose();
});

test('⑩ number 字段越界/非法：不发请求，只提示错误', async () => {
  const { model, calls } = makeDeps();
  await model.load();
  await model.saveField(field('costBudgetSoftRatio'), '1.5');
  await flush();
  await model.saveField(field('modelCircuitBreakerThreshold'), 'abc');
  await flush();
  assert.deepEqual(calls.updates, [], '非法输入不得触达 config.update');
  assert.strictEqual(calls.toasts.length, 2);
  assert.strictEqual(calls.toasts[0].k, 'err');
  assert.ok(calls.toasts[0].m.includes('0 < r ≤ 1'), '软阈值提示带范围说明');
  model.dispose();
});

test('⑪ 新开关与新下拉：switch 布尔落盘、select 原样落盘', async () => {
  const { model, calls } = makeDeps();
  await model.load();
  await model.saveField(field('modelCircuitBreaker'), true);
  await flush();
  await model.saveField(field('storageAdapter'), 'sqlite');
  await flush();
  await model.saveField(field('reasoning'), 'xhigh');
  await flush();
  assert.deepEqual(calls.updates, [
    { modelCircuitBreaker: true },
    { storageAdapter: 'sqlite' },
    { reasoning: 'xhigh' },
  ]);
  // reasoning 属于模型行为键：改动应刷新厂商目录（CATALOG_KEYS 语义之外也要一致？不——
  // reasoning 不在 CATALOG_KEYS，目录只跟 model/modelAdapter 走）。
  assert.strictEqual(calls.catalog, 0);
  model.dispose();
});
test('⑫ text 字段 clearWhenEmpty：storageDir/keyFile 留空发 null（review P1-1）', async () => {
  const { model, calls } = makeDeps();
  await model.load();
  await model.saveField(field('storageDir'), '   ');
  await flush();
  await model.saveField(field('longTermMemoryKeyFile'), '');
  await flush();
  assert.deepEqual(calls.updates, [{ storageDir: null }, { longTermMemoryKeyFile: null }], '空串不得原样落盘——内核消费侧不回落空串');
  model.dispose();
});

// ---- 上下文与检索三段（alpha.19，2026-11-15）----
// 三段是结构化对象：UI 每行只编辑一个叶，但**提交必须是完整段**——服务端按段替换，
// 只发叶会把段内其它键抹掉（这正是本节判据要钉死的语义）。

test('⑬ 结构化段·下拉：回填段内叶值，提交完整段（保留其它键）', async () => {
  const { model, calls } = makeDeps();
  await model.load();
  assert.strictEqual(model.valueOf(fieldAt('retrievalContext.mode')), 'off', '段内叶值必须回填');
  await model.saveField(fieldAt('retrievalContext.mode'), 'bm25');
  await flush();
  assert.deepEqual(calls.updates, [{ retrievalContext: { mode: 'bm25', maxSnippets: 8 } }]);
  assert.strictEqual(
    model.valueOf(fieldAt('retrievalContext.mode')),
    'bm25',
    '重拉后按路径回填新值',
  );
  model.dispose();
});

test('⑭ 结构化段·数字：合法值合并落盘；留空删叶键；删空整段发 null', async () => {
  const { model, calls } = makeDeps();
  await model.load();
  await model.saveField(fieldAt('retrievalContext.maxSnippets'), ' 12 ');
  await flush();
  await model.saveField(fieldAt('retrievalContext.maxSnippets'), '');
  await flush();
  assert.deepEqual(calls.updates, [
    { retrievalContext: { mode: 'off', maxSnippets: 12 } },
    { retrievalContext: { mode: 'off' } },
  ]);

  // 段里只剩被清空的这一项 ⇒ 整段发 null（不留 `cacheGuard: {}` 这类空壳）。
  const { model: onlyCache, calls: cacheCalls } = makeDeps({
    async getConfig() {
      return { contextPolicy: { cacheGuard: { hitRateFloor: 0.5 } } };
    },
  });
  await onlyCache.load();
  await onlyCache.saveField(fieldAt('contextPolicy.cacheGuard.hitRateFloor'), '');
  await flush();
  assert.deepEqual(cacheCalls.updates, [{ contextPolicy: null }]);
  onlyCache.dispose();
  model.dispose();
});

test('⑮ 结构化段·开关：布尔合并进完整段，不影响段内其它键', async () => {
  const { model, calls } = makeDeps();
  await model.load();
  await model.saveField(fieldAt('contextPolicy.degradeLadder.compactionForce'), true);
  await flush();
  assert.deepEqual(calls.updates, [
    {
      contextPolicy: {
        degradeLadder: { shapersAggressive: false, compactionForce: true },
        cacheGuard: { hitRateFloor: 0.5 },
      },
    },
  ]);
  assert.strictEqual(model.boolOf(fieldAt('contextPolicy.degradeLadder.compactionForce')), true);
  model.dispose();
});

test('⑰ 缓存与防火墙：嵌套开关/下拉/路径合并进完整段（alpha.21）', async () => {
  const { model, calls } = makeDeps();
  await model.load();
  await model.saveField(fieldAt('toolCache.enabled'), true);
  await flush();
  await model.saveField(fieldAt('capflow.mode'), 'shadow');
  await flush();
  await model.saveField(fieldAt('capflow.policyPath'), 'C:/policies/capflow.json');
  await flush();
  assert.deepEqual(calls.updates, [
    { toolCache: { enabled: true } },
    { capflow: { mode: 'shadow' } },
    { capflow: { mode: 'shadow', policyPath: 'C:/policies/capflow.json' } },
  ]);
  assert.strictEqual(model.boolOf(fieldAt('toolCache.enabled')), true);
  assert.strictEqual(model.valueOf(fieldAt('capflow.mode')), 'shadow');
  model.dispose();
});

test('⑯ 结构化段·数字越界：不发请求，提示带范围', async () => {
  const { model, calls } = makeDeps();
  await model.load();
  await model.saveField(fieldAt('contextPolicy.cacheGuard.hitRateFloor'), '1.5');
  await flush();
  await model.saveField(fieldAt('retrievalContext.maxSnippets'), '0');
  await flush();
  assert.deepEqual(calls.updates, [], '越界值不得触达 config.update');
  assert.strictEqual(calls.toasts.length, 2);
  assert.ok(calls.toasts[0].m.includes('0 < r ≤ 1'), '命中率下限提示带范围');
  model.dispose();
});

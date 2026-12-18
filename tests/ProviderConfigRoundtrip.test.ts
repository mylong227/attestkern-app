// 模板化接入配置的真实往返判据（2026-12「标准模板 + 配置实例」重设计）。
//
// 为什么必须真往返：配置实例借住内核已有的 `providerPresets` / `providerKeys` 两段，
// 中间要过 `config.update` 特殊动作 → mergeConfigs 数组替换 → 用户级落盘 → config.get
// 打码 → projectConfigs 投影五层。任何一层断了，UI 都会出现「保存成功但列表没有」
// 或「删除成功但重启复活」，只测服务层 add/remove 抓不到。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ServerConfigStore } from '../src/apps/server/services/ServerConfigStore.ts';
import {
  ProviderConfigService,
  projectConfigs,
  PROVIDER_CONFIG_TEMPLATE_IDS,
} from '../src/apps/server/services/ProviderConfigService.ts';

/** 造一个隔离的 store（临时家目录 + 预写空配置的临时工作区）。 */
function storeOf(): { store: ServerConfigStore; file: string; home: string } {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-provider-config-'));
  const work = join(home, 'work');
  mkdirSync(work);
  writeFileSync(join(work, 'attestkern.json'), '{}', 'utf8');
  const store = new ServerConfigStore({
    displayConfig: { workspace: work },
    autoApprove: false,
    probeProvider: async () => undefined,
    onChanged: () => undefined,
    userHomedir: home,
  });
  return { store, file: join(home, '.attestkern', 'attestkern.json'), home };
}

/** 一段落盘的用户级配置。 */
const savedOf = (file: string): Record<string, unknown> =>
  JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;

/**
 * 落盘的 presets 段。内核 `ConfigFileCodec` 把 providerPresets / providerKeys 归到
 * `model` 段下，故文件面是 `model.providerPresets`，而 `config.get` 面是扁平的。
 */
const modelGroupOf = (file: Record<string, unknown>): Record<string, unknown> =>
  (file['model'] ?? {}) as Record<string, unknown>;

/** 落盘 presets 段。 */
const presetsOf = (file: Record<string, unknown>): Record<string, unknown>[] =>
  (modelGroupOf(file)['providerPresets'] ?? []) as Record<string, unknown>[];

test('模板目录固定四类，顺序稳定（UI 选项卡按此顺序渲染）', () => {
  assert.deepEqual(PROVIDER_CONFIG_TEMPLATE_IDS, [
    'openai-compatible',
    'anthropic',
    'local',
    'custom',
  ]);
  const templates = new ProviderConfigService().templates();
  assert.strictEqual(templates.length, 4);
  assert.strictEqual(templates[0]?.adapter, 'openai');
  assert.strictEqual(templates[1]?.adapter, 'anthropic');
  assert.strictEqual(templates[2]?.needsKey, false);
});

test('添加配置：内核校验通过 + 落用户级文件 + get 回传实例与打码 Key', async () => {
  const { store, file, home } = storeOf();
  try {
    await store.update({
      addProviderConfig: {
        id: 'pc-openai-compatible-1',
        label: '我的 DeepSeek',
        templateId: 'openai-compatible',
        adapter: 'openai',
        baseUrl: 'https://api.deepseek.com/v1',
        needsKey: true,
        key: 'sk-secret-for-test',
      },
    });
    const saved = savedOf(file);
    const preset = presetsOf(saved)[0];
    assert.ok(preset !== undefined, '实例必须落盘到 providerPresets');
    assert.strictEqual(preset['id'], 'pc-openai-compatible-1');
    assert.strictEqual(preset['label'], '我的 DeepSeek');
    assert.strictEqual(preset['notes'], 'attestkern-provider-config:openai-compatible');
    assert.ok(String(preset['defaultModel']).length > 0, '内核要求 defaultModel 非空');
    // 凭据由 UserLevelConfigStore.persistSecrets 单独落盘；Windows 上 DpapiConfig.seal
    // 会把它转成 providerKeysDpapi，故两种形态都算落盘成功。
    const group = modelGroupOf(saved);
    assert.ok(
      group['providerKeys'] !== undefined || group['providerKeysDpapi'] !== undefined,
      'Key 必须以明文或 DPAPI 封存形式落盘',
    );
    const live = store.get() as Record<string, unknown>;
    const livePresets = (live['providerPresets'] ?? []) as Record<string, unknown>[];
    assert.strictEqual(livePresets.length, 1, 'config.get 必须回传实例本体');
    const masked = (live['providerKeys'] ?? {}) as Record<string, string>;
    assert.ok(masked['pc-openai-compatible-1'] !== undefined, 'get 必须回传打码 Key');
    assert.ok(!masked['pc-openai-compatible-1']?.includes('sk-secret'), 'Key 原文不得回传 UI');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('删除配置：实例与凭据同时消失，落盘结果不会复活（数组整段替换）', async () => {
  const { store, file, home } = storeOf();
  try {
    await store.update({
      addProviderConfig: {
        id: 'pc-local-1',
        label: '',
        templateId: 'local',
        adapter: 'openai',
        baseUrl: 'http://localhost:11434/v1',
        needsKey: false,
      },
    });
    await store.update({ deleteProviderConfig: 'pc-local-1' });
    const saved = savedOf(file);
    assert.deepEqual(presetsOf(saved), [], '实例必须从落盘 presets 中消失');
    const group = modelGroupOf(saved);
    assert.deepEqual(group['providerKeys'] ?? {}, {}, '凭据必须一起删除');
    assert.deepEqual(group['providerKeysDpapi'] ?? {}, {}, 'DPAPI 封存的凭据也必须删除');
    const live = store.get() as Record<string, unknown>;
    assert.deepEqual(live['providerPresets'] ?? [], []);
    // 运行时视图也必须删干净：providerKeys 是普通对象，mergeConfigs 深合并会让已删 Key
    // 从旧 overrides 里复活（落盘文件被 persistSecrets 整段覆盖，但 get 面此前仍回传）。
    assert.deepEqual(live['providerKeys'] ?? {}, {}, 'config.get 不得回传已删实例凭据');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('删除带 Key 的实例：config.get 视图不得回传已删凭据（深合并复活回归）', async () => {
  const { store, home } = storeOf();
  try {
    await store.update({
      addProviderConfig: {
        id: 'pc-keyed-1',
        label: '带 Key 实例',
        templateId: 'openai-compatible',
        adapter: 'openai',
        baseUrl: 'https://keyed.example/v1',
        needsKey: true,
        key: 'sk-delete-me',
      },
    });
    assert.ok(
      Object.keys((store.get() as Record<string, unknown>)['providerKeys'] ?? {}).includes(
        'pc-keyed-1',
      ),
      '删除前应能看到该实例凭据',
    );
    await store.update({ deleteProviderConfig: 'pc-keyed-1' });
    const live = store.get() as Record<string, unknown>;
    assert.deepEqual(live['providerKeys'] ?? {}, {}, '已删实例凭据必须从 get 面消失');
    assert.deepEqual(live['providerPresets'] ?? [], [], '已删实例必须从 get 面消失');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('删除当前生效的带 Key 实例：顶层身份字段清干净，重启不复活', async () => {
  const { store, home } = storeOf();
  try {
    const id = 'pc-active-key';
    const endpoint = 'https://active.example/v1';
    await store.update({
      addProviderConfig: {
        id,
        label: '生效实例',
        templateId: 'openai-compatible',
        adapter: 'openai',
        baseUrl: endpoint,
        needsKey: true,
        key: 'sk-active-secret',
      },
    });
    await store.update({ enableProvider: id, model: 'm-active' });
    const before = store.fileConfig();
    assert.equal(before.apiKey, 'sk-active-secret', '启用后 Key 提升到顶层');
    assert.equal(before.baseUrl, endpoint, '启用后端点提升到顶层');
    assert.equal(before.modelAdapter, 'openai');
    assert.equal(before.model, 'm-active');
    assert.equal(store.modelDirty(), true, '启用生效实例应置模型身份脏');

    await store.update({ deleteProviderConfig: id });
    const cleared = store.fileConfig();
    assert.equal(cleared.apiKey, undefined, '已删实例 Key 不得留在顶层');
    assert.notEqual(cleared.baseUrl, endpoint, '已删实例端点不得留在顶层');
    assert.notEqual(cleared.model, 'm-active', '已删实例模型不得留在顶层');
    assert.deepEqual(cleared.providerKeys ?? {}, {}, '实例凭据段也要删干净');

    // 模拟重启：复用同一用户级家目录另起 store，确认幽灵配置不从落盘文件复活。
    const restarted = new ServerConfigStore({
      displayConfig: { workspace: store.workspace() },
      autoApprove: false,
      probeProvider: async () => undefined,
      onChanged: () => undefined,
      userHomedir: home,
    });
    const afterRestart = restarted.fileConfig();
    assert.equal(afterRestart.apiKey, undefined, '重启后已删 Key 不得复活');
    assert.notEqual(afterRestart.baseUrl, endpoint, '重启后已删端点不得复活');
    assert.notEqual(afterRestart.model, 'm-active', '重启后已删模型不得复活');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('删除当前生效的免 Key 实例：端点/适配器/模型一并清除', async () => {
  const { store, home } = storeOf();
  try {
    const id = 'pc-active-local';
    const endpoint = 'http://localhost:11434/v1';
    await store.update({
      addProviderConfig: {
        id,
        label: '本地实例',
        templateId: 'local',
        adapter: 'openai',
        baseUrl: endpoint,
        needsKey: false,
      },
    });
    await store.update({ enableProvider: id, model: 'local-model' });
    assert.equal(store.fileConfig().baseUrl, endpoint, '免 Key 实例也应能生效');

    await store.update({ deleteProviderConfig: id });
    const cleared = store.fileConfig();
    assert.notEqual(cleared.baseUrl, endpoint, '免 Key 实例的端点不得残留');
    assert.notEqual(cleared.model, 'local-model', '免 Key 实例的模型不得残留');
    assert.deepEqual(cleared.providerPresets ?? [], [], '实例本体也要删干净');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('删除非生效实例：不动当前生效配置的顶层字段', async () => {
  const { store, home } = storeOf();
  try {
    const active = 'pc-active-a';
    const other = 'pc-other-b';
    const activeUrl = 'https://a.example/v1';
    const otherUrl = 'https://b.example/v1';
    await store.update({
      addProviderConfig: {
        id: active,
        label: 'A',
        templateId: 'openai-compatible',
        adapter: 'openai',
        baseUrl: activeUrl,
        needsKey: true,
        key: 'sk-a',
      },
    });
    await store.update({ enableProvider: active, model: 'm-a' });
    await store.update({
      addProviderConfig: {
        id: other,
        label: 'B',
        templateId: 'openai-compatible',
        adapter: 'openai',
        baseUrl: otherUrl,
        needsKey: true,
        key: 'sk-b',
      },
    });
    await store.update({ deleteProviderConfig: other });

    const live = store.fileConfig();
    assert.equal(live.apiKey, 'sk-a', '删 B 不得清掉 A 的顶层 Key');
    assert.equal(live.baseUrl, activeUrl, '删 B 不得改掉 A 的端点');
    assert.equal(live.modelAdapter, 'openai');
    assert.equal(live.model, 'm-a', '删 B 不得改掉 A 的模型');
    const keys = live.providerKeys ?? {};
    assert.equal(keys[active], 'sk-a', 'A 的凭据必须保留');
    assert.equal(keys[other], undefined, 'B 的凭据必须删除');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('投影：只列带标记的实例，实测成功才有模型，未探测为 warn，失败为 err', () => {
  const file = {
    providerPresets: [
      {
        id: 'pc-a',
        label: 'A',
        adapter: 'openai',
        baseUrl: 'https://a.example/v1',
        defaultModel: 'auto',
        needsKey: true,
        models: [],
        reasoningEffort: [],
        notes: 'attestkern-provider-config:openai-compatible',
      },
      { id: 'builtin', label: '内建', adapter: 'openai', baseUrl: '', defaultModel: 'm', needsKey: false, models: [], reasoningEffort: [] },
    ],
    providerKeys: { 'pc-a': 'sk-a' },
  } as never;
  const rows = projectConfigs(
    file,
    { 'pc-a': 'sk-****' },
    { 'pc-a': { ok: true, models: ['m1', 'm2'] } },
    new ProviderConfigService(),
  );
  assert.strictEqual(rows.length, 1, '内建预设不得混进用户配置列表');
  assert.strictEqual(rows[0]?.templateId, 'openai-compatible');
  assert.strictEqual(rows[0]?.status, 'ok');
  assert.deepEqual(rows[0]?.models, ['m1', 'm2']);
  assert.strictEqual(rows[0]?.maskedKey, 'sk-****');

  const warn = projectConfigs(file, {}, {}, new ProviderConfigService());
  assert.strictEqual(warn[0]?.status, 'warn');
  assert.deepEqual(warn[0]?.models, []);
  const err = projectConfigs(
    file,
    {},
    { 'pc-a': { ok: false, models: [], error: 'timeout' } },
    new ProviderConfigService(),
  );
  assert.strictEqual(err[0]?.status, 'err');
});

test('新模板 id / 非法端点被 fail-closed 拒绝（不落盘）', async () => {
  const { store, file, home } = storeOf();
  try {
    await assert.rejects(
      store.update({
        addProviderConfig: {
          id: 'pc-bad-1',
          label: '坏配置',
          templateId: 'unknown-template',
          adapter: 'openai',
          baseUrl: 'https://example.com/v1',
          needsKey: true,
        },
      }),
      /未知接入模板/,
    );
    await assert.rejects(
      store.update({
        addProviderConfig: {
          id: 'pc-bad-2',
          label: '坏端点',
          templateId: 'local',
          adapter: 'openai',
          baseUrl: 'not-a-url',
          needsKey: false,
        },
      }),
      /端点必须是 http/,
    );
    // 两次写入都被 fail-closed 拒绝 ⇒ 用户级文件根本不该生成。
    assert.strictEqual(existsSync(file), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// 每模型推理档位判据（2026-12-18「统一 4 档」口径）：
//   用户拍板——任何模型一律 low/medium/high/xhigh（弱/中/强/极强）四档，
//   不按模型身份隐藏，不照搬厂商实测集合（deepseek 7 档 / openai 5 档）。
//   服务端所有解析入口（effortsFor / mapFor / mapForModels / downstreamVendorEfforts）
//   都必须返回同一份四档集合。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ModelEffortTable } from '../src/apps/server/services/ModelEffortTable.ts';
import { ModelCatalogService } from '../src/apps/server/services/ModelCatalogService.ts';

const FOUR = ['low', 'medium', 'high', 'xhigh'];
const SEVEN = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const FIVE = ['minimal', 'low', 'medium', 'high', 'xhigh'];

/** 全模型族清单（覆盖内建 8 厂商 + 模板实例 + 本地模型）。 */
const ALL_MODELS = [
  'deepseek-v4-flash',
  'deepseek-v4-pro',
  'deepseek-reasoner',
  'deepseek-chat',
  'o3',
  'o3-mini',
  'o4-mini-2025-04-16',
  'gpt-5.1',
  'gpt-4o-mini-2024-07-18',
  'chatgpt-4o-latest',
  'kimi-k3',
  'glm-4.5',
  'gemini-2.5-pro',
  'claude-sonnet-4',
  'qwen3-coder-plus',
  'qwen3:8b',
  'my-private-llm',
];

test('effortsFor：所有模型一律四档，厂商多档不照搬', () => {
  for (const model of ALL_MODELS) {
    assert.deepStrictEqual(
      ModelEffortTable.effortsFor('openai', model, FIVE),
      FOUR,
      `${model} 必须是统一四档`,
    );
  }
  // 跨厂商身份：挂到 pc-* 实例照样四档。
  assert.deepStrictEqual(ModelEffortTable.effortsFor('pc-openai-1', 'kimi-k3', []), FOUR);
  assert.deepStrictEqual(ModelEffortTable.effortsFor('deepseek', 'deepseek-v4-pro', SEVEN), FOUR);
});

test('effortsFor：大小写不敏感模型、空厂商档也一律四档', () => {
  assert.deepStrictEqual(ModelEffortTable.effortsFor('openai', 'GPT-5', FIVE), FOUR);
  assert.deepStrictEqual(ModelEffortTable.effortsFor('openai', 'O3-Mini', FIVE), FOUR);
  assert.deepStrictEqual(ModelEffortTable.effortsFor('ollama', 'qwen3:8b', []), FOUR);
  assert.deepStrictEqual(ModelEffortTable.effortsFor('pc-custom-1', 'my-private-llm', undefined), FOUR);
});

test('downstreamVendorEfforts：厂商原始多档/空档都收敛为四档（杜绝 fallback 缝漏出）', () => {
  assert.deepStrictEqual(ModelEffortTable.downstreamVendorEfforts(SEVEN), FOUR, 'deepseek 7 档 → 4 档');
  assert.deepStrictEqual(ModelEffortTable.downstreamVendorEfforts(FIVE), FOUR, 'openai 5 档 → 4 档');
  assert.deepStrictEqual(ModelEffortTable.downstreamVendorEfforts([]), FOUR, '空档也下发四档，不隐藏');
  assert.deepStrictEqual(ModelEffortTable.downstreamVendorEfforts(undefined), FOUR, '旧服务端同样兜底四档');
});

test('mapFor：每个模型都写四档（含未登记模型）', () => {
  const out = ModelEffortTable.mapFor('openai', [...ALL_MODELS, 'acme-1']);
  for (const model of [...ALL_MODELS, 'acme-1']) {
    assert.deepStrictEqual(out[model], FOUR, `${model} 必须在表里且为四档`);
  }
  assert.deepStrictEqual(ModelEffortTable.mapFor('openai', ['gpt-5'])['gpt-5'], FOUR);
});

test('mapForModels：模板化实例（pc-*）所有模型都写四档，不隐藏', () => {
  const out = ModelEffortTable.mapForModels(
    ALL_MODELS,
    'pc-openai-compatible-1',
    [], // 新实例预设的 reasoningEffort 为空
  );
  for (const model of ALL_MODELS) {
    assert.deepStrictEqual(out[model], FOUR, `${model} 必须可直接调节四档`);
  }
});

test('mapForModels：厂商档是 7 档/空/undefined 都不改变四档口径', () => {
  assert.deepStrictEqual(ModelEffortTable.mapForModels(['my-private-llm'], 'pc-custom-1', []), {
    'my-private-llm': FOUR,
  });
  assert.deepStrictEqual(ModelEffortTable.mapForModels(['my-private-llm'], 'deepseek', SEVEN), {
    'my-private-llm': FOUR,
  });
  assert.deepStrictEqual(ModelEffortTable.mapForModels(['my-private-llm'], 'legacy', undefined), {
    'my-private-llm': FOUR,
  });
});

test('catalog()：模板化新实例下发统一四档（不再出现 7 档，也不隐藏）', () => {
  const preset = {
    id: 'pc-openai-compatible-1',
    label: '我的 DeepSeek',
    adapter: 'openai',
    baseUrl: 'https://gateway.example/v1',
    defaultModel: 'deepseek-v4-flash',
    needsKey: true,
    models: [],
    reasoningEffort: [],
    notes: 'attestkern-provider-config:openai-compatible',
  };
  const service = new ModelCatalogService({
    fileConfig: () =>
      ({
        modelAdapter: 'openai',
        baseUrl: preset.baseUrl,
        model: 'deepseek-v4-flash',
        providerPresets: [preset],
        providerKeys: { [preset.id]: 'sk-test' },
      }) as never,
    adapterOverride: () => undefined,
  });
  const cat = service.catalog() as {
    active?: {
      id: string;
      models: string[];
      reasoningEffort?: string[];
      effortsByModel?: Record<string, string[]>;
    };
  };
  assert.strictEqual(cat.active?.id, preset.id);
  assert.deepStrictEqual(cat.active?.reasoningEffort, FOUR, '新实例下发四档，而非空的厂商档');
  assert.deepStrictEqual(
    cat.active?.effortsByModel?.['deepseek-v4-flash'],
    FOUR,
    '7 档厂商档不再漏到新实例——只有弱/中/强/极强四档',
  );
});

test('catalog()：active 下发 effortsByModel 覆盖当前值，且所有模型都四档', () => {
  const service = new ModelCatalogService({
    fileConfig: () =>
      ({
        modelAdapter: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'o3',
        providerKeys: { openai: 'sk-test' },
      }) as never,
    adapterOverride: () => undefined,
  });
  const cat = service.catalog() as {
    active?: { id: string; models: string[]; reasoningEffort?: string[]; effortsByModel?: Record<string, string[]> };
  };
  assert.ok(cat.active !== undefined);
  assert.strictEqual(cat.active.id, 'openai');
  assert.ok(cat.active.models.includes('o3'));
  assert.deepStrictEqual(cat.active.effortsByModel?.['o3'], FOUR);
  assert.deepStrictEqual(cat.active.reasoningEffort, FOUR, '下发厂商档已收敛为四档');
  assert.ok(cat.active.effortsByModel !== undefined);
  for (const value of Object.values(cat.active.effortsByModel)) {
    assert.deepStrictEqual(value, FOUR, '任何模型都不得超过四档，也不得隐藏');
  }
});

test('resolveOverride：模型身份未改时返回 undefined（保留启动装配的重试/熔断/预算装饰链）', () => {
  const service = new ModelCatalogService({
    fileConfig: () =>
      ({
        modelAdapter: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        providerKeys: { openai: 'sk-test' },
      }) as never,
    adapterOverride: () => undefined,
    modelDirty: () => false,
  });
  assert.equal(
    service.resolveOverride(),
    undefined,
    '未改模型身份却返回裸适配器，会让模型熔断/成本预算被静默绕过',
  );
});

test('resolveOverride：模型身份改过才返回裸适配器（UI 热切模型）', () => {
  const service = new ModelCatalogService({
    fileConfig: () =>
      ({
        modelAdapter: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        providerKeys: { openai: 'sk-test' },
      }) as never,
    adapterOverride: () => undefined,
    modelDirty: () => true,
  });
  const model = service.resolveOverride();
  assert.ok(model !== undefined, '改过模型身份必须能热切到新模型');
  assert.equal(model.name, 'gpt-4o-mini');
});

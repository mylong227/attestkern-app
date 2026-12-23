import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import { ModelCatalogService } from '../src/apps/server/services/ModelCatalogService.ts';
import { ModelEffortTable } from '../src/apps/server/services/ModelEffortTable.ts';
import type { ProviderPreset } from '../src/apps/server/services/ProviderPresets.ts';

const FOUR = ['low', 'medium', 'high', 'xhigh'] as const;
const prototypeNames = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'] as const;

afterEach(() => {
  vi.restoreAllMocks();
});

function catalogEffortsFor(model: string): {
  readonly models: string[];
  readonly wire: { readonly models: string[]; readonly effortsByModel: Record<string, readonly string[]> };
} {
  const preset = {
    id: 'custom-gateway', label: 'Custom gateway', adapter: 'openai',
    baseUrl: 'https://gateway.example/v1', defaultModel: 'normal-model',
    needsKey: true, models: [], reasoningEffort: [],
    notes: 'attestkern-provider-config:openai-compatible',
  };
  const service = new ModelCatalogService({
    fileConfig: () => ({
      modelAdapter: 'openai', baseUrl: preset.baseUrl, model,
      providerPresets: [preset], providerKeys: { 'custom-gateway': 'sk-test' },
    } as never),
    adapterOverride: () => undefined,
  });
  const catalog = service.catalog() as {
    active?: { models: string[]; effortsByModel: Record<string, readonly string[]> };
  };
  assert.ok(catalog.active, `catalog active for ${model}`);
  return {
    models: catalog.active.models,
    wire: JSON.parse(JSON.stringify({
      models: catalog.active.models,
      effortsByModel: catalog.active.effortsByModel,
    })) as { models: string[]; effortsByModel: Record<string, readonly string[]> },
  };
}

test('catalog emits own effort entries for every valid prototype-like model ID', () => {
  for (const model of prototypeNames) {
    const { models, wire } = catalogEffortsFor(model);
    assert.deepEqual(models, [model], `${model} remains in the model choices`);
    assert.deepEqual(wire.effortsByModel[model], FOUR, `${model} has four efforts after wire serialization`);
    assert.equal(Object.hasOwn(wire.effortsByModel, model), true, `${model} is an own JSON key`);
    assert.equal(Object.getPrototypeOf(wire.effortsByModel), Object.prototype);
  }
});

test('all models from a stubbed provider catalog receive own effort entries after wire serialization', async () => {
  const models = [...prototypeNames, 'normal-model'];
  const preset = {
    id: 'custom-gateway', label: 'Custom', adapter: 'openai',
    baseUrl: 'http://127.0.0.1:41737/v1', defaultModel: 'normal-model',
    needsKey: true, models: [], reasoningEffort: ['minimal', 'max'],
    notes: 'attestkern-provider-config:openai-compatible',
  } as ProviderPreset;
  const service = new ModelCatalogService({
    fileConfig: () => ({
      modelAdapter: 'openai', baseUrl: preset.baseUrl, model: '__proto__',
      providerPresets: [preset], providerKeys: { 'custom-gateway': 'sk-test' },
      ssrfPolicy: { metadataHosts: [], internalSuffixes: [], ipv4Blocks: [] },
    } as never),
    adapterOverride: () => undefined,
  });
  const calls: string[] = [];
  const fetchStub = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/models')) {
      return new Response(JSON.stringify({ data: models.map((id) => ({ id })) }), { status: 200 });
    }
    throw new Error(`unexpected mocked endpoint: ${url}`);
  });
  try {
    await service.cacheProbe(preset, 'placeholder-key');
    const catalog = service.catalog() as {
      active?: { models: string[]; effortsByModel: Record<string, readonly string[]>; reasoningEffort: readonly string[] };
      configs: Array<{ id: string; models: string[] }>;
    };
    assert.deepEqual(calls, ['http://127.0.0.1:41737/v1/models']);
    assert.deepEqual(catalog.configs[0]?.models, models);
    assert.ok(catalog.active);
    // active.models prepends the configured current model; the other ids retain probe order.
    assert.deepEqual(catalog.active.models, models);
    assert.deepEqual(catalog.active.reasoningEffort, FOUR);
    const expected = Object.fromEntries(models.map((model) => [model, FOUR]));
    assert.deepEqual(Object.entries(catalog.active.effortsByModel), Object.entries(expected));
    assert.equal(Object.hasOwn(catalog.active.effortsByModel, '__proto__'), true);
    assert.equal(Object.getPrototypeOf(catalog.active.effortsByModel), Object.prototype);
    assert.deepEqual(JSON.parse(JSON.stringify(catalog.active.effortsByModel)), expected);
  } finally {
    fetchStub.mockRestore();
  }
});

test('mapFor and mapForModels both define own entries even when model names shadow the prototype', () => {
  for (const model of prototypeNames) {
    for (const out of [
      ModelEffortTable.mapFor('openai', [model]),
      ModelEffortTable.mapForModels([model], 'pc-custom', ['max', 'minimal']),
    ]) {
      assert.equal(Object.hasOwn(out, model), true, `${model} must be stored as own data`);
      assert.deepEqual(Object.getOwnPropertyDescriptor(out, model)?.value, FOUR);
      assert.equal(Object.getOwnPropertyDescriptor(out, model)?.enumerable, true);
      assert.deepEqual(Object.entries(out), [[model, FOUR]]);
      assert.equal(Object.getPrototypeOf(out), Object.prototype);
      assert.deepEqual(JSON.parse(JSON.stringify(out)), { [model]: FOUR });
    }
  }
});

test('ordinary models, duplicate input names and shared four-effort contract stay unchanged', () => {
  const normal = ModelEffortTable.mapForModels(['gpt-5', 'deepseek-v4-pro', 'gpt-5'], 'openai', ['minimal', 'max']);
  assert.deepEqual(normal, {
    'gpt-5': FOUR, 'deepseek-v4-pro': FOUR,
  });
  assert.deepEqual(ModelEffortTable.mapFor('custom', ['gpt-5']), { 'gpt-5': FOUR });
  assert.deepEqual(ModelEffortTable.effortsFor('openai', 'toString', ['minimal', 'max']), FOUR);
});

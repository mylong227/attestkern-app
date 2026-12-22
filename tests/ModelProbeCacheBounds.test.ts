import assert from 'node:assert/strict';
import { test } from 'vitest';
import { RuntimeConfig } from '../src/apps/config/RuntimeConfig.ts';
import { ModelCatalogService } from '../src/apps/server/services/ModelCatalogService.ts';
import type { ProviderPreset } from '../src/apps/server/services/ProviderPresets.ts';

function serviceWith(presets: readonly ProviderPreset[]): ModelCatalogService {
  return new ModelCatalogService({
    fileConfig: () => ({
      modelAdapter: 'openai',
      baseUrl: presets[0]?.baseUrl ?? '',
      model: presets[0]?.defaultModel ?? '',
      providerKeys: {},
      providerPresets: presets,
    }),
    adapterOverride: () => undefined,
  });
}

function configuredPresets(count: number, prefix: string): ProviderPreset[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${String(i).padStart(3, '0')}`,
    label: `Probe ${i}`,
    adapter: 'openai',
    baseUrl: `https://unconfigured-${i}.invalid/v1`,
    defaultModel: `fallback-${i}`,
    needsKey: true,
    models: [`preset-fallback-${i}`],
    reasoningEffort: [],
    notes: 'attestkern-provider-config:openai-compatible',
  } as ProviderPreset));
}

type CatalogRows = {
  readonly configs: Array<{ readonly id: string; readonly status: string; readonly models: string[]; readonly maskedKey?: string }>;
};

test('cacheProbe keeps probe results within the configured bound and allows newer providers to cache', async () => {
  const max = RuntimeConfig.server.probeCacheMax;
  assert.ok(max > 0);
  const presets = configuredPresets(max + 5, 'probe-bounded');
  // No keys means probeProvider uses its non-network unconfigured path and returns ok:false.
  // Catalog projection distinguishes a cached failed probe (err) from an uncached row (warn).
  const catalogService = serviceWith(presets);
  for (const preset of presets) await catalogService.cacheProbe(preset, undefined);
  const result = catalogService.catalog() as CatalogRows;
  const statuses = result.configs.map((entry) => [entry.id, entry.status, entry.models, entry.maskedKey]);
  assert.equal(statuses.length, max + 5);
  assert.deepEqual(statuses.slice(0, 5), presets.slice(0, 5).map((preset) => [preset.id, 'warn', [], undefined]));
  assert.deepEqual(statuses.slice(5), presets.slice(5).map((preset) => [preset.id, 'err', [], undefined]));
  assert.equal((result.configs.find((entry) => entry.id === presets[0]!.id) as { maskedKey?: string }).maskedKey, undefined);
});

test('cacheProbe updates existing entries in place and evicts the oldest untouched provider beyond capacity', async () => {
  const max = RuntimeConfig.server.probeCacheMax;
  const presets = configuredPresets(max + 1, 'probe-order');
  const service = serviceWith(presets);
  const statuses = (): string[] => (service.catalog() as CatalogRows).configs.map((entry) => entry.status);
  for (const preset of presets.slice(0, max)) await service.cacheProbe(preset, undefined);
  assert.deepEqual(statuses(), [...Array<string>(max).fill('err'), 'warn']);
  // Re-probing an already cached provider must not grow the cache or change insertion order.
  await service.cacheProbe(presets[0]!, undefined);
  assert.deepEqual(statuses(), [...Array<string>(max).fill('err'), 'warn']);
  // Adding a new provider beyond capacity evicts only the oldest untouched one.
  await service.cacheProbe(presets[max]!, undefined);
  assert.deepEqual(statuses(), ['warn', ...Array<string>(max).fill('err')]);
});

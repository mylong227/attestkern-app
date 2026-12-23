import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import { ModelCatalogService } from '../src/apps/server/services/ModelCatalogService.ts';
import { ProviderProbe } from '../src/apps/server/services/ProviderProbe.ts';
import { SecretRedactor } from '../src/host/kernel/util.ts';
import {
  ProviderConfigService,
  projectConfigs,
} from '../src/apps/server/services/ProviderConfigService.ts';

const prototypeNames = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'] as const;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function presetOf(id: string) {
  return {
    id, label: `Provider ${id}`, adapter: 'openai', baseUrl: `https://${id.replace(/[^a-z]/gi, '')}.example/v1`,
    defaultModel: 'normal-model', needsKey: true, models: [], reasoningEffort: ['minimal', 'max'],
    notes: 'attestkern-provider-config:openai-compatible',
  };
}

function rawKeys(raw: Record<string, string>): Record<string, string> {
  return JSON.parse(JSON.stringify(raw)) as Record<string, string>;
}

test('provider templates and config patches recognize only own prototype-shadowing keys', () => {
  const service = new ProviderConfigService();
  assert.deepEqual(service.templates().map((item) => item.id),
    ['openai-compatible', 'anthropic', 'local', 'custom']);
  for (const id of [...prototypeNames, 'unknown-template']) {
    assert.equal(service.templateOf(id), undefined, `${id} is not a built-in template`);
  }
  assert.equal(service.templateOf('openai-compatible')?.needsKey, true);
  for (const id of ['__proto__', 'constructor', 'toString'] as const) {
    const added = service.add({ providerKeys: rawKeys({ 'normal-id': 'sk-retained' }) } as never, {
      id, label: '', templateId: 'openai-compatible', adapter: 'openai',
      baseUrl: ' https://gateway.example/v1 ', needsKey: true, key: `sk-added-${id}`,
    });
    assert.equal(Object.hasOwn(added.keys, id), true, `${id} credential must be an own key`);
    assert.equal(added.keys[id], `sk-added-${id}`);
    assert.equal(Object.hasOwn(added.keys, 'normal-id'), true);
    assert.equal(Object.getPrototypeOf(added.keys), Object.prototype);
    assert.equal(added.presets.at(-1)?.['id'], id);
    assert.equal(added.presets.at(-1)?.['baseUrl'], 'https://gateway.example/v1');
    assert.deepEqual(added.presets.at(-1)?.['reasoningEffort'], []);
    const removed = service.remove({ providerKeys: added.keys } as never, id);
    assert.deepEqual(Object.entries(removed.keys), [['normal-id', 'sk-retained']]);
    assert.equal(removed.presets.some((item) => item['id'] === id), false);
    assert.equal(removed.presets.some((item) => item['id'] === 'normal-id'), false);
  }
});

test('projectConfigs reads only own probe results and masked credential strings', () => {
  const file = {
    providerPresets: [
      { ...presetOf('constructor'), label: 'Ctor' },
      { ...presetOf('__proto__'), label: 'Proto' },
      { ...presetOf('toString'), label: 'String' },
      { ...presetOf('normal-id'), label: 'Normal' },
    ],
  } as never;
  const masked = rawKeys({ 'normal-id': 'sk-****mal' });
  const probes: Record<string, { ok: boolean; models: string[] }> = {};
  Object.defineProperty(masked, '__proto__', {
    value: 'sk-****oto', enumerable: true, writable: true, configurable: true,
  });
  probes['normal-id'] = { ok: true, models: ['m-normal'] };
  probes['constructor'] = { ok: true, models: ['m-ctor'] };
  Object.defineProperty(probes, '__proto__', {
    value: { ok: true, models: ['m-proto'] }, enumerable: true, writable: true, configurable: true,
  });
  const rows = projectConfigs(file, masked, probes, new ProviderConfigService());
  const byId = new Map(rows.map((row) => [row.id, row]));
  assert.equal(byId.get('constructor')?.status, 'ok');
  assert.deepEqual(byId.get('constructor')?.models, ['m-ctor']);
  assert.equal(Object.hasOwn(byId.get('constructor') ?? {}, 'maskedKey'), false);
  assert.equal(byId.get('__proto__')?.status, 'ok');
  assert.deepEqual(byId.get('__proto__')?.models, ['m-proto']);
  assert.equal(byId.get('__proto__')?.maskedKey, 'sk-****oto');
  assert.equal(byId.get('toString')?.status, 'warn');
  assert.deepEqual(byId.get('toString')?.models, []);
  assert.equal(byId.get('normal-id')?.status, 'ok');
  assert.equal(byId.get('normal-id')?.maskedKey, 'sk-****mal');
  const noInputs = projectConfigs(file, {}, {}, new ProviderConfigService());
  for (const row of noInputs) {
    assert.equal(row.status, 'warn');
    assert.deepEqual(row.models, []);
    assert.equal(Object.hasOwn(row, 'maskedKey'), false);
  }
});

test('catalog projects own masked credentials and own probe models for prototype provider IDs', async () => {
  for (const id of ['constructor', 'toString'] as const) {
    const presets = [presetOf(id) as never, presetOf('normal-id') as never];
    const raw = rawKeys({ [id]: `sk-own-${id}`, 'normal-id': 'sk-own-normal' });
    const catalogService = new ModelCatalogService({
      fileConfig: () => ({
        modelAdapter: 'openai', baseUrl: `https://${id}.example/v1`, model: 'normal-model',
        providerPresets: presets, providerKeys: raw,
        ssrfPolicy: { metadataHosts: [], internalSuffixes: [], ipv4Blocks: [] },
      }),
      adapterOverride: () => undefined,
    });
    const probeStub = vi.spyOn(ProviderProbe, 'probeProvider').mockImplementation(async (preset) => ({
      id: preset.id, label: preset.label, configured: true, ok: true,
      models: [`m-${preset.id}`], source: 'preset',
    }));
    const initial = catalogService.catalog() as { active?: { id: string } };
    assert.equal(initial.active?.id, id);
    await catalogService.probe({ provider: id });
    assert.equal(probeStub.mock.calls[0]?.[1], `sk-own-${id}`, `${id} credentials must reach the probe`);
    const result = catalogService.catalog() as {
      configs: Array<{ id: string; status: string; models: string[]; maskedKey?: string }>;
    };
    const row = result.configs.find((item) => item.id === id);
    assert.equal(row?.maskedKey, SecretRedactor.maskKey(`sk-own-${id}`));
    assert.equal(typeof row?.maskedKey, 'string');
    assert.equal(Object.hasOwn(row ?? {}, 'maskedKey'), true);
    assert.deepEqual(row?.models, [`m-${id}`]);
    assert.equal(row?.status, 'ok');
    assert.equal(Object.hasOwn(result.configs.find((item) => item.id === 'normal-id') ?? {}, 'maskedKey'), true);
    probeStub.mockRestore();
  }
  const preset = presetOf('constructor') as never;
  const cleanService = new ModelCatalogService({
    fileConfig: () => ({
      modelAdapter: 'openai', baseUrl: 'https://constructor.example/v1', model: 'normal-model',
      providerPresets: [preset], providerKeys: rawKeys({}),
      ssrfPolicy: { metadataHosts: [], internalSuffixes: [], ipv4Blocks: [] },
    }),
    adapterOverride: () => undefined,
  });
  const probeStub = vi.spyOn(ProviderProbe, 'probeProvider').mockImplementation(async (target) => ({
    id: target.id, label: target.label, configured: true, ok: true,
    models: ['m-honest'], source: 'preset',
  }));
  await cleanService.probe({ provider: 'constructor' });
  assert.equal(probeStub.mock.calls[0]?.[1], undefined, 'absent own key must not become a prototype function');
  const cleanRow = (cleanService.catalog() as { configs: Array<{ id: string; models: string[]; maskedKey?: unknown }> }).configs[0]!;
  assert.deepEqual(cleanRow.models, ['m-honest']);
  assert.equal(Object.hasOwn(cleanRow, 'maskedKey'), false);
});

test('resolveOverride uses own provider credentials only and does not accept inherited functions as keys', () => {
  vi.stubEnv('OPENAI_API_KEY', '');
  for (const id of ['__proto__', 'constructor', 'toString'] as const) {
    const preset = presetOf(id) as never;
    const baseUrl = (preset as unknown as { baseUrl: string }).baseUrl;
    const make = (providerKeys: Record<string, string>) => new ModelCatalogService({
      fileConfig: () => ({
        modelAdapter: 'openai', baseUrl, model: 'normal-model',
        providerPresets: [preset], providerKeys,
      }),
      adapterOverride: () => undefined,
    });
    assert.equal(make(rawKeys({})).resolveOverride(), undefined, `${id} has no own key`);
    const keys = rawKeys({ [id]: `sk-own-${id}` });
    assert.equal(Object.hasOwn(keys, id), true);
    assert.equal(keys[id], `sk-own-${id}`);
    const own = make(keys);
    // Exercise the resolved real adapter before the next fixture changes the ambient env value.
    const model = own.resolveOverride();
    assert.ok(model !== undefined, `${id} own key resolves an adapter`);
    assert.equal(typeof model.name, 'string');
    assert.ok(model.name.length > 0);
  }
  vi.stubEnv('OPENAI_API_KEY', 'sk-env-fallback');
  assert.ok(new ModelCatalogService({
    fileConfig: () => ({
      modelAdapter: 'openai', baseUrl: 'https://constructor.example/v1', model: 'normal-model',
      providerPresets: [presetOf('constructor') as never], providerKeys: rawKeys({}),
    }),
    adapterOverride: () => undefined,
  }).resolveOverride() !== undefined, 'environment fallback remains when the model has no own saved key');
});

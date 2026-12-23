import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import { PROVIDER_PROBE_SOURCE } from '@attestkern/app-contracts';
import { ProviderProbe } from '../src/apps/server/services/ProviderProbe.ts';
import type { ProviderPreset } from '../src/apps/server/services/ProviderPresets.ts';
import { SsrfPolicy } from '../src/host/kernel/security.ts';

// Mock only the transport. Numeric loopback with explicit policy never resolves DNS or opens sockets
// because every fetch call is replaced by the per-test stub before invoking the real ProviderProbe.
const loopbackPolicy = SsrfPolicy.resolveSsrfPolicy({ metadataHosts: [], internalSuffixes: [], ipv4Blocks: [] });
const preset = {
  id: 'probe-shape',
  label: 'Probe shape fixture',
  adapter: 'openai',
  baseUrl: 'http://127.0.0.1:41337/v1',
  defaultModel: 'fallback-model',
  needsKey: true,
  models: ['preset-fallback'],
  reasoningEffort: [],
} as ProviderPreset;

afterEach(() => {
  vi.restoreAllMocks();
});

test('wrong-shaped /models data falls back to chat probe instead of surfacing a TypeError', async () => {
  const malformedBodies: readonly unknown[] = [
    { data: { unexpected: 'object' } },
    { data: 'not-a-list' },
    { data: 7 },
    { data: true },
    { models: ['not-under-data'] },
    ['raw-array-is-not-a-payload-record'],
  ];
  for (const payload of malformedBodies) {
    const calls: Array<{ readonly url: string; readonly method: string }> = [];
    const fetchStub = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? 'GET' });
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.endsWith('/chat/completions')) return new Response('{}', { status: 200 });
      throw new Error(`unexpected mocked endpoint: ${url}`);
    });
    try {
      const result = await ProviderProbe.probeProvider(preset, 'placeholder-key', loopbackPolicy);
      assert.deepEqual(calls, [
        { url: 'http://127.0.0.1:41337/v1/models', method: 'GET' },
        { url: 'http://127.0.0.1:41337/v1/chat/completions', method: 'POST' },
      ], JSON.stringify(payload));
      assert.equal(result.ok, true, JSON.stringify(payload));
      assert.equal(result.source, PROVIDER_PROBE_SOURCE.chatProbe);
      assert.deepEqual(result.models, ['preset-fallback']);
      assert.equal(result.configured, true);
      assert.equal(result.error, undefined);
      assert.equal(fetchStub.mock.calls.length, 2);
    } finally {
      fetchStub.mockRestore();
    }
  }
});

test('valid /models data filters malformed entries, preserves order and caps returned IDs without chat fallback', async () => {
  const models = [
    null,
    7,
    'plain',
    { id: null },
    { id: 42 },
    [],
    { id: 'first-valid' },
    { id: 'second-valid' },
    ...Array.from({ length: 75 }, (_, i) => ({ id: `model-${String(i).padStart(2, '0')}` })),
  ];
  const calls: string[] = [];
  const fetchStub = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/models')) {
      return new Response(JSON.stringify({ data: models }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`chat fallback should not run: ${url}`);
  });
  try {
    const result = await ProviderProbe.probeProvider(preset, 'placeholder-key', loopbackPolicy);
    assert.equal(result.ok, true);
    assert.equal(result.source, PROVIDER_PROBE_SOURCE.modelsEndpoint);
    assert.equal(result.error, undefined);
    assert.equal(result.models.length, 60);
    assert.equal(new Set(result.models).size, 60);
    assert.deepEqual(result.models.slice(0, 2), ['first-valid', 'second-valid']);
    assert.equal(result.models[2], 'model-00');
    assert.equal(result.models.at(-1), 'model-57');
    assert.deepEqual(calls, ['http://127.0.0.1:41337/v1/models']);
  } finally {
    fetchStub.mockRestore();
  }
});

test('a hostile model entry with a throwing id getter is skipped while valid siblings still probe', async () => {
  const throwingId = new Proxy({}, {
    get(): never {
      throw new Error('untrusted response entry getter');
    },
  });
  const calls: string[] = [];
  const fetchStub = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    calls.push(url);
    if (!url.endsWith('/models')) throw new Error(`chat fallback should not run: ${url}`);
    return {
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: 'before' }, throwingId, { id: 'after' }] }),
    } as Response;
  });
  try {
    const result = await ProviderProbe.probeProvider(preset, 'placeholder-key', loopbackPolicy);
    assert.deepEqual(result.models, ['before', 'after']);
    assert.equal(result.ok, true);
    assert.equal(result.source, PROVIDER_PROBE_SOURCE.modelsEndpoint);
    assert.equal(calls.length, 1);
  } finally {
    fetchStub.mockRestore();
  }
});

test('unparseable, empty or unavailable /models responses still use real chat fallback and failures stay structured', async () => {
  for (const response of [
    new Response('{not json', { status: 200 }),
    new Response(JSON.stringify({ data: [] }), { status: 200 }),
    new Response('missing', { status: 404 }),
  ]) {
    const calls: string[] = [];
    const fetchStub = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/models')) return response.clone();
      return new Response('{}', { status: 200 });
    });
    try {
      const decoded = await ProviderProbe.fetchModelsEndpoint(preset, 'placeholder-key', loopbackPolicy);
      assert.equal(decoded, undefined);
      const result = await ProviderProbe.probeProvider(preset, 'placeholder-key', loopbackPolicy);
      assert.equal(result.ok, true);
      assert.equal(result.source, PROVIDER_PROBE_SOURCE.chatProbe);
      assert.deepEqual(calls, [
        'http://127.0.0.1:41337/v1/models',
        'http://127.0.0.1:41337/v1/models',
        'http://127.0.0.1:41337/v1/chat/completions',
      ]);
    } finally {
      fetchStub.mockRestore();
    }
  }
  const fetchStub = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith('/models')) return new Response('{}', { status: 401 });
    throw new Error(`unexpected fallback after authorization failure: ${url}`);
  });
  try {
    const unauthorized = await ProviderProbe.probeProvider(preset, 'placeholder-key', loopbackPolicy);
    assert.equal(unauthorized.ok, false);
    assert.equal(unauthorized.configured, true);
    assert.equal(unauthorized.source, PROVIDER_PROBE_SOURCE.none);
    assert.match(unauthorized.error ?? '', /鉴权失败/u);
  } finally {
    fetchStub.mockRestore();
  }
});

import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { afterEach, test, vi } from 'vitest';
import { PROVIDER_PROBE_SOURCE } from '@attestkern/app-contracts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { ProviderProbe } from '../src/apps/server/services/ProviderProbe.ts';
import type { ProviderPreset } from '../src/apps/server/services/ProviderPresets.ts';
import { SsrfGuard, SsrfPolicy } from '../src/host/kernel/security.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

function presetFor(baseUrl: string): ProviderPreset {
  return {
    id: 'redirect-fixture', label: 'Redirect fixture', adapter: 'openai', baseUrl,
    defaultModel: 'fallback-model', needsKey: true, models: ['fallback-model'], reasoningEffort: [],
  } as ProviderPreset;
}

test('both provider probe requests refuse redirects before contacting an otherwise reachable target', async () => {
  const requested: { readonly url: string; readonly method: string; readonly headers: IncomingHttpHeaders }[] = [];
  const target = createServer((req, res) => {
    requested.push({ url: req.url ?? '', method: req.method ?? '', headers: req.headers });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'redirected-private-model' }] }));
  });
  const origin = createServer((req, res) => {
    requested.push({ url: req.url ?? '', method: req.method ?? '', headers: req.headers });
    res.writeHead(307, { location: `http://localhost:${String((target.address() as { port: number }).port)}/private` });
    res.end('redirect-body-must-not-be-used');
  });
  try {
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    const targetPort = (target.address() as { port: number }).port;
    assert.equal(await SsrfGuard.assertNotSsrf(`http://localhost:${String(targetPort)}/private`, SsrfGuard.ssrfOptionsFor()).then(() => 'allowed', () => 'blocked'), 'blocked',
      'the redirect target is separately disallowed by the SSRF boundary');
    await new Promise<void>((resolve) => origin.listen(0, '127.0.0.1', resolve));
    const preset = presetFor(`http://127.0.0.1:${String((origin.address() as { port: number }).port)}/v1`);
    await assert.rejects(
      ProviderProbe.fetchModelsEndpoint(preset, 'probe-private-key', SsrfPolicy.resolveSsrfPolicy({})),
      (error: unknown) => error instanceof AppError && error.appCode === 'unavailable'
        && error.message.includes('网络不可达') && !error.message.includes('probe-private-key'),
      'a refused models-endpoint redirect does not yield redirected model data',
    );
    const result = await ProviderProbe.probeProvider(preset, 'probe-private-key', SsrfPolicy.resolveSsrfPolicy({}));
    assert.equal(result.ok, false);
    assert.equal(result.source, PROVIDER_PROBE_SOURCE.none);
    assert.deepEqual(result.models, ['fallback-model']);
    assert.equal(JSON.stringify(result).includes('redirected-private-model'), false);
    assert.equal(result.error?.includes('probe-private-key'), false);
    await assert.rejects(
      ProviderProbe.probeViaChat(preset, 'probe-private-key', SsrfPolicy.resolveSsrfPolicy({})),
      (error: unknown) => error instanceof AppError && error.appCode === 'unavailable'
        && error.message.includes('网络不可达') && !error.message.includes('probe-private-key'),
      'the chat fallback also refuses its redirect instead of contacting the redirected target',
    );
    assert.deepEqual(requested.map(({ url, method }) => `${method} ${url}`), [
      'GET /v1/models', 'GET /v1/models',
      'POST /v1/chat/completions', 'POST /v1/chat/completions', 'POST /v1/chat/completions',
    ], 'only the allowed source is contacted; repeating POST still does not follow a redirect or reach its target');
    assert.equal(requested.every(({ headers }) => headers.authorization === 'Bearer probe-private-key'
      && headers['x-api-key'] === undefined), true,
    'the configured key remains scoped to the originally validated origin and never reaches the redirected target');
    assert.equal(requested.some(({ url }) => url === '/private'), false);
  } finally {
    await new Promise<void>((resolve) => origin.close(() => resolve()));
    await new Promise<void>((resolve) => target.close(() => resolve()));
  }
});

test('redirect policy is set on every transport call and a refused redirect on a blocked chat POST keeps the structured failure', async () => {
  const calls: { readonly url: string; readonly redirect: string | undefined; readonly method: string }[] = [];
  const policy = SsrfPolicy.resolveSsrfPolicy({});
  const blockedTarget = 'http://localhost:41337/redirected';
  assert.equal(await SsrfGuard.assertNotSsrf(blockedTarget, SsrfGuard.ssrfOptionsFor(policy)).then(() => 'allowed', () => 'blocked'), 'blocked');
  const fetchStub = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    calls.push({ url, redirect: init?.redirect, method: init?.method ?? 'GET' });
    if (url.endsWith('/models')) return new Response(null, { status: 307, headers: { location: blockedTarget } });
    assert.equal(init?.redirect, 'error');
    throw new TypeError('fetch failed');
  });
  try {
    const malformedModels = await ProviderProbe.fetchModelsEndpoint(presetFor('http://127.0.0.1:41337/v1'), 'probe-private-key', policy);
    assert.equal(malformedModels, undefined);
    await assert.rejects(ProviderProbe.probeViaChat(presetFor('http://127.0.0.1:41337/v1'), 'probe-private-key', policy), (error: unknown) => (
      error instanceof AppError && error.appCode === 'unavailable' && error.message === '网络不可达：fetch failed'
    ));
    assert.equal(calls.length, 4);
    assert.equal(calls.every(({ redirect }) => redirect === 'error'), true, 'both requests, including every POST retry, use manual redirect refusal');
    assert.equal(calls.filter(({ method }) => method === 'POST').length, 3);
    assert.equal(calls.some(({ url }) => url.includes('localhost')), false);
    assert.equal(JSON.stringify(calls).includes('probe-private-key'), false);
    assert.equal(fetchStub.mock.calls.length, 4);
  } finally {
    fetchStub.mockRestore();
  }
});

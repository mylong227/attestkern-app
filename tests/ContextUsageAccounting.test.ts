import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { SessionEvent } from '../src/host/kernel/contracts.ts';
import { ContextUsageService, type ContextUsageDeps } from '../src/apps/server/services/ContextUsageService.ts';

const NOW = new Date('2026-12-21T10:00:00.000Z').toISOString();

function event(type: SessionEvent['type'], payload: unknown, timestamp = NOW): SessionEvent {
  return { id: 'evt_accounting', sessionId: 'sess_accounting', type, timestamp, payload };
}

function model(payload: Record<string, unknown>, timestamp = NOW): SessionEvent {
  return event('model', { model: 'deepseek-chat', ...payload }, timestamp);
}

function serviceOf(events: readonly SessionEvent[]): ContextUsageService {
  const deps: ContextUsageDeps = {
    events: () => Promise.resolve(events),
    tools: () => [],
    baseFragments: () => [],
    model: () => 'deepseek-chat',
  };
  return new ContextUsageService(deps);
}

function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    windowTokens: 128_000,
    usedTokens: 40_000,
    mcpToolCount: 1,
    systemToolCount: 2,
    tokens: { messages: 20_000, mcpTools: 5_000, systemTools: 10_000, systemPrompt: 3_000, skills: 1_000, other: 1_000 },
    ...overrides,
  };
}

function assertFullyFinite(report: Awaited<ReturnType<ContextUsageService['usage']>>): void {
  const values = [
    report.windowTokens,
    report.usedTokens,
    report.percent,
    report.mcpToolCount,
    report.systemToolCount,
    report.cache.promptTokens,
    report.cache.cachedPromptTokens,
    report.cache.calls,
    report.cache.lastCall.promptTokens,
    report.cache.lastCall.cachedPromptTokens,
    ...(report.cache.hitRate === undefined ? [] : [report.cache.hitRate]),
    ...report.rows.flatMap((row) => [row.tokens, row.percent]),
  ];
  assert.equal(values.every((value) => Number.isFinite(value)), true, JSON.stringify(values));
}

test('context usage uses a complete measured snapshot and reports weighted cache totals', async () => {
  const service = serviceOf([
    model({ usage: { promptTokens: 120, cachedPromptTokens: 30 } }),
    model({ usage: { promptTokens: 80, cachedPromptTokens: 20 } }),
    model({ context: snapshot() }),
  ]);
  const report = await service.usage('sess_accounting');
  assert.equal(report.threadId, 'sess_accounting');
  assert.equal(report.source, 'measured');
  assert.equal(report.windowTokens, 128_000);
  assert.equal(report.usedTokens, 40_000);
  assert.equal(report.percent, 31.3);
  assert.deepEqual(report.rows.map((row) => [row.key, row.tokens]), [
    ['messages', 20_000], ['mcpTools', 5_000], ['systemTools', 10_000],
    ['systemPrompt', 3_000], ['skills', 1_000], ['other', 1_000],
  ]);
  assert.equal(report.mcpToolCount, 1);
  assert.equal(report.systemToolCount, 2);
  assert.equal(report.cache.promptTokens, 200);
  assert.equal(report.cache.cachedPromptTokens, 50);
  assert.equal(report.cache.calls, 2);
  assert.equal(report.cache.hitRate, 25);
  assert.equal(report.cache.lastCall.promptTokens, 80);
  assert.equal(report.cache.lastCall.cachedPromptTokens, 20);
  assertFullyFinite(report);
});

test('context usage treats incomplete or non-finite measured snapshots as unreported and estimates safely', async () => {
  const completeBuckets = { messages: 20, mcpTools: 3, systemTools: 4, systemPrompt: 5, skills: 6, other: 7 };
  const malformed: readonly Record<string, unknown>[] = [
    snapshot({ windowTokens: Number.NaN }),
    snapshot({ windowTokens: Infinity }),
    snapshot({ usedTokens: -1 }),
    snapshot({ mcpToolCount: Infinity }),
    snapshot({ systemToolCount: -2 }),
    snapshot({ tokens: { ...completeBuckets, skills: Number.NaN } }),
    snapshot({ tokens: { ...completeBuckets, other: Infinity } }),
    snapshot({ tokens: { ...completeBuckets, mcpTools: -1 } }),
    snapshot({ tokens: { messages: 20, mcpTools: 3, systemTools: 4, systemPrompt: 5, skills: 6 } }),
    snapshot({ tokens: [] }),
  ];
  const bootstrap = event('user', { content: 'estimate this visible message' });
  const malformedService = serviceOf([...malformed.map((context) => model({ context })), bootstrap]);
  const estimated = await malformedService.usage('sess_accounting');
  assert.equal(estimated.source, 'estimated');
  assert.equal(estimated.windowTokens, 128_000);
  assert.ok(estimated.usedTokens > 0);
  assert.ok(estimated.usedTokens < 128_000);
  assert.equal(estimated.rows.reduce((sum, row) => sum + row.tokens, 0), estimated.usedTokens);
  assertFullyFinite(estimated);

  // A later corrupt snapshot must not hide an earlier valid measurement.
  const valid = snapshot();
  const mixed = await serviceOf([model({ context: valid }), model({ context: snapshot({ usedTokens: -1 }), extra: 'later' })]).usage('sess_accounting');
  assert.equal(mixed.source, 'measured');
  assert.equal(mixed.usedTokens, 40_000);
  assertFullyFinite(mixed);
});

test('context cache totals exclude malformed samples and reject overflowing accumulation without losing prior evidence', async () => {
  const valid = [
    model({ usage: { promptTokens: 100, cachedPromptTokens: 25 } }, '2026-12-21T10:00:00.000Z'),
    model({ usage: { promptTokens: 10, cachedPromptTokens: 999 } }, '2026-12-21T10:00:01.000Z'),
  ];
  const invalid = [
    model({ usage: null }),
    model({ usage: { promptTokens: 100 } }),
    model({ usage: { promptTokens: -5, cachedPromptTokens: 2 } }),
    model({ usage: { promptTokens: 5, cachedPromptTokens: Number.NaN } }),
    model({ usage: { promptTokens: Infinity, cachedPromptTokens: 0 } }),
  ];
  const baseline = await serviceOf(valid).usage('sess_accounting');
  const noisy = await serviceOf([invalid[0]!, valid[0]!, invalid[1]!, invalid[2]!, valid[1]!, invalid[3]!, invalid[4]!]).usage('sess_accounting');
  assert.deepEqual(noisy.cache, baseline.cache);
  assert.equal(noisy.cache.calls, 2);
  assert.equal(noisy.cache.promptTokens, 110);
  assert.equal(noisy.cache.cachedPromptTokens, 35);
  assert.equal(noisy.cache.hitRate, 31.8);

  const max = Number.MAX_VALUE;
  const saturated = await serviceOf([model({ usage: { promptTokens: max, cachedPromptTokens: max } }, '2026-12-21T10:00:00.000Z')]).usage('sess_accounting');
  assert.equal(saturated.cache.promptTokens, max);
  assert.equal(saturated.cache.cachedPromptTokens, max);
  assert.equal(saturated.cache.hitRate, 100);
  assert.equal(saturated.cache.calls, 1);
  const prior = JSON.stringify(saturated.cache);
  // New sample is valid on its own, but adding the denominator would overflow the aggregate.
  const afterOverflow = await serviceOf([
    model({ usage: { promptTokens: max, cachedPromptTokens: max } }, '2026-12-21T10:00:00.000Z'),
    model({ usage: { promptTokens: max, cachedPromptTokens: 1 } }, '2026-12-21T10:00:01.000Z'),
    model({ usage: { promptTokens: 1, cachedPromptTokens: 1 } }, '2026-12-21T10:00:02.000Z'),
  ]).usage('sess_accounting');
  assert.equal(afterOverflow.cache.promptTokens, max);
  assert.equal(afterOverflow.cache.cachedPromptTokens, max);
  assert.equal(afterOverflow.cache.calls, 2);
  assert.equal(afterOverflow.cache.hitRate, 100);
  assert.equal(afterOverflow.cache.lastCall.promptTokens, 1);
  assert.equal(afterOverflow.cache.lastCall.cachedPromptTokens, 1);
  assert.equal(afterOverflow.cache.lastCall.evidence['gapMs'], 2000);
  assertFullyFinite(afterOverflow);
  // The rejected overflow leaves the original totals, counter and single-sample attribution intact.
  const saturatedOnly = JSON.parse(prior) as typeof saturated.cache;
  assert.deepEqual(saturatedOnly, saturated.cache);
  const unrepresentableZero = await serviceOf([
    model({ usage: { promptTokens: max, cachedPromptTokens: max } }, '2026-12-21T10:00:00.000Z'),
    model({ usage: { promptTokens: max, cachedPromptTokens: 0 } }, '2026-12-21T10:00:01.000Z'),
  ]).usage('sess_accounting');
  assert.equal(unrepresentableZero.cache.promptTokens, max);
  assert.equal(unrepresentableZero.cache.cachedPromptTokens, max);
  assert.equal(unrepresentableZero.cache.calls, 1);
  assert.equal(unrepresentableZero.cache.hitRate, 100);
  assertFullyFinite(unrepresentableZero);
});

test('context usage degrades to an empty report for thrown projections, hostile event access or bad model metadata', async () => {
  const secret = 'hostile-projection-secret-value';
  const throwing = (): never => { throw new Error(secret); };
  function serviceWith(overrides: Partial<ContextUsageDeps>, events: readonly SessionEvent[] = [event('user', { content: 'visible prompt' })]): ContextUsageService {
    return new ContextUsageService({
      events: () => Promise.resolve(events),
      tools: () => [],
      baseFragments: () => [],
      model: () => 'deepseek-chat',
      ...overrides,
    });
  }
  const hostileEvent = new Proxy(
    { id: 'evt', sessionId: 'sess_accounting', type: 'model', timestamp: NOW, payload: { usage: { promptTokens: 4, cachedPromptTokens: 2 } } },
    {
      get(target, property) {
        if (property === 'payload') throw new Error(secret);
        return Reflect.get(target, property) as unknown;
      },
    },
  ) as SessionEvent;
  const malformedCases: readonly [string, Partial<ContextUsageDeps>, string][] = [
    ['events projection throws', { events: throwing }, 'sess_accounting'],
    ['archive returns non-iterable', { events: () => Promise.resolve(null as unknown as readonly SessionEvent[]) }, 'sess_accounting'],
    ['event getter throws', { events: () => Promise.resolve([hostileEvent]) }, 'sess_accounting'],
    ['base fragments throw during estimation', { baseFragments: throwing }, 'sess_accounting'],
  ];
  const defaultCache = (await serviceOf([]).usage('')).cache;
  for (const [label, overrides, threadId] of malformedCases) {
    const report = await serviceWith(overrides).usage(threadId);
    assert.equal(report.threadId, threadId, label);
    assert.equal(report.source, 'empty', label);
    assert.equal(report.windowTokens, 128_000, label);
    assert.equal(report.usedTokens, 0, label);
    assert.equal(report.percent, 0, label);
    assert.equal(report.rows.length, 6, label);
    assert.ok(report.rows.every((row) => row.tokens === 0 && row.percent === 0), label);
    assert.deepEqual(report.cache, defaultCache, label);
    assertFullyFinite(report);
    assert.equal(JSON.stringify(report).includes(secret), false, `${label} must not echo the thrown message`);
  }
  // Window metadata failure still allows normal estimation using the catalog default denominator.
  for (const [label, model] of [['throws', throwing], ['non-string', () => 42 as unknown as string]] as const) {
    const report = await serviceWith({ model }).usage('sess_accounting');
    assert.equal(report.source, 'estimated');
    assert.equal(report.windowTokens, 128_000);
    assert.ok(report.usedTokens > 0 && Number.isFinite(report.usedTokens));
    assertFullyFinite(report);
    assert.equal(JSON.stringify(report).includes(secret), false, label);
  }
  const emptyThread = await serviceWith({ model: throwing }).usage('');
  assert.equal(emptyThread.threadId, '');
  assert.equal(emptyThread.source, 'empty');
  assert.equal(emptyThread.windowTokens, 128_000);
  assert.equal(emptyThread.usedTokens, 0);
  assertFullyFinite(emptyThread);
});

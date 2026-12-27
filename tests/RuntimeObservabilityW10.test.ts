import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { Metrics } from '../src/apps/server/services/Metrics.ts';
import { LifecycleController } from '../src/apps/server/runtime/LifecycleController.ts';
import { DrainController } from '../src/apps/server/runtime/DrainController.ts';
import { RuntimeLogWriter } from '../src/apps/server/services/observability/RuntimeLogWriter.ts';
import { RecentErrorBuffer } from '../src/apps/server/services/observability/RecentErrorBuffer.ts';
import { CorrelationContext } from '../src/apps/server/services/observability/CorrelationContext.ts';
import { RequestContext } from '../src/apps/server/runtime/RequestContext.ts';
import { DiagnosticsService } from '../src/apps/server/services/observability/DiagnosticsService.ts';
import { DiagnosticsMaterial } from '../src/apps/server/services/observability/DiagnosticsMaterial.ts';
import { createAttestKernel } from '../src/apps/embed/CreateAttestKernel.ts';
import { ROUTE } from '@attestkern/app-contracts';
import type { SessionEvent } from '../src/host/kernel/contracts.ts';
import type { FileConfig } from '../src/host/kernel/config.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-w10-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) rmRfSync(dir);
});

const modelEvent = (sessionId: string, model: string, promptTokens: number, completionTokens: number): SessionEvent => ({
  id: 'evt', type: 'model', sessionId, timestamp: new Date(0).toISOString(),
  payload: {
    model,
    usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
  },
});

describe('W10 Metrics', () => {
  test('model event counts one call; unknown model folds once per occurrence', () => {
    const metrics = new Metrics();
    metrics.recordEvent(modelEvent('s1', 'deepseek-chat', 10, 4));
    const afterOne = metrics.snapshot();
    assert.equal(afterOne.tokens['deepseek-chat']?.calls, 1);
    assert.equal(afterOne.tokens['deepseek-chat']?.total, 14);
    assert.equal(afterOne.foldedLabels, 0);

    metrics.recordEvent(modelEvent('s1', 'user-supplied-model-zz', 7, 3));
    const afterTwo = metrics.snapshot();
    assert.equal(afterTwo.tokens.other?.calls, 1);
    assert.equal(afterTwo.tokens.other?.prompt, 7);
    assert.equal(afterTwo.tokens.other?.completion, 3);
    assert.equal(afterTwo.foldedLabels, 1);
    assert.equal(Object.keys(afterTwo.tokens).length, 2);
  });

  test('unknown event types, tools and models stay bounded under input flood', () => {
    const metrics = new Metrics({ maxEventTypes: 4, maxTools: 3, maxModels: 4, maxSessions: 3, sessionWindowMs: 1000 });
    for (let i = 0; i < 100; i += 1) {
      metrics.recordEventType(`dynamic-type-${String(i)}-${'x'.repeat(200)}`);
      metrics.recordToolCall(`dynamic-tool-${String(i)}`, 1 + (i % 5));
      metrics.recordTokens(`dynamic-model-${String(i)}`, 2, 1);
      metrics.recordCost(`dynamic-model-${String(i)}`, 0.1, 0.2);
    }
    metrics.recordEventType('tool_call');
    metrics.recordToolCall('read_file', 5);
    metrics.recordTokens('deepseek-chat', 3, 2);
    const snap = metrics.snapshot();
    assert.ok(Object.keys(snap.eventsByType).length <= 4);
    assert.ok(Object.keys(snap.toolCalls).length <= 3);
    assert.ok(Object.keys(snap.tokens).length <= 4);
    assert.ok(Object.keys(snap.cost).length <= 4);
    assert.equal(snap.eventsByType.other, 100);
    assert.equal(snap.eventsByType.tool_call, 1);
    assert.equal(snap.toolCalls.other?.calls, 100);
    assert.equal(snap.toolCalls.read_file?.calls, 1);
    assert.equal(snap.tokens.other?.calls, 0);
    assert.ok((snap.foldedLabels ?? 0) >= 400);
    const text = metrics.toPrometheus();
    assert.equal(text.includes('dynamic-type-'), false);
    assert.equal(text.includes('dynamic-tool-'), false);
    assert.equal(text.includes('dynamic-model-'), false);
  });

  test('sessions expire by TTL and evict oldest beyond maxSessions', () => {
    let now = 1_000;
    const metrics = new Metrics({ sessionWindowMs: 1000, maxSessions: 3, now: () => now });
    metrics.recordEvent(modelEvent('a', 'gpt-4o', 1, 1));
    now += 10;
    metrics.recordEvent(modelEvent('b', 'gpt-4o', 1, 1));
    now += 10;
    metrics.recordEvent(modelEvent('c', 'gpt-4o', 1, 1));
    now += 10;
    metrics.recordEvent(modelEvent('d', 'gpt-4o', 1, 1));
    assert.equal(metrics.snapshot().sessions, 3);
    assert.equal(metrics.snapshot().evictedSessions, 1);
    now += 2000;
    assert.equal(metrics.snapshot().sessions, 0);
    assert.ok((metrics.snapshot().expiredSessions ?? 0) >= 3);
  });

  test('invalid measurements do not poison counters, quantiles or consume label capacity', () => {
    const metrics = new Metrics({ maxModels: 2, maxTools: 2 });
    metrics.recordTurn(100);
    metrics.recordToolCall('read_file', 25);
    metrics.recordTokens('deepseek-chat', 3, 2);
    metrics.recordCost('deepseek-chat', 0.1, 0.2);
    const before = metrics.snapshot();
    const beforeText = metrics.toPrometheus();
    for (const invalid of [-1, -100, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      metrics.recordTurn(invalid);
      metrics.recordToolCall('never-seen-tool', invalid);
      metrics.recordToolCall('read_file', invalid);
      metrics.recordTokens('never-seen-model', invalid, 1);
      metrics.recordTokens('never-seen-model', 1, invalid);
      metrics.recordCost('never-seen-model', invalid, 1);
      metrics.recordCost('never-seen-model', 1, invalid);
    }
    assert.deepEqual(metrics.snapshot(), before);
    assert.equal(metrics.toPrometheus(), beforeText);
    for (const [prompt, completion] of [[-7, 3], [7, -3], [Number.NaN, 3], [Number.POSITIVE_INFINITY, 3]]) {
      metrics.recordEvent({
        ...modelEvent('s1', 'deepseek-chat', 0, 0),
        payload: { model: 'deepseek-chat', usage: { promptTokens: prompt, completionTokens: completion } },
      });
    }
    const afterInvalidEvents = metrics.snapshot();
    assert.equal(afterInvalidEvents.tokens['deepseek-chat']?.calls, before.tokens['deepseek-chat']!.calls + 4);
    assert.equal(afterInvalidEvents.tokens['deepseek-chat']?.prompt, before.tokens['deepseek-chat']!.prompt);
    assert.equal(afterInvalidEvents.tokens['deepseek-chat']?.completion, before.tokens['deepseek-chat']!.completion);
    assert.equal(afterInvalidEvents.tokens['deepseek-chat']?.total, before.tokens['deepseek-chat']!.total);
    assert.equal(afterInvalidEvents.foldedLabels, before.foldedLabels);
    assert.equal(metrics.toPrometheus().includes('total="NaN"'), false);

    // A valid event still uses the original admitted label; an invalid-only label has not filled the slot.
    metrics.recordToolCall('never-seen-tool', 0);
    assert.equal(metrics.snapshot().toolCalls.other?.calls, 1);
    assert.equal(metrics.snapshot().toolCalls.other?.durationMs, 0);
    metrics.recordTokens('deepseek-chat', 0, 0);
    assert.equal(metrics.snapshot().tokens['deepseek-chat']?.calls, afterInvalidEvents.tokens['deepseek-chat']!.calls);
    assert.equal(metrics.snapshot().tokens['deepseek-chat']?.total, 5);
  });

  test('overflowing cumulative sums are rejected without changing the prior snapshot', () => {
    const metrics = new Metrics();
    metrics.recordTurn(Number.MAX_VALUE);
    metrics.recordToolCall('read_file', Number.MAX_VALUE);
    metrics.recordTokens('deepseek-chat', Number.MAX_VALUE, 0);
    metrics.recordCost('deepseek-chat', Number.MAX_VALUE, 0);
    const before = metrics.snapshot();
    const beforeText = metrics.toPrometheus();
    metrics.recordTurn(Number.MAX_VALUE);
    metrics.recordToolCall('read_file', Number.MAX_VALUE);
    metrics.recordTokens('deepseek-chat', Number.MAX_VALUE, 1);
    metrics.recordTokens('deepseek-chat', 1, Number.MAX_VALUE);
    metrics.recordCost('deepseek-chat', Number.MAX_VALUE, 1);
    assert.deepEqual(metrics.snapshot(), before);
    assert.equal(metrics.toPrometheus(), beforeText);
    assert.equal(Number.isFinite(metrics.snapshot().turns.sumMs), true);
    const cost = new Metrics();
    cost.recordCost('deepseek-chat', Number.MAX_VALUE, 0);
    const costBefore = cost.snapshot();
    const costText = cost.toPrometheus();
    cost.recordCost('deepseek-chat', 0, Number.MAX_VALUE);
    assert.deepEqual(cost.snapshot(), costBefore);
    assert.equal(cost.toPrometheus(), costText);
    assert.match(costText, /attestkern_cost_total\{model="deepseek-chat"\} 1\.7976931348623157e\+308\n/);
  });

  test('Prometheus exposes single HELP/TYPE per family and compatible names', () => {
    const metrics = new Metrics();
    metrics.recordTurn(1200);
    metrics.recordTurn(300);
    metrics.recordToolCall('read_file', 25);
    metrics.recordToolCall('read_file', 75);
    metrics.recordEvent(modelEvent('s1', 'deepseek-chat', 10, 5));
    const text = metrics.toPrometheus();
    const helpLines = text.split('\n').filter((line) => line.startsWith('# HELP '));
    const names = helpLines.map((line) => line.split(' ')[2]);
    assert.equal(new Set(names).size, names.length);
    assert.match(text, /attestkern_turn_duration_seconds\{quantile="0\.5"\} /);
    assert.match(text, /\nattestkern_turn_duration_seconds_sum /);
    assert.match(text, /\nattestkern_turn_duration_seconds_count 2\n/);
    assert.match(text, /attestkern_turn_duration_quantile_seconds\{quantile="0\.95"\} /);
    assert.match(text, /# TYPE attestkern_turn_latency_seconds histogram\n/);
    assert.match(text, /attestkern_turn_latency_seconds_bucket\{le="0\.5"\} 1\n/);
    assert.match(text, /attestkern_turn_latency_seconds_bucket\{le="\+Inf"\} 2\n/);
    assert.equal((text.match(/# TYPE attestkern_tool_calls_total counter/g) ?? []).length, 1);
    assert.match(text, /attestkern_tool_calls_total\{tool="read_file"\} 2\n/);
    assert.match(text, /attestkern_tool_duration_seconds\{tool="read_file"\} 0\.1\n/);
    assert.match(text, /attestkern_sessions 1\n/);
  });
});

describe('W10 LifecycleController and DrainController', () => {


  test('drain timeout wakes without unref hiding timer and consumes late rejection', async () => {
    let lateReject!: (reason: Error) => void;
    const drain = new DrainController({
      budgetMs: 20,
      steps: [{ name: 'late', run: () => new Promise<void>((_resolve, reject) => { lateReject = reject; }) }],
    });
    const report = await drain.run();
    assert.equal(report.timedOut, true);
    assert.equal(report.steps[0]?.status, 'timed-out');
    lateReject(new Error('late failure after timeout must be consumed'));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  test('guards explicit lifecycle transitions and closes new work during drain', () => {
    const lifecycle = new LifecycleController();
    assert.equal(lifecycle.accepting, false);
    assert.throws(() => lifecycle.assertAccepting());
    lifecycle.markStarting();
    assert.equal(lifecycle.accepting, false);
    lifecycle.markReady();
    assert.equal(lifecycle.accepting, true);
    assert.equal(lifecycle.snapshot().state, 'ready');
    lifecycle.beginDrain('shutdown', 'trace-1');
    assert.equal(lifecycle.isDraining, true);
    assert.equal(lifecycle.accepting, false);
    assert.throws(() => lifecycle.assertAccepting());
    lifecycle.beginDrain('later', 'trace-2');
    assert.equal(lifecycle.snapshot().reason, 'shutdown');
    assert.equal(lifecycle.snapshot().traceId, 'trace-1');
    assert.throws(() => lifecycle.markReady());
    assert.throws(() => lifecycle.markStarting());
    lifecycle.markStopping();
    lifecycle.finishStopped();
    assert.equal(lifecycle.current, 'stopped');
    assert.throws(() => lifecycle.markReady());
    assert.throws(() => lifecycle.markFailed('ignored?'));
    assert.equal(lifecycle.current, 'stopped');
    lifecycle.markCreated();
    assert.equal(lifecycle.current, 'created');
  });

  test('reason is redacted and component probe throws count as not ready', () => {
    const lifecycle = new LifecycleController();
    lifecycle.markStarting();
    lifecycle.registerComponent('storage', () => true);
    lifecycle.registerComponent('broken', () => { throw new Error('probe_details_should_not_escape'); });
    lifecycle.markReady();
    lifecycle.markFailed('Authorization: Bearer abcdefghijklmnopqrstuvwxyz');
    const snapshot = lifecycle.snapshot();
    assert.equal(snapshot.state, 'failed');
    assert.equal(snapshot.traceId, undefined);
    assert.equal(snapshot.reason?.includes('abcdefghijklmnopqrstuvwxyz'), false);
    assert.equal(snapshot.readinessComponents.broken, false);
    assert.equal(snapshot.readinessComponents.storage, true);
  });

  test('drain steps share one deadline; timed-out step is aborted and later steps skipped', async () => {
    let now = 0;
    const started: string[] = [];
    let aborted = false;
    const drain = new DrainController({
      budgetMs: 30,
      now: () => now,
      steps: [
        { name: 'stop-accepting', run: () => { started.push('stop-accepting'); } },
        {
          name: 'cancel-work',
          run: (signal) => new Promise<void>((resolve) => {
            started.push('cancel-work');
            signal.addEventListener('abort', () => { aborted = true; resolve(); });
            now += 30;
          }),
        },
        { name: 'flush', run: () => { started.push('flush'); } },
      ],
    });
    const report = await drain.run();
    assert.equal(report.ok, false);
    assert.equal(report.timedOut, true);
    assert.equal(report.steps[0]?.status, 'completed');
    assert.equal(report.steps[1]?.status, 'timed-out');
    assert.equal(report.steps[2]?.status, 'skipped');
    assert.equal(aborted, true);
    assert.equal(started.includes('flush'), false);
    assert.equal(await drain.run(), report);
  });
});

describe('W10 structured logging and redaction', () => {
  test('writes structured correlated JSON lines without secrets, payloads or reserved overrides', () => {
    const dir = tempDir();
    const writer = new RuntimeLogWriter({ directory: dir, maxFiles: 3, maxBytes: 10_000 });
    try {
      const request = RequestContext.create({ requestId: 'req-1', traceId: 'a'.repeat(32) });
      const result = RequestContext.run(request, () =>
        CorrelationContext.run({ operationId: 'op-9', workspaceId: 'ws-3' }, () =>
          writer.log('info', 'rpc.request.end', {
            method: 'threads.get',
            ms: 12,
            ok: true,
            reason: 'upstream failed with apiKey=sk-abcdefghijklmnopqrstu',
            payload: 'must-not-appear',
            secret: 'must-not-appear-either',
            authorization: 'Bearer must-not-appear-token',
            requestId: 'forged-request-id',
            message: 'line1\nAuthorization: Bearer abcdefghijklmnopqrstu',
          }),
        ),
      );
      assert.equal(result.written, true);
      const raw = readFileSync(writer.activePath, 'utf8');
      const entry = JSON.parse(raw.trim()) as Record<string, unknown>;
      assert.equal(entry.event, 'rpc.request.end');
      assert.equal(entry.requestId, 'req-1');
      assert.equal(entry.traceId, 'a'.repeat(32));
      assert.equal(entry.operationId, 'op-9');
      assert.equal(entry.workspaceId, 'ws-3');
      assert.equal(entry.method, 'threads.get');
      assert.equal(entry.ms, 12);
      assert.equal(raw.includes('must-not-appear'), false);
      assert.equal(raw.includes('sk-abcdefghijklmnopqrstu'), false);
      assert.equal(raw.includes('payload'), false);
      assert.equal(raw.includes('secret'), false);
      assert.equal(raw.includes('authorization'), false);
      assert.equal(raw.includes('forged-request-id'), false);
      assert.equal(raw.includes('\n'), true);
      assert.equal(raw.split('\n').filter((line) => line.length > 0).length, 1);
    } finally {
      writer.close();
    }
  });

  test('rotates by size, bounds retained files and never throws on an unwritable target', () => {
    const dir = tempDir();
    const writer = new RuntimeLogWriter({ directory: dir, maxFiles: 3, maxBytes: 450 });
    try {
      for (let i = 0; i < 12; i += 1) {
        writer.log('warn', 'test.event', { seq: i, detail: 'x'.repeat(40) });
      }
      const files = readdirSync(dir);
      assert.ok(files.length >= 2);
      assert.ok(files.length <= 3, 'active + archives bounded by maxFiles');
      assert.equal(writer.stats.rotations >= 1, true);
      for (const file of files) assert.equal(file.endsWith('.log'), true);
    } finally {
      writer.close();
    }
    const closed = writer.log('error', 'after.close');
    assert.equal(closed.written, false);
    // A file where a directory is expected: appendFileSync throws, writer must swallow it.
    const blockedRoot = join(dir, 'blocked');
    mkdirSync(blockedRoot, { recursive: true });
    const blocked = join(blockedRoot, 'runtime.log');
    mkdirSync(blocked, { recursive: true });
    writeFileSync(join(blocked, 'keep'), 'x', 'utf8');
    const failing = new RuntimeLogWriter({ directory: blockedRoot, maxBytes: 500 });
    try {
      const result = failing.log('info', 'cannot.write');
      assert.equal(typeof result.written, 'boolean');
      assert.equal(result.written, false);
    } finally {
      failing.close();
    }
  });

  test('rotates stale active log on restart and rotates across UTC day changes', () => {
    const dir = tempDir();
    const stale = join(dir, 'runtime.log');
    writeFileSync(stale, 'old\n', 'utf8');
    const staleAt = Date.parse('2026-12-19T12:00:00Z') / 1000;
    utimesSync(stale, staleAt, staleAt);
    let now = Date.parse('2026-12-21T23:59:59Z');
    const writer = new RuntimeLogWriter({ directory: dir, maxFiles: 3, maxBytes: 10_000, now: () => now });
    try {
      assert.equal(writer.log('info', 'restart').rotated, true, 'stale file must rotate before append');
      now += 2000;
      assert.equal(writer.log('info', 'next-day').rotated, true, 'UTC day change must rotate active log');
      const files = readdirSync(dir).sort();
      assert.equal(files.length, 3);
      const active = readFileSync(writer.activePath, 'utf8');
      assert.ok(active.includes('next-day'));
      assert.equal(active.includes('restart'), false);
    } finally {
      writer.close();
    }
  });

  test('same-millisecond and ten-plus rotations prune oldest collisions, not newest archives or insertion-suffix names', () => {
    const dir = tempDir();
    const now = Date.now();
    const stamp = `runtime-${new Date(now).toISOString().replace(/[:.]/gu, '-')}`;
    // Pre-existing colliding archive names are possible because same-instant rotations use numeric insertion suffixes.
    for (const [suffix, age] of [[10, 3_000], [2, 2_000], ['', 1_000]] as const) {
      const path = join(dir, `${stamp}${suffix === '' ? '' : '-' + String(suffix)}.log`);
      writeFileSync(path, 'old\n');
      utimesSync(path, new Date(now - age), new Date(now - age));
    }
    // Another writer's archive is outside this writer's namespaced timestamp namespace.
    writeFileSync(join(dir, 'runtime-other.log'), 'keep\n');
    const writer = new RuntimeLogWriter({ directory: dir, maxFiles: 3, maxBytes: 220, now: () => now });
    try {
      const archived: string[] = [];
      for (let i = 0; i < 15; i += 1) {
        const result = writer.log('info', 'archive-' + String(i), { detail: 'x'.repeat(40) });
        assert.equal(result.written, true);
        if (result.rotated) {
          const newest = readdirSync(dir)
            .filter((name) => name.startsWith(stamp) && !archived.includes(name))
            .sort((a, b) => {
              const suffix = (name: string): number => Number(name.slice(stamp.length).replace(/^-|\.log$/gu, '') || 0);
              return suffix(a) - suffix(b);
            })
            .at(-1)!;
          archived.push(newest);
        }
      }
      assert.equal(archived.at(-1), `${stamp}-24.log`, 'insertion numbering passes 10 and does not reuse pruned suffixes');
      assert.equal(archived[0], `${stamp}-11.log`, 'first collision rotates after the highest pre-existing suffix');
      const logs = readdirSync(dir).filter((name) => /^runtime-.*\.log$/u.test(name)).sort();
      assert.equal(logs.includes(`${stamp}.log`), false, 'the oldest same-instant archive is removed first');
      assert.equal(logs.includes(`${stamp}-2.log`), false, 'a numeric suffix 2 is older than 10 and not misordered lexically');
      assert.equal(logs.includes('runtime-other.log'), false, 'this bounded writer also bounds archives sharing its prefix');
      assert.deepEqual(archived.slice(-2), [`${stamp}-23.log`, `${stamp}-24.log`]);
      assert.ok(archived.slice(-2).every((name) => logs.includes(name)), 'retained archives are the newest rotations');
      assert.equal(logs.length, 2, 'two retained archives plus the active log stay within maxFiles');
      assert.equal(writer.activePath.endsWith('runtime.log'), true);
      assert.equal(existsSync(writer.activePath), true);
      assert.equal(readFileSync(writer.activePath, 'utf8').includes('"event":"archive-14"'), true);
    } finally {
      writer.close();
    }
  });

  test('recent error buffer is bounded and redacts credentials', () => {
    const buffer = new RecentErrorBuffer({ maxEntries: 3 });
    for (let i = 0; i < 8; i += 1) {
      buffer.record(new Error(`failed Bearer abcdefghijklmnop${String(i)}`));
    }
    const list = buffer.list();
    assert.equal(list.length, 3);
    assert.equal(buffer.count, 8);
    assert.equal(list.some((entry) => entry.message.includes('abcdefghijklmnop')), false);
    assert.equal(list.every((entry) => entry.message.includes('<redacted>')), true);
  });

  test('recent error buffer still records hostile thrown values, invalid context and bad clocks without throwing', () => {
    const throwing = new Error('placeholder');
    Object.defineProperty(throwing, 'message', { get() { throw new Error('hostile getter sk-hostile-getter-secret'); } });
    const getterContext = Object.defineProperty({}, 'code', { get() { throw new Error('hostile context'); } });
    const invalidClock = new RecentErrorBuffer({ maxEntries: 2, now: () => Number.NaN });
    assert.doesNotThrow(() => invalidClock.record(throwing, getterContext as never));
    assert.equal(invalidClock.count, 1);
    assert.equal(invalidClock.list()[0]?.message, 'unrecordable_error');
    assert.equal(invalidClock.list()[0]?.name, 'Error');
    assert.equal(Number.isNaN(Date.parse(invalidClock.list()[0]!.at)), false);
    for (let i = 0; i < 3; i += 1) invalidClock.record(new Error('bad clock entry'));
    assert.equal(invalidClock.count, 4);
    assert.equal(invalidClock.list().length, 2, 'fallback records respect the retention bound');
    assert.equal(invalidClock.list().every((entry) => entry.message === 'unrecordable_error'), true);
    assert.equal(JSON.stringify(invalidClock.list()).includes('hostile-getter'), false);

    const ordinary = new RecentErrorBuffer({ maxEntries: 2 });
    ordinary.record('first');
    ordinary.record(new Error('last failure'), { code: 'unavailable', category: 'storage' });
    ordinary.record('newest', { requestId: 'req-1', retryable: true });
    assert.equal(ordinary.count, 3);
    assert.equal(ordinary.list().length, 2);
    assert.equal(ordinary.list()[0]?.message, 'last failure');
    assert.equal(ordinary.list()[0]?.code, 'unavailable');
    assert.equal(ordinary.list()[1]?.message, 'newest');
    assert.equal(ordinary.list()[1]?.requestId, 'req-1');
    assert.equal(ordinary.list()[1]?.retryable, true);

    const hostile = new Proxy(new Error('proxy'), {
      get(target, key, receiver) {
        if (key === 'message') throw new Error('proxy message getter sk-proxy-secret');
        return Reflect.get(target, key, receiver);
      },
    });
    const good = new RecentErrorBuffer();
    assert.doesNotThrow(() => good.record(hostile));
    assert.equal(good.count, 1);
    assert.equal(good.list()[0]?.message, 'unrecordable_error');
    assert.equal(JSON.stringify(good.list()).includes('sk-proxy-secret'), false);
    // The fallback itself must not bypass bounded retention.
    for (let i = 0; i < 55; i += 1) good.record(hostile);
    assert.equal(good.count, 56);
    assert.equal(good.list().length, 50);
    good.clear();
    assert.equal(good.list().length, 0);
    assert.equal(good.count, 56);
  });
});

describe('W10 diagnostics', () => {
  test('GET /diagnostics is authenticated, uncached and redacts configured credentials', async () => {
    const root = tempDir();
    const workspace = join(root, 'workspace');
    const pluginsDir = join(root, 'plugins');
    mkdirSync(workspace, { recursive: true });
    mkdirSync(pluginsDir, { recursive: true });
    const home = join(root, 'home');
    mkdirSync(home, { recursive: true });
    const secret = 'sk-w10-http-secret-value-1234567890';
    writeFileSync(join(home, 'attestkern.json'), JSON.stringify({
      apiKey: secret, model: 'private-http-model-name', approval: 'auto', sandbox: 'policy',
    }), 'utf8');
    const token = 'w10-diagnostics-http-token';
    let harness: Awaited<ReturnType<typeof createAttestKernel>> | undefined;
    try {
      harness = await createAttestKernel({
        workspace, runtimeHome: home, pluginsDir, transport: { http: { port: 0, token } },
      });
      const origin = new URL(harness.url!).origin;
      const anonymous = await fetch(`${origin}${ROUTE.diagnostics}`);
      assert.equal(anonymous.status, 401);
      const queryToken = await fetch(`${origin}${ROUTE.diagnostics}?token=${token}`);
      assert.equal(queryToken.status, 401, 'long-lived bearer is never accepted in a query string');
      const foreignOrigin = await fetch(`${origin}${ROUTE.diagnostics}`, {
        headers: { authorization: `Bearer ${token}`, origin: 'https://evil.example' },
      });
      assert.equal(foreignOrigin.status, 401, 'valid credential does not bypass same-origin policy');
      const answer = await fetch(`${origin}${ROUTE.diagnostics}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const body = await answer.text();
      assert.equal(answer.status, 200);
      assert.equal(answer.headers.get('cache-control'), 'no-store');
      assert.ok(answer.headers.get('x-request-id'));
      assert.equal(body.includes(secret), false);
      const report = JSON.parse(body) as ReturnType<DiagnosticsService['generate']>;
      assert.equal(report.schemaVersion, 1);
      assert.equal(report.lifecycle.state, 'ready');
      assert.equal(report.components.storage, true);
      assert.equal(report.observability.otlp, 'disabled');
      assert.equal(report.config.access.api, 'present');
      assert.equal(report.config.model, 'private-http-model-name');
      assert.deepEqual(report.config.sources, [join(home, 'attestkern.json')]);
      assert.equal(report.config.userConfigPresent, true);
      assert.equal(report.storage.verify.ok, true);
      const second = await (await fetch(`${origin}${ROUTE.diagnostics}`, {
        headers: { authorization: `Bearer ${token}` },
      })).json() as ReturnType<DiagnosticsService['generate']>;
      assert.equal(second.config.userConfigPresent, true, 'diagnostic generation does not mutate config');
      assert.equal(existsSync(join(root, 'home', '.attestkern')), false, 'no nested app home is created');
    } finally {
      await harness?.close();
    }
  });

  test('real embedded server marks pending drain timeout failed and still releases ownership', async () => {
    const root = tempDir();
    const workspace = join(root, 'workspace');
    const home = join(root, 'home');
    const pluginsDir = join(root, 'plugins');
    mkdirSync(workspace, { recursive: true });
    mkdirSync(home, { recursive: true });
    mkdirSync(pluginsDir, { recursive: true });
    let harness: Awaited<ReturnType<typeof createAttestKernel>> | undefined;
    try {
      harness = await createAttestKernel({
        workspace, runtimeHome: home, pluginsDir, shutdownBudgetMs: 60,
        transport: { http: { port: 0, token: 'w10-drain-real-token' } },
        modules: [{
          name: 'test.slow-close',
          register() {},
        }],
      });
      const app = harness.app;
      const running = new Promise<void>((resolve) => { setTimeout(resolve, 200); });
      const internal = app as unknown as {
        services: {
          runtime: { runningSessionIds(): readonly string[] };
          closeOperations(): Promise<void>;
        };
      };
      Reflect.set(internal.services.runtime, 'runningSessionIds', () => ['never-finishes']);
      Reflect.set(internal.services, 'closeOperations', async () => { await running; });
      await app.shutdown();
      const report = app.lastDrainReport();
      assert.ok(report !== undefined);
      assert.equal(report.timedOut, true);
      assert.equal(report.budgetMs, 60);
      assert.equal(report.steps.find((step) => step.name === 'settle-operations')?.status, 'timed-out');
      assert.equal(app.lifecycle.current, 'failed');
      assert.equal(app.storage.closed, true);
      assert.equal(app.ownershipStatus().held, false);
      assert.equal(await app.shutdown(), undefined, 'shutdown settlement is idempotent');
      assert.equal(app.storage.closed, true);
    } finally {
      await harness?.close();
    }
  });

  test('service reports only safe summaries and never emits configured credentials', () => {
    const home = tempDir();
    const userConfigPath = join(home, 'attestkern.json');
    const secretKey = 'sk-w10-super-secret-value-123456';
    writeFileSync(userConfigPath, JSON.stringify({
      apiKey: secretKey,
      providerKeys: { customVendor: 'sk-provider-secret-1234567890' },
      model: 'custom-private-model-name',
      approval: 'auto',
      sandbox: 'policy',
    }), 'utf8');
    const config: FileConfig = {
      apiKey: secretKey,
      providerKeys: { customVendor: 'sk-provider-secret-1234567890' },
    };
    const lifecycle = new LifecycleController();
    lifecycle.markStarting();
    lifecycle.registerComponent('storage', () => true);
    lifecycle.markReady();
    const errors = new RecentErrorBuffer();
    errors.record(new Error('cannot open Bearer abcdefghijklmnopqrstuvwxyz'), { traceId: 't'.repeat(32) });
    const service = new DiagnosticsService({
      lifecycle,
      storage: { closed: false, verify: () => ({ ok: true, integrity: ['ok'], foreignKeyViolations: [] }) },
      errors,
      runtimeHome: home,
      config: {
        sources: [userConfigPath],
        userConfigPath,
        autoApprove: true,
        load: () => config,
      },
    });
    const raw = JSON.stringify(service.generate());
    assert.equal(raw.includes(secretKey), false);
    assert.equal(raw.includes('sk-provider-secret-1234567890'), false);
    assert.equal(raw.includes('abcdefghijklmnopqrstuvwxyz'), false);
    assert.equal(raw.includes('rawSessionText'), false);
    const report = JSON.parse(raw) as ReturnType<DiagnosticsService['generate']>;
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.lifecycle.state, 'ready');
    assert.equal(report.components.storage, true);
    assert.equal(report.storage.verify.ok, true);
    assert.equal(report.config.access.api, 'present');
    assert.equal(report.config.access.providers.length, 1);
    assert.equal(report.observability.recentErrors.length, 1);
    assert.equal(report.observability.recentErrors[0]?.traceId, 't'.repeat(32));
    assert.equal(report.observability.otlp, 'disabled');
    assert.ok(report.version.app.length > 0);
    assert.ok(report.version.kernel.length > 0);
  });

  test('standalone material reports missing storage as unhealthy without creating a database', () => {
    const home = tempDir();
    const report = DiagnosticsMaterial.collect({ home, workspace: home });
    assert.equal(report.storage.verify.ok, false);
    assert.equal(report.components.storage, false);
    assert.equal(report.observability.otlp, 'disabled');
    assert.equal(report.metrics?.sessions, 0);
    assert.equal(typeof report.version.app, 'string');
  });
});

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { SessionTraceService } from '../src/apps/server/services/session/SessionTraceService.ts';
import type { SessionEvent, TraceReadResult } from '../src/host/kernel/contracts.ts';

function event(id: string, type: SessionEvent['type'], content = id): SessionEvent {
  return { id, sessionId: 'trace-session', type, timestamp: '2026-12-23T00:00:00.000Z', payload: { content } };
}

function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function kinds(result: TraceReadResult): readonly string[] {
  assert.equal(result.error, undefined, 'loaded session read succeeds');
  return result.entries.map((entry) => entry.kind);
}

test('concurrent cache misses share one read and preserve the newest settled trace projection', async () => {
  const requests: Array<ReturnType<typeof deferred<readonly SessionEvent[]>>> = [];
  let reads = 0;
  const service = new SessionTraceService({
    events: () => { reads += 1; const pending = deferred<readonly SessionEvent[]>(); requests.push(pending); return pending.promise; },
  });
  // Cold-start cohort: both callers see the same content and do not issue duplicate storage reads.
  const warmA = service.load('trace-session');
  const warmB = service.load('trace-session');
  await Promise.resolve();
  assert.equal(reads, 1, 'same-session cold callers share the loader');
  assert.equal(requests.length, 1);
  requests[0]!.resolve([event('old-user', 'user'), event('old-tool', 'tool_call')]);
  assert.deepEqual(await Promise.all([warmA, warmB]), [2, 2]);
  assert.deepEqual(kinds(service.read({ session: 'trace-session' })), ['tool_call', 'user']);
  assert.ok(service.has('trace-session'));

  // A new request while another is settling joins it; a completed read releases the slot for the next refresh.
  const settling = service.load('trace-session');
  const paired = service.load('trace-session');
  await Promise.resolve();
  assert.equal(requests.length, 2, 'settled warm load releases its slot for a subsequent refresh');
  assert.equal(reads, 2);
  requests[1]!.resolve([event('latest-assistant', 'assistant'), event('latest-tool', 'tool_result')]);
  assert.deepEqual(await Promise.all([settling, paired]), [2, 2]);
  assert.deepEqual(kinds(service.read({ session: 'trace-session' })), ['tool_result', 'assistant']);
  const refreshed = service.load('trace-session');
  await Promise.resolve();
  assert.equal(reads, 3, 'a finished refresh is not stuck on the old promise');
  requests[2]!.resolve([event('newest-system', 'system')]);
  assert.equal(await refreshed, 1);
  assert.deepEqual(kinds(service.read({ session: 'trace-session', limit: 10 })), ['system']);
  assert.deepEqual(kinds(service.read({ session: 'trace-session', kind: 'assistant' })), []);
});

test('a failed load is shared by its peers, then a new read retries; an absent session does not populate the cache', async () => {
  const requests: Array<ReturnType<typeof deferred<readonly SessionEvent[]>>> = [];
  let existence = true;
  const failures: string[] = [];
  const service = new SessionTraceService({
    events: () => { const pending = deferred<readonly SessionEvent[]>(); requests.push(pending); return pending.promise; },
    exists: async () => existence,
    logError: (message) => { failures.push(message); },
  });
  const failed = service.load('trace-session');
  const failedPeer = service.load('trace-session');
  await Promise.resolve();
  assert.equal(requests.length, 1);
  requests[0]!.reject(new Error('unavailable read'));
  assert.deepEqual(await Promise.all([failed, failedPeer]), [0, 0]);
  assert.equal(service.has('trace-session'), false);
  assert.equal(failures.length, 1);
  assert.match(service.read({ session: 'trace-session' }).error ?? '', /会话未找到或无 trace/u);
  const retry = service.load('trace-session');
  await Promise.resolve();
  assert.equal(requests.length, 2, 'a rejected read releases the slot');
  requests[1]!.resolve([event('retry-tool', 'tool_call')]);
  assert.equal(await retry, 1);
  assert.deepEqual(kinds(service.read({ session: 'trace-session' })), ['tool_call']);

  existence = false;
  assert.equal(await service.load('nonexistent'), 0);
  assert.equal(service.has('nonexistent'), false);
  assert.equal(service.read({ session: 'nonexistent' }).count, 0);
});

test('independent sessions keep their own reads and completed loads respect the bounded cache capacity', async () => {
  const requests = new Map<string, ReturnType<typeof deferred<readonly SessionEvent[]>>>();
  let calls = 0;
  const service = new SessionTraceService({
    events: (id) => {
      calls += 1;
      const pending = deferred<readonly SessionEvent[]>();
      requests.set(id, pending);
      return pending.promise;
    },
  });
  const first = service.load('one');
  const second = service.load('two');
  await Promise.resolve();
  assert.equal(calls, 2, 'different sessions do not coalesce');
  requests.get('two')!.resolve([event('two-event', 'assistant')]);
  assert.equal(await second, 1);
  assert.equal(service.has('one'), false);
  assert.equal(service.has('two'), true);
  requests.get('one')!.resolve([event('one-event', 'user')]);
  assert.equal(await first, 1);
  assert.deepEqual(kinds(service.read({ session: 'two' })), ['assistant']);
  assert.deepEqual(kinds(service.read({ session: 'one' })), ['user']);

  // Fill and evict in completion order, with a retained session outside the initial pair.
  const retained = service.load('kept');
  await Promise.resolve();
  requests.get('kept')!.resolve([event('kept-event', 'system')]);
  assert.equal(await retained, 1);
  for (let index = 0; index < 16; index += 1) {
    const session = `capacity-${String(index)}`;
    const loading = service.load(session);
    await Promise.resolve();
    requests.get(session)!.resolve([event(`${session}-event`, 'assistant')]);
    assert.equal(await loading, 1);
    // Completion order is two, one, kept, then capacity-0..index; eviction removes the oldest entry.
    assert.equal(service.has('kept'), index < 15, 'cache holds at most sixteen loaded sessions');
    assert.equal(service.has('two'), index < 13, 'the first completed entry is evicted at capacity');
    assert.equal(service.has('one'), index < 14, 'the next oldest entry is evicted one insertion later');
    assert.equal(service.has(session), true);
  }
  assert.equal(service.has('kept'), false, 'the oldest completed entry is evicted first');
  assert.equal(service.has('one'), false);
  assert.equal(service.has('two'), false);
  assert.equal(service.has('capacity-15'), true);
});

import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import {
  cachedEventsOf, invalidateEventsCache, resetEventsCacheForTests,
} from '../src/apps/server/services/session/SessionEventsCache.ts';
import type { SessionEvent } from '../src/host/kernel/contracts.ts';

function events(...ids: string[]): SessionEvent[] {
  return ids.map((id) => ({
    id, sessionId: 'cache-fixture', type: 'assistant',
    timestamp: '2026-12-23T00:00:00.000Z', payload: { content: id },
  }));
}

function deferred(): { readonly promise: Promise<readonly SessionEvent[]>; resolve(value: readonly SessionEvent[]): void } {
  let resolve!: (value: readonly SessionEvent[]) => void;
  const promise = new Promise<readonly SessionEvent[]>((done) => { resolve = done; });
  return { promise, resolve };
}

afterEach(() => {
  resetEventsCacheForTests();
  vi.useRealTimers();
});

test('single-session invalidation prevents an older in-flight load from repopulating or replacing a newer result', async () => {
  const oldLoad = deferred();
  const freshLoad = deferred();
  const oldRead = cachedEventsOf('session', () => oldLoad.promise);
  const neighborLoad = deferred();
  const neighborRead = cachedEventsOf('neighbor', () => neighborLoad.promise);
  neighborLoad.resolve(events('untouched'));
  assert.deepEqual((await neighborRead).map((event) => event.id), ['untouched']);
  const callsBefore = vi.fn(() => Promise.resolve(events('must not load')));
  await cacheOtherSessions();
  invalidateEventsCache('session');
  const freshRead = cachedEventsOf('session', () => freshLoad.promise);
  freshLoad.resolve(events('new'));
  oldLoad.resolve(events('old'));
  assert.deepEqual((await freshRead).map((event) => event.id), ['new']);
  assert.deepEqual((await oldRead).map((event) => event.id), ['old'], 'the old caller receives its own snapshot');
  const cached = await cachedEventsOf('session', callsBefore);
  assert.equal(callsBefore.mock.calls.length, 0, 'fresh cached value is used');
  assert.deepEqual(cached.map((event) => event.id), ['new']);
  assert.equal(Object.isFrozen(cached), true);
  assert.deepEqual((await cachedEventsOf('neighbor', () => Promise.resolve(events('unused')))).map((event) => event.id), ['untouched']);
  invalidateEventsCache('session');
  assert.deepEqual((await cachedEventsOf('session', () => Promise.resolve(events('after')))).map((event) => event.id), ['after']);
});

test('global invalidation fences every in-flight load while unaffected cached sessions still survive single invalidation', async () => {
  const oldLoad = deferred();
  const oldRead = cachedEventsOf('s', () => oldLoad.promise);
  invalidateEventsCache();
  const freshRead = cachedEventsOf('s', () => Promise.resolve(events('rewound')));
  assert.deepEqual((await freshRead).map((event) => event.id), ['rewound']);
  oldLoad.resolve(events('stale'));
  assert.deepEqual((await oldRead).map((event) => event.id), ['stale']);
  assert.deepEqual((await cachedEventsOf('s', () => Promise.resolve(events('unexpected')))).map((event) => event.id), ['rewound']);
});

async function cacheOtherSessions(): Promise<void> {
  for (let index = 0; index < 2; index += 1) {
    await cachedEventsOf(`neighbor-${String(index)}`, () => Promise.resolve(events(`n${String(index)}`)));
  }
}

test('concurrent misses share one frozen read, failures are retryable and successful entries support LRU order and TTL', async () => {
  vi.useFakeTimers();
  const first = deferred();
  const shared = vi.fn(() => first.promise);
  const reads = [cachedEventsOf('shared', shared), cachedEventsOf('shared', shared), cachedEventsOf('shared', shared)];
  await Promise.resolve();
  assert.equal(shared.mock.calls.length, 1);
  first.resolve(events('one'));
  const resolved = await Promise.all(reads);
  for (const value of resolved) {
    assert.equal(value, resolved[0], 'same settled array is shared');
    assert.equal(Object.isFrozen(value), true);
    assert.deepEqual(value.map((event) => event.id), ['one']);
  }
  assert.equal(shared.mock.calls.length, 1);
  vi.advanceTimersByTime(29_999);
  await cachedEventsOf('shared', shared);
  assert.equal(shared.mock.calls.length, 1);
  vi.advanceTimersByTime(1);
  await cachedEventsOf('shared', () => Promise.resolve(events('refreshed')));
  assert.equal(shared.mock.calls.length, 1);
  assert.equal((await cachedEventsOf('shared', shared))[0]?.id, 'refreshed');

  let calls = 0;
  const broken = cachedEventsOf('failure', async () => { calls += 1; throw new Error('cannot load'); });
  await assert.rejects(broken, /cannot load/);
  assert.deepEqual((await cachedEventsOf('failure', async () => { calls += 1; return events('recovered'); })).map((event) => event.id), ['recovered']);
  assert.equal(calls, 2);

  for (const name of ['a', 'b', 'c', 'd']) await cachedEventsOf(name, () => Promise.resolve(events(name)));
  vi.advanceTimersByTime(1500);
  await cachedEventsOf('a', () => Promise.resolve(events('should not load')));
  await cachedEventsOf('e', () => Promise.resolve(events('e')));
  vi.advanceTimersByTime(29_000);
  let reloads = 0;
  const reloaded = async () => { reloads += 1; return events('b'); };
  assert.equal((await cachedEventsOf('b', reloaded))[0]?.id, 'b');
  assert.equal(reloads, 1, 'recently hit a remains resident; least recently used b is evicted');
});

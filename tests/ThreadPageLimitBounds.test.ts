import assert from 'node:assert/strict';
import { test } from 'vitest';
import { RuntimeConfig } from '../src/apps/config/RuntimeConfig.ts';
import { TurnOrchestration } from '../src/apps/server/core/TurnOrchestration.ts';
import { ThreadPage } from '../src/apps/server/services/session/ThreadPage.ts';
import { resetEventsCacheForTests } from '../src/apps/server/services/session/SessionEventsCache.ts';
import type { SessionEvent } from '../src/host/kernel/contracts.ts';
import type { ServerServices } from '../src/apps/server/core/ServerServices.ts';

function eventsOf(count: number): SessionEvent[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `e${String(index)}`, sessionId: 'thread-page', type: 'user', timestamp: '2026-12-23T00:00:00.000Z',
    payload: { content: `message ${String(index)}` },
  } as SessionEvent));
}

function orchestrationOf(events: readonly SessionEvent[]): TurnOrchestration {
  return new TurnOrchestration({
    runtime: { agent: () => ({ eventsOf: async () => events }) },
  } as unknown as ServerServices);
}

test('ThreadPage normalizes positive fractional and invalid numeric limits to bounded pages', () => {
  const events = eventsOf(ThreadPage.MAX_LIMIT + 5);
  for (const limit of [0.25, 0.5, 0.9, 1.1, 1.9, 2.9]) {
    const expectedSize = Math.max(1, Math.floor(limit));
    const page = ThreadPage.slice(events, limit);
    assert.equal(page.items.length, expectedSize, `limit=${String(limit)}`);
    assert.equal(page.items.at(-1)?.id, events.at(-1)?.id);
    assert.equal(page.oldestId, events.at(-expectedSize)?.id);
    assert.equal(page.hasMore, true);
    assert.ok(page.items.length >= 1 && page.items.length <= ThreadPage.MAX_LIMIT);
  }
  const tooMany = [
    ThreadPage.MAX_LIMIT + 0.9,
    ThreadPage.MAX_LIMIT + 50, Number.MAX_VALUE, Number.POSITIVE_INFINITY,
    -0.5, -1, -ThreadPage.MAX_LIMIT, Number.NEGATIVE_INFINITY, Number.NaN,
  ];
  for (const limit of tooMany) {
    const page = ThreadPage.slice(events, limit);
    assert.equal(page.items.length, ThreadPage.MAX_LIMIT, String(limit));
    assert.equal(page.oldestId, events.at(-ThreadPage.MAX_LIMIT)?.id);
    assert.equal(page.items.at(-1)?.id, events.at(-1)?.id);
    assert.equal(page.hasMore, true);
    assert.ok(page.items.length <= ThreadPage.MAX_LIMIT && page.items.length > 0);
  }
});

test('ThreadPage keeps valid pages, explicit unpaged calls and cursor pagination intact', () => {
  const events = eventsOf(25);
  for (const limit of [undefined, 0, -0]) {
    const page = ThreadPage.slice(events, limit);
    assert.deepEqual(page.items, events);
    assert.equal(page.hasMore, false);
    assert.equal(page.oldestId, 'e0');
  }
  for (const [limit, expectedSize] of [
    [1, 1], [3, 3], [1.9, 1], [2.9, 2], [10, 10], [100.9, 25], [500, 25],
    [ThreadPage.MAX_LIMIT - 0.1, 25],
  ] as const) {
    const page = ThreadPage.slice(events, limit);
    assert.equal(page.items.length, expectedSize);
    assert.equal(page.items[0]?.id, `e${String(25 - expectedSize)}`);
    assert.equal(page.items.at(-1)?.id, 'e24');
    assert.equal(page.hasMore, expectedSize < 25);
  }
  const cursor = ThreadPage.slice(events, 4, 'e10');
  assert.deepEqual(cursor.items.map((event) => event.id), ['e6', 'e7', 'e8', 'e9']);
  assert.equal(cursor.hasMore, true);
  assert.equal(cursor.oldestId, 'e6');
  assert.deepEqual(ThreadPage.slice(events, 4, 'e0').items, []);
  assert.equal(ThreadPage.slice(events, 4, 'e0').hasMore, false);
  assert.deepEqual(ThreadPage.slice(events, 4, 'missing'), { items: [], hasMore: false, error: 'unknown_before' });
});

test('TurnOrchestration returns bounded tail pages for fractional, NaN and out-of-range numeric limits', async () => {
  const events = eventsOf(1200);
  const invalid = [Number.NaN, -1, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
  for (const rawLimit of invalid) {
    resetEventsCacheForTests();
    const raw = await orchestrationOf(events).getThread({ threadId: 't', limit: rawLimit }) as {
      items: readonly SessionEvent[]; hasMore: boolean; oldestId?: string;
    };
    const expectedSize = RuntimeConfig.server.defaultPageLimit;
    assert.equal(expectedSize, 500, 'RPC invalid numeric limits keep the configured default page');
    assert.equal(raw.items.length, expectedSize, `limit=${String(rawLimit)}`);
    assert.equal(raw.items.at(-1)?.id, 'e1199');
    assert.equal(raw.oldestId, events.at(-expectedSize)?.id);
    assert.equal(raw.hasMore, true);
  }
  for (const rawLimit of [ThreadPage.MAX_LIMIT + 0.9, Number.MAX_VALUE]) {
    resetEventsCacheForTests();
    const raw = await orchestrationOf(events).getThread({ threadId: 'large', limit: rawLimit }) as {
      items: readonly SessionEvent[]; hasMore: boolean; oldestId?: string;
    };
    assert.equal(raw.items.length, ThreadPage.MAX_LIMIT, `limit=${String(rawLimit)}`);
    assert.equal(raw.items.at(-1)?.id, 'e1199');
    assert.equal(raw.oldestId, 'e200');
    assert.equal(raw.hasMore, true);
  }
  for (const [rawLimit, expectedSize] of [[0.1, 1], [1.9, 1], [2.9, 2], [3, 3]] as const) {
    resetEventsCacheForTests();
    const raw = await orchestrationOf(events).getThread({ threadId: `frac-${String(rawLimit)}`, limit: rawLimit }) as {
      items: readonly SessionEvent[]; hasMore: boolean; oldestId?: string;
    };
    assert.equal(raw.items.length, expectedSize);
    assert.equal(raw.items.at(-1)?.id, 'e1199');
    assert.equal(raw.oldestId, events.at(-expectedSize)?.id);
    assert.equal(raw.hasMore, true);
  }
  assert.equal(RuntimeConfig.server.defaultPageLimit, 500, 'RPC default page size remains 500');
  const before = await orchestrationOf(events).getThread({ threadId: 'cursor', limit: 5, before: 'e50' }) as {
    items: readonly SessionEvent[]; hasMore: boolean;
  };
  assert.deepEqual(before.items.map((event) => event.id), ['e45', 'e46', 'e47', 'e48', 'e49']);
  assert.equal(before.hasMore, true);
});

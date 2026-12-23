import assert from 'node:assert/strict';
import { test } from 'vitest';
import { SessionContentSearch } from '../src/apps/server/services/session/SessionContentSearch.ts';
import type { SessionEvent } from '../src/host/kernel/contracts.ts';

function searchOfContent(content: string): SessionContentSearch {
  return new SessionContentSearch({
    sessions: async () => [{ sessionId: 's1', label: 'Unicode session', updatedAt: '2026-12-23T00:00:00.000Z' }],
    eventsOf: async () => [{
      id: 'e1', type: 'user', sessionId: 's1', timestamp: '2026-12-23T00:00:00.000Z',
      payload: { content },
    } as SessionEvent],
  });
}

test('casefold expansions before an ASCII match keep the snippet around the original hit', async () => {
  const prefix = 'İ'.repeat(40) + 'needle';
  const settled = await searchOfContent(prefix).searchOf('NEEDLE');
  const hit = settled.hits[0]!;
  assert.equal(hit.matchCount, 1);
  assert.ok(hit.snippet.includes('needle'), `original text at match must be excerpted, got ${JSON.stringify(hit.snippet)}`);
  assert.ok(hit.snippet.includes('İ'), 'nearby original prefix characters are preserved');
  assert.ok(hit.snippet.endsWith('needle'), 'right edge covers the original matched word');
  assert.equal(hit.matches[0]?.excerpt, hit.snippet);
  const shortPrefix = await searchOfContent('İ'.repeat(20) + 'needle tail').searchOf('needle');
  assert.equal(shortPrefix.hits[0]?.snippet, 'İ'.repeat(20) + 'needle tail',
    'when the whole original fits the window, no bogus ellipsis is added');
});

test('a query containing an expanding character is excerpted around its original match', async () => {
  const content = 'z'.repeat(40) + 'İ' + 'q'.repeat(80);
  const result = await searchOfContent(content).searchOf('i\u0307');
  const hit = result.hits[0]!;
  assert.equal(hit.matchCount, 1);
  assert.ok(hit.snippet.includes('İ'), 'the original base character is visible in the snippet');
  assert.equal(hit.snippet.includes('i\u0307'), false, 'the snippet is sliced from the original, not the lowercased copy');
  assert.equal(hit.snippet.startsWith('…'), true, 'there is clipped text to the left of the match');
  assert.ok(hit.snippet.includes('q'), 'text after the match remains visible');
  assert.ok(hit.snippet.length <= 2 + 60 + 1, 'excerpt stays bounded by the original match length');
});

test('non-expanding Unicode casefolds and astral characters still map back to valid original offsets', async () => {
  for (const [content, query] of [
    ['ΟΣ NEEDLE', 'needle'],
    ['𐐀𐐀 needle 𐐀', 'NEEDLE'],
    ['prefix ΟΣ Greek final sigma', 'ος'],
  ] as const) {
    const hit = (await searchOfContent(content).searchOf(query)).hits[0]!;
    assert.equal(hit.matchCount, 1, `${query} in ${content}`);
    assert.equal(hit.snippet, content, 'short original text within the excerpt window is returned whole');
  }
  for (const [content, expectedAt] of [
    ['ΟΣ NEEDLE', 'NEEDLE'],
    ['𐐀𐐀 needle 𐐀', 'needle'],
    ['prefix ΟΣ Greek final sigma', 'ΟΣ'],
  ] as const) {
    const hit = (await searchOfContent(content).searchOf(expectedAt.toLowerCase())).hits[0]!;
    assert.ok(hit.snippet.includes(expectedAt), `${expectedAt} original spelling should appear in ${JSON.stringify(hit.snippet)}`);
  }
});

test('multiple matches count every event and keep the earliest original excerpt', async () => {
  const first = 'İ'.repeat(35) + 'needle-one';
  const events: SessionEvent[] = [
    { id: 'e1', type: 'user', sessionId: 's1', timestamp: '2026-12-23T00:00:00.000Z', payload: { content: first } } as SessionEvent,
    { id: 'e2', type: 'assistant', sessionId: 's1', timestamp: '2026-12-23T00:00:00.000Z', payload: { content: 'second NEEDLE-tail' } } as SessionEvent,
  ];
  const svc = new SessionContentSearch({
    sessions: async () => [{ sessionId: 's1', label: 'unicode', updatedAt: '2026-12-23T00:00:00.000Z' }],
    eventsOf: async () => events,
  });
  const result = await svc.searchOf('needle');
  assert.equal(result.hits.length, 1);
  assert.equal(result.hits[0]?.matchCount, 2);
  assert.equal(result.hits[0]?.matches.length, 2);
  assert.ok(result.hits[0]?.snippet.includes('needle-one'));
  assert.ok(result.hits[0]?.matches[0]?.excerpt.includes('needle-one'));
  assert.ok(result.hits[0]?.matches[1]?.excerpt.includes('NEEDLE-tail'));
});

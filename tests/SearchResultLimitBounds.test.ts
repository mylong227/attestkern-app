import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { RuntimeConfig } from '../src/apps/config/RuntimeConfig.ts';
import { SEARCH_CONTENT_MAX_HITS } from '../src/apps/server/services/AppLimits.ts';
import { WorkspaceContentSearch } from '../src/apps/server/services/WorkspaceContentSearch.ts';
import { WorkspaceSearchService } from '../src/apps/server/services/WorkspaceSearchService.ts';
import { SessionContentSearch } from '../src/apps/server/services/session/SessionContentSearch.ts';
import type { SessionEvent } from '../src/host/kernel/contracts.ts';

test('workspace content search returns no more than its configured bound for invalid or oversized limits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-search-content-limit-'));
  try {
    const count = SEARCH_CONTENT_MAX_HITS + 5;
    for (let i = 0; i < count; i += 1) {
      writeFileSync(join(dir, `match-${String(i).padStart(3, '0')}.txt`), `needle ${String(i)}\n`, 'utf8');
    }
    const search = new WorkspaceContentSearch({ workspaceRoot: () => dir });
    const cases: Array<[string, number | undefined, number]> = [
      ['omitted', undefined, SEARCH_CONTENT_MAX_HITS],
      ['NaN', Number.NaN, SEARCH_CONTENT_MAX_HITS],
      ['Infinity', Number.POSITIVE_INFINITY, SEARCH_CONTENT_MAX_HITS],
      ['oversized', SEARCH_CONTENT_MAX_HITS + 80, SEARCH_CONTENT_MAX_HITS],
      ['fractional', 2.9, 2],
      ['zero', 0, 1],
      ['negative', -4, 1],
      ['negative infinity', Number.NEGATIVE_INFINITY, 1],
      ['below bound', SEARCH_CONTENT_MAX_HITS - 1, SEARCH_CONTENT_MAX_HITS - 1],
    ];
    for (const [label, limit, expected] of cases) {
      const result = await search.search('needle', limit);
      assert.equal(result.hits.length, expected, label);
      assert.equal(result.truncated, true, label);
      assert.equal(new Set(result.hits.map((hit) => hit.id)).size, expected, label);
      assert.ok(result.hits.every((hit) => hit.kind === 'content' && hit.matchCount === 1), label);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('workspace search normalizes one bounded integer limit before every output source', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-search-all-limit-'));
  try {
    const maxHits = RuntimeConfig.server.searchMaxHits;
    const count = maxHits + 5;
    for (let i = 0; i < count; i += 1) {
      writeFileSync(join(dir, `needle-${String(i).padStart(3, '0')}.txt`), 'needle\n', 'utf8');
    }
    const contentSearch = new WorkspaceContentSearch({ workspaceRoot: () => dir });
    const observed: number[] = [];
    const sessions = Array.from({ length: count }, (_, i) => ({
      sessionId: `s-${String(i)}`,
      label: `needle chat ${String(i)}`,
      updatedAt: new Date(Date.UTC(2026, 11, 22, 0, 0, i)).toISOString(),
    }));
    const search = new WorkspaceSearchService({
      workspaceRoot: () => dir,
      chats: async () => sessions,
      content: async (_query, limit) => {
        observed.push(limit);
        return { hits: [], truncated: false };
      },
      contentsScan: (query, limit) => {
        observed.push(limit);
        return contentSearch.search(query, limit);
      },
    });
    const cases: Array<[string, number | undefined, number]> = [
      ['omitted', undefined, maxHits],
      ['NaN', Number.NaN, maxHits],
      ['Infinity', Number.POSITIVE_INFINITY, maxHits],
      ['oversized', maxHits * 100, maxHits],
      ['fractional', 1.9, 1],
      ['zero', 0, 1],
      ['negative', -1, 1],
    ];
    for (const [label, limit, expected] of cases) {
      observed.length = 0;
      const result = await search.search('needle', limit);
      assert.deepEqual(observed, [expected, expected], `${label}: both content scans receive the same finite integer`);
      assert.equal(result.files.length, expected, `${label}: file hits`);
      assert.equal(result.chats.length, expected, `${label}: chat hits`);
      assert.equal(result.contents.length, expected, `${label}: workspace content hits`);
      for (const value of [...observed, result.files.length, result.chats.length, result.contents.length]) {
        assert.equal(Number.isFinite(value) && Number.isInteger(value), true, label);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('session content search clamps non-finite and fractional limits without returning an empty result', async () => {
  const sessions = Array.from({ length: 25 }, (_, i) => ({
    sessionId: `s-${String(i)}`,
    label: `session ${String(i)}`,
    updatedAt: new Date(Date.UTC(2026, 11, 22, 0, 0, i)).toISOString(),
  }));
  const search = new SessionContentSearch({
    sessions: async () => sessions,
    eventsOf: async (sessionId) => [{
      id: `event-${sessionId}`,
      type: 'user',
      sessionId,
      timestamp: '2026-12-22T00:00:00.000Z',
      payload: { content: 'needle in the session' },
    } as SessionEvent],
  });
  const cases: Array<[string, number | undefined, number]> = [
    ['omitted', undefined, 8],
    ['NaN', Number.NaN, 8],
    ['Infinity', Number.POSITIVE_INFINITY, 20],
    ['oversized', Number.MAX_SAFE_INTEGER, 20],
    ['fractional', 2.9, 2],
    ['zero', 0, 1],
    ['negative', -1, 1],
    ['negative infinity', Number.NEGATIVE_INFINITY, 1],
  ];
  for (const [label, limit, expected] of cases) {
    const result = await search.searchOf('needle', limit);
    assert.equal(result.hits.length, expected, label);
    assert.equal(result.truncated, true, label);
    assert.equal(new Set(result.hits.map((hit) => hit.sessionId)).size, expected, label);
    assert.ok(result.hits.every((hit) => hit.matchCount === 1 && hit.snippet.includes('needle')), label);
  }
});

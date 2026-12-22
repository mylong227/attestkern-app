import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { SessionRanking } from '../src/apps/server/services/session/SessionRanking.ts';
import { SessionSidecars } from '../src/apps/server/services/session/SessionSidecars.ts';

test('sidecar title reads reject arrays and non-objects instead of treating indexes as session IDs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-sidecars-titles-'));
  try {
    const sidecars = new SessionSidecars(() => dir);
    const file = join(dir, 'sessions.meta.json');
    const rawCases = [
      JSON.stringify(['sentinel-title-a', 'sentinel-title-b']),
      JSON.stringify(['only-entry']),
      JSON.stringify([7, null, true, {}, []]),
      JSON.stringify('sentinel-title-string'),
      JSON.stringify(7), JSON.stringify(null), JSON.stringify(true), '',
      '{"s1":"unterminated-sentinel',
    ];
    for (const raw of rawCases) {
      writeFileSync(file, raw, 'utf8');
      assert.deepEqual(sidecars.readTitles(), {}, raw);
      assert.equal(readFileSync(file, 'utf8'), raw, 'reads preserve malformed sidecar bytes');
    }
    const valid = JSON.stringify({ rev: 4, s1: 'first title', s2: ' second title ', bad: 7, nested: { title: 'ignored' }, nil: null });
    writeFileSync(file, valid, 'utf8');
    assert.deepEqual(sidecars.readTitles(), { s1: 'first title', s2: ' second title ' });
    assert.equal(readFileSync(file, 'utf8'), valid, 'reads preserve the stored revision and unknown fields');
    // A valid write still increments the stored revision and persists readable entries, including zero-like IDs as strings.
    sidecars.writeTitles({ s1: 'updated', '0': 'numeric id label' });
    assert.deepEqual(sidecars.readTitles(), { s1: 'updated', '0': 'numeric id label' });
    assert.equal((JSON.parse(readFileSync(file, 'utf8')) as { rev: number }).rev, 5);
    // Malformed input can be recovered by a normal owner mutation; no raw array fields leak into the new map.
    writeFileSync(file, JSON.stringify(['invalid-shape', 'another']), 'utf8');
    sidecars.writeTitles({ s3: 'repaired title' });
    assert.deepEqual(new SessionSidecars(() => dir).readTitles(), { s3: 'repaired title' });
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('sidecar order reads ignore array-shaped rank tables while preserving legacy v1 arrays and valid v2 ranks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-sidecars-order-'));
  try {
    const sidecars = new SessionSidecars(() => dir);
    const file = join(dir, 'sessions.order.json');
    for (const rank of [['alpha', 'beta'], [4, 9], [null, true, {}]]) {
      const raw = JSON.stringify({ v: 2, rev: 7, at: 100, rank });
      writeFileSync(file, raw, 'utf8');
      assert.deepEqual(sidecars.readOrderDoc(), { rank: {}, at: 100 }, JSON.stringify(rank));
      assert.deepEqual(SessionRanking.parse(JSON.parse(raw)), { rank: {}, at: 100 });
      assert.equal(readFileSync(file, 'utf8'), raw, 'malformed rank table stays intact as evidence');
    }
    const mixedRank = JSON.stringify({ v: 2, at: 125, rank: { a: 2, b: 0, badString: '0', badNull: null, badInfinite: 1e309 } });
    writeFileSync(file, mixedRank, 'utf8');
    assert.deepEqual(sidecars.readOrderDoc(), { rank: { a: 2, b: 0 }, at: 125 });
    // Legacy v1 positional arrays stay accepted, with non-string IDs skipped.
    for (const [raw, expected] of [
      [JSON.stringify(['first', 'second']), { rank: { first: 0, second: 1 }, at: 0 }],
      [JSON.stringify(['one', 7, null, 'two']), { rank: { one: 0, two: 3 }, at: 0 }],
    ] as const) {
      writeFileSync(file, raw, 'utf8');
      assert.deepEqual(sidecars.readOrderDoc(), expected);
    }
    // Missing, corrupt and non-ranking JSON remain empty order documents.
    for (const raw of ['', '{"broken']) {
      writeFileSync(file, raw, 'utf8');
      assert.deepEqual(sidecars.readOrderDoc(), { rank: {}, at: 0 }, raw);
      assert.equal(readFileSync(file, 'utf8'), raw);
    }
    for (const value of [{ rev: 3 }, [], 7, null, undefined]) {
      assert.deepEqual(SessionRanking.parse(value), { rank: {}, at: 0 });
    }
    const validDoc = { rank: { first: 0, second: 3 }, at: 250 };
    sidecars.writeOrderDoc(validDoc);
    assert.deepEqual(sidecars.readOrderDoc(), validDoc);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')) as unknown, { v: 2, rev: 1, at: 250, rank: validDoc.rank });
    const densified = SessionRanking.densify(['second', 'first'], validDoc, 300);
    assert.deepEqual(densified, { rank: { second: 0, first: 1 }, at: 300 });
    assert.deepEqual(SessionRanking.parse(densified), { rank: { second: 0, first: 1 }, at: 300 });
    assert.deepEqual(SessionRanking.densify(['second'], { rank: {}, at: 0 }, 50), { rank: { second: 0 }, at: 50 });
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

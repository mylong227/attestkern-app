import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { RuntimeLogWriter, type RuntimeLogFields } from '../src/apps/server/services/observability/RuntimeLogWriter.ts';

test('invalid or throwing clock returns a dropped write instead of escaping or writing an unsafe timestamp', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-runtime-log-bad-clock-'));
  try {
    let now = Number.NaN;
    let throwing = false;
    const writer = new RuntimeLogWriter({
      directory: dir,
      now: () => {
        if (throwing) throw new Error('injected clock failure');
        return now;
      },
    });
    const invalidTimes = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 8_640_000_000_000_001];
    for (const invalid of invalidTimes) {
      now = invalid;
      assert.doesNotThrow(() => writer.log('error', 'invalid-clock'));
      assert.deepEqual(writer.log('error', 'invalid-clock'), { written: false, rotated: false, reason: 'write-failed' }, String(invalid));
    }
    throwing = true;
    assert.deepEqual(writer.log('error', 'throwing-clock'), { written: false, rotated: false, reason: 'write-failed' });
    assert.equal(writer.stats.droppedWrites, invalidTimes.length * 2 + 1);
    assert.equal(writer.stats.rotations, 0);
    assert.equal(existsSync(writer.activePath), false, 'rejected writes must not create an active log');

    throwing = false;
    now = Date.parse('2026-12-22T12:00:00.000Z');
    assert.deepEqual(writer.log('info', 'valid-clock', { ok: true }), { written: true, rotated: false });
    assert.equal(writer.stats.droppedWrites, invalidTimes.length * 2 + 1, 'normal writes do not change the dropped count');
    const raw = readFileSync(writer.activePath, 'utf8');
    assert.equal(raw.trim().split('\n').length, 1);
    const saved = JSON.parse(raw.trim()) as Record<string, unknown>;
    assert.equal(saved.event, 'valid-clock');
    assert.equal(saved.ts, '2026-12-22T12:00:00.000Z');
    assert.equal(saved.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('hostile log fields are contained at the write boundary without leaking error text or poisoning later writes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-runtime-log-hostile-fields-'));
  try {
    const writer = new RuntimeLogWriter({ directory: dir });
    const secret = 'hostile-field-secret-should-not-escape';
    const hostile: unknown[] = [
      Object.defineProperty({}, 'safe', { enumerable: true, get(): never { throw new Error(secret); } }),
      new Proxy({}, { ownKeys(): never { throw new Error(secret); } }),
      { detail: { toString(): never { throw new Error(secret); } } },
    ];
    for (const fields of hostile) {
      let result: unknown;
      assert.doesNotThrow(() => {
        result = writer.log('warn', 'hostile-fields', fields as RuntimeLogFields);
      });
      assert.deepEqual(result, { written: false, rotated: false, reason: 'write-failed' });
      assert.equal(JSON.stringify(result).includes(secret), false);
    }
    // Valid sibling fields do not bypass the getter failure on the same record.
    const partial = Object.defineProperty({ safe: 'visible' }, 'bad', {
      enumerable: true,
      get(): never { throw new Error(secret); },
    });
    assert.deepEqual(writer.log('info', 'partial', partial), { written: false, rotated: false, reason: 'write-failed' });
    assert.equal(writer.stats.droppedWrites, hostile.length + 1);
    assert.equal(writer.stats.rotations, 0);
    assert.equal(existsSync(writer.activePath), false);

    assert.deepEqual(writer.log('info', 'fallback', { detail: 'after hostile fields', count: 2 }), { written: true, rotated: false });
    assert.equal(writer.stats.droppedWrites, hostile.length + 1);
    const raw = readFileSync(writer.activePath, 'utf8');
    assert.equal(raw.includes(secret), false);
    assert.equal(raw.trim().split('\n').length, 1);
    const saved = JSON.parse(raw.trim()) as Record<string, unknown>;
    assert.equal(saved.event, 'fallback');
    assert.equal(saved.detail, 'after hostile fields');
    assert.equal(saved.count, 2);
    assert.equal(saved.safe, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

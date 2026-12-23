import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { CompactionStateCodec } from '../src/host/kernel/context.ts';
import { JsonlStorage as KernelJsonlStorage } from '../src/host/kernel/adapters-misc.ts';
import { AppendOnlyEventLog, SessionRecorder } from '../src/host/kernel/core.ts';
import type { SessionEvent } from '../src/host/kernel/contracts.ts';
import { ContextCompactionService } from '../src/apps/server/services/context/ContextCompactionService.ts';

function history(seqs: readonly (number | undefined)[], id = 'sess_compact_seq'): SessionEvent[] {
  return seqs.map((seq, index) => ({
    id: `evt_${index}`, sessionId: id, type: index % 2 === 0 ? 'user' : 'assistant',
    timestamp: new Date(1_700_000_000_000 + index * 1000).toISOString(),
    ...(seq === undefined ? {} : { seq }),
    payload: { content: (index % 2 === 0 ? '用户目标与约束说明，保留每一步事实。' : '已完成一部分实现并等待校验结果。').repeat(65) },
  }));
}

function serviceFor(events: () => Promise<readonly SessionEvent[]>, save: (id: string, next: readonly SessionEvent[]) => Promise<void>) {
  let held = false;
  const service = new ContextCompactionService({
    events, save, tryAcquire: () => { held = true; return true; }, release: () => { held = false; },
    fragments: () => [], tools: () => [], windowTokens: () => 128_000, maxTokens: 10, keepRecent: 1,
  });
  return { service, isHeld: () => held };
}

test('manual compaction writes the next safe persisted sequence after numbered histories', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-compaction-seq-'));
  try {
    const storage = new KernelJsonlStorage(dir);
    const fixtures: readonly (readonly [string, readonly (number | undefined)[]])[] = [
      ['normal-seq', [1, 2, 3, 4]],
      ['zero-seq', [0, 1, 2, 3]],
      ['mixed-legacy-seq', [undefined, undefined, 2, 3]],
    ];
    for (const [id, seqs] of fixtures) {
      const original = history(seqs, id);
      await storage.save(id, original);
      const { service, isHeld } = serviceFor(async () => original, (key, next) => storage.save(key, next));
      const outcome = await service.compactOf(id);
      assert.equal(outcome.ok, true, id);
      if (!outcome.ok) continue;
      assert.equal(isHeld(), false, id);
      const saved = await storage.load(id);
      assert.equal(saved.length, original.length + 1, id);
      assert.equal(outcome.eventCount, saved.length, id);
      const marker = saved.at(-1)!;
      assert.ok(marker.id.startsWith('evt_'), id);
      assert.equal(marker.seq, Math.max(...seqs.filter((seq): seq is number => seq !== undefined)) + 1, id);
      assert.equal(marker.type, 'system', id);
      assert.deepEqual(saved.slice(0, -1), original, id);
      const decoded = CompactionStateCodec.decode((marker.payload as { content: string }).content);
      assert.equal(decoded?.compactedUpTo, outcome.compactedUpTo, id);
      assert.equal(decoded?.summary, outcome.summary, id);
      const reopened = await new KernelJsonlStorage(dir).load(id);
      assert.deepEqual(reopened, saved, id);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('legacy unnumbered histories keep the cursor unnumbered and a real recorder can continue storing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-compaction-legacy-'));
  try {
    const storage = new KernelJsonlStorage(dir);
    const id = 'legacy-unnumbered';
    const original = history([undefined, undefined, undefined, undefined], id);
    await storage.save(id, original);
    const outcome = await serviceFor(async () => original, (key, next) => storage.save(key, next)).service.compactOf(id);
    assert.equal(outcome.ok, true);
    const saved = await storage.load(id);
    assert.equal(Object.hasOwn(saved.at(-1)!, 'seq'), false, 'legacy history should not receive a fabricated duplicate sequence');
    const log = new AppendOnlyEventLog();
    log.hydrate(saved);
    const recorder = new SessionRecorder(log, { name: 'test-sequence-continuation', emit: () => undefined }, id);
    const next = recorder.user('legacy continuation');
    assert.equal(next.seq, saved.length + 1);
    await storage.save(id, log.all());
    const reloaded = await new KernelJsonlStorage(dir).load(id);
    assert.equal(reloaded.length, saved.length + 1);
    assert.equal(reloaded.at(-1)?.id, next.id);
    assert.equal(reloaded.at(-1)?.seq, next.seq);
    assert.equal(reloaded.filter((event) => event.seq === 1).length, 0, 'no older legacy record shares the new sequence');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('invalid numeric sequences and exhausted safe range fail before saving a cursor', async () => {
  const original = history([1, 2, 3, 4]);
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-compaction-no-write-'));
  try {
    const storage = new KernelJsonlStorage(dir);
    const id = 'sess_invalid_seq';
    const baseline = history([1, 2, 3, 4], id);
    await storage.save(id, baseline);
    const before = readFileSync(join(dir, `${id}.jsonl`), 'utf8');
    for (const invalid of [2.5, -1, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, Number.MAX_VALUE, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, '4' as unknown as number]) {
      let saves = 0;
      const events = original.map((event, index) => index === original.length - 1 ? { ...event, seq: invalid } : event);
      const { service, isHeld } = serviceFor(async () => events, async (key, next) => { saves += 1; await storage.save(key, next); });
      const outcome = await service.compactOf(id);
      assert.deepEqual({ ok: outcome.ok, ...(outcome.ok ? {} : { code: outcome.code }) }, { ok: false, code: 'compaction_failed' }, String(invalid));
      if (!outcome.ok) assert.match(outcome.message, /序号/u);
      assert.equal(saves, 0, String(invalid));
      assert.equal(isHeld(), false, String(invalid));
      assert.equal(readFileSync(join(dir, `${id}.jsonl`), 'utf8'), before, `stored evidence unchanged for ${String(invalid)}`);
      assert.deepEqual(await storage.load(id), baseline, `existing events remain readable for ${String(invalid)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

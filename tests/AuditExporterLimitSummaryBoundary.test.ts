import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AuditExporter } from '../src/apps/server/services/AuditExporter.ts';
import { AuditSink, type AuditEvent } from '../src/apps/server/services/AuditSink.ts';
import type { AuditFormat } from '../src/apps/server/services/AuditExporter.ts';

function eventOf(seq: number, type: string, overrides: Partial<AuditEvent> = {}): AuditEvent {
  return {
    type, seq, ts: `2026-12-23T00:00:${String(seq).padStart(2, '0')}.000Z`,
    sessionId: seq % 2 === 0 ? 'session-b' : 'session-a',
    actor: seq % 2 === 0 ? 'actor-b' : 'actor-a',
    detail: { tool: `tool-${String(seq)}` }, ...overrides,
  };
}

test('compliance counts preserve own numeric totals for prototype-named audit event types', () => {
  const names = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'normal'];
  const events = names.flatMap((type, index) => [
    eventOf(index * 2 + 1, type),
    ...(type === 'normal' ? [eventOf(index * 2 + 2, type)] : []),
  ]);
  const report = new AuditExporter().buildComplianceReport(events, {});
  assert.equal(report.summary.total, events.length);
  const counts = report.summary.byType;
  assert.equal(Object.getPrototypeOf(counts), Object.prototype);
  assert.deepEqual(Object.keys(counts), names);
  for (const name of names) {
    assert.equal(Object.hasOwn(counts, name), true, name);
    const descriptor = Object.getOwnPropertyDescriptor(counts, name);
    assert.equal(descriptor?.enumerable, true, name);
    assert.equal(descriptor?.value, name === 'normal' ? 2 : 1, name);
    assert.equal(typeof descriptor?.value, 'number', name);
  }
  assert.deepEqual(report.events, events);
  const expectedHash = crypto.createHash('sha256').update(JSON.stringify(events)).digest('hex');
  assert.equal(report.summary.integrityHash, expectedHash);
  assert.equal(report.summary.firstEvent, events[0]?.ts);
  assert.equal(report.summary.lastEvent, events.at(-1)?.ts);
  assert.deepEqual(report.summary.actors, ['actor-a', 'actor-b']);
  const roundtrip = JSON.parse(new AuditExporter().formatCompliance(report)) as {
    summary: { byType: Record<string, number> };
  };
  assert.deepEqual(roundtrip.summary.byType, Object.fromEntries(names.map((name) => [name, name === 'normal' ? 2 : 1])));
  assert.equal(Object.hasOwn(roundtrip.summary.byType, '__proto__'), true);
  assert.equal(new AuditExporter().buildComplianceReport([], {}).summary.total, 0);
  assert.deepEqual(new AuditExporter().buildComplianceReport([], {}).summary.byType, {});
});

test('positive fractional audit limits return at least the latest event while filters remain intact', () => {
  const exporter = new AuditExporter();
  const events = Array.from({ length: 9 }, (_, index) => eventOf(index + 1, index % 2 === 0 ? 'tool_call' : 'decision'));
  for (const [limit, expectedSeq] of [
    [0.01, [9]], [0.1, [9]], [0.5, [9]], [0.9, [9]], [1, [9]], [1.1, [9]], [2, [8, 9]], [2.9, [8, 9]], [3, [7, 8, 9]],
  ] as const) {
    assert.deepEqual(exporter.queryAudit(events, { limit }).map((event) => event.seq), expectedSeq, String(limit));
    assert.deepEqual(AuditExporter.queryAudit(events, { limit }).map((event) => event.seq), expectedSeq, String(limit));
  }
  for (const limit of [undefined, 0, -0, -1, -Infinity, Infinity, Number.NaN, Number.MAX_VALUE]) {
    const result = exporter.queryAudit(events, { limit });
    assert.deepEqual(result.map((event) => event.seq), events.map((event) => event.seq), String(limit));
  }
  const filtered = events.filter((event) => event.type === 'decision');
  for (const limit of [undefined, 0.9, 1.9, 2.9, 3.9, 20]) {
    const query = { type: 'decision', session: 'session-b', actor: 'actor-b', ...(limit !== undefined ? { limit } : {}) };
    const result = exporter.queryAudit(events, query);
    assert.equal(result.every((event) => event.type === 'decision' && event.sessionId === 'session-b' && event.actor === 'actor-b'), true);
    assert.deepEqual(result.map((event) => event.seq), filtered.slice(-(limit === undefined ? filtered.length : Math.max(1, Math.floor(limit)))).map((event) => event.seq));
  }
  const ranged = exporter.queryAudit(events, { since: events[2]?.ts, until: events[6]?.ts, limit: 2.9 });
  assert.deepEqual(ranged.map((event) => event.seq), [6, 7]);
  const full = exporter.buildComplianceReport(events, { limit: 2.9 });
  assert.equal(full.events.length, 2);
  assert.equal(full.summary.total, 2);
  assert.deepEqual(full.summary.byType, { decision: 1, tool_call: 1 });
  for (const format of ['json', 'csv', 'table'] as const satisfies readonly AuditFormat[]) {
    const exported = exporter.exportAudit(events, { type: 'decision', limit: 2.9 }, format);
    if (format === 'json') {
      const exportedEvents = JSON.parse(exported) as AuditEvent[];
      assert.deepEqual(exportedEvents.map((event) => event.seq), [6, 8], format);
    } else {
      const rows = exported.trimEnd().split('\n');
      assert.equal(rows.length, 3, `${format}: header and the two latest matching events`);
    }
  }
});

test('audit limits and summary counts stay isolated after reopening a persisted hash-chained log', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-audit-exporter-'));
  const hmacKey = crypto.randomBytes(32).toString('hex');
  try {
    const sink = new AuditSink({ dir, hmacKey });
    const types = ['__proto__', 'constructor', '__proto__', 'toString', 'normal', 'tool_call', 'decision'];
    for (const [index, type] of types.entries()) {
      sink.record({ type, ts: `2026-12-23T00:00:0${String(index)}.000Z`, sessionId: 'session-a', actor: 'actor-a' });
    }
    sink.close();
    const reopened = new AuditSink({ dir, hmacKey });
    try {
      const events = reopened.read();
      assert.equal(events.length, types.length);
      const chain = reopened.verify();
      assert.equal(chain.ok, true);
      const exporter = new AuditExporter();
      const report = exporter.buildComplianceReport(events, {});
      assert.equal(report.summary.total, 7);
      assert.equal(Object.getPrototypeOf(report.summary.byType), Object.prototype);
      assert.equal(Object.hasOwn(report.summary.byType, '__proto__'), true);
      assert.equal(report.summary.byType['__proto__'], 2);
      assert.equal(report.summary.byType['constructor'], 1);
      assert.equal(report.summary.byType['toString'], 1);
      assert.equal(report.summary.byType['normal'], 1);
      assert.equal(report.summary.byType['tool_call'], 1);
      assert.equal(report.summary.byType['decision'], 1);
      assert.deepEqual(exporter.queryAudit(events, { limit: 0.5 }).map((event) => event.seq), [7]);
      assert.deepEqual(exporter.queryAudit(events, { limit: 2.9, type: 'decision' }).map((event) => event.seq), [7]);
      assert.deepEqual(exporter.queryAudit(events, { limit: 2.9 }).map((event) => event.seq), [6, 7]);
      assert.deepEqual(exporter.queryAudit(events, { type: '__proto__', limit: 2.9 }).map((event) => event.seq), [1, 3]);
      assert.deepEqual(exporter.queryAudit(events, { type: 'normal', limit: 1 }).map((event) => event.seq), [5]);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

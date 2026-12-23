import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AuditExporter } from '../src/apps/server/services/AuditExporter.ts';
import { AuditSink, type AuditEvent } from '../src/apps/server/services/AuditSink.ts';

const columns = ['ts', 'type', 'sessionId', 'actor'] as const;

function eventOf(seq: number, overrides: Partial<AuditEvent> = {}): AuditEvent {
  return {
    seq, type: 'auth.login', ts: `2026-12-23T00:00:${String(seq).padStart(2, '0')}.000Z`,
    sessionId: 'session', actor: 'Alice', detail: { marker: `detail-${String(seq)}` }, ...overrides,
  };
}

/** Minimal RFC 4180 CSV parser with embedded line breaks kept inside quoted cells. */
function parseCsv(text: string): string[][] {
  assert.ok(text.endsWith('\n'), 'the output ends with an LF record terminator');
  const source = text.slice(0, -1);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') {
      assert.equal(cell, '', 'opening quote must begin a field');
      quoted = true;
    } else if (char === ',') {
      row.push(cell); cell = '';
    } else if (char === '\n') {
      row.push(cell); rows.push(row); row = []; cell = '';
    } else {
      assert.notEqual(char, '\r', 'bare carriage returns cannot occur outside quoted cells');
      cell += char;
    }
  }
  assert.equal(quoted, false, 'all quoted cells are closed');
  row.push(cell);
  rows.push(row);
  assert.equal(rows.every((record) => record.length === columns.length), true, 'every record has four fields');
  assert.equal(rows.some((record) => record.some((field) => field === '')), false, 'no empty trailing record');
  return rows;
}

test('audit CSV keeps bare, CRLF, LF, comma, quote and tab values in their original field and record', () => {
  const actors = [
    'ret\rurn', 'two\r\ngrams', 'one\nline', 'Smith, John', 'double"quote', 'combo\r",\n',
    'tab\tperson', 'trailing\r', '\rleading', 'normal',
  ];
  const events = actors.map((actor, index) => eventOf(index + 1, { actor }));
  const exporter = new AuditExporter();
  const csv = exporter.exportAudit(events, {}, 'csv');
  const rows = parseCsv(csv);
  assert.deepEqual(rows[0], [...columns]);
  assert.equal(rows.length, events.length + 1, 'embedded line breaks do not create extra records');
  assert.deepEqual(rows.slice(1), events.map(({ ts, type, sessionId, actor }) => [ts, type, sessionId, actor]));
  assert.match(csv, /,"ret\rurn"\n/u, 'carriage returns stay inside a quoted field');
  assert.match(csv, /,"two\r\ngrams"\n/u);
  assert.match(csv, /,"double""quote"\n/u);
  assert.equal(csv.includes('detail-1'), false, 'format remains the four documented audit columns');

  // Retain line endings and JSON/TSV values; only the CSV quoting decision changes.
  const described = JSON.stringify(events);
  assert.equal(exporter.formatAudit(events, 'json'), JSON.stringify(events, null, 2));
  assert.equal(exporter.formatAudit(events.slice(0, 1), 'table'), 'ts\ttype\tsessionId\tactor\n2026-12-23T00:00:01.000Z\tauth.login\tsession\tret\rurn\n');
  assert.equal(described.includes('detail-10'), true);
});

test('live audit events exported through filters and the persisted read path preserve CR-containing fields', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-csv-cr-'));
  try {
    const first = new AuditSink({ dir: root });
    const events = [
      eventOf(1, { actor: 'keep\rfirst', type: 'auth.login', sessionId: 'selected' }),
      eventOf(2, { actor: 'drop, me', type: 'tool_call', sessionId: 'other' }),
      eventOf(3, { actor: 'keep second\r\nnewline', type: 'auth.login', sessionId: 'selected' }),
    ];
    for (const row of events) first.record({ type: row.type, ts: row.ts, sessionId: row.sessionId, actor: row.actor });
    first.close();
    const reopened = new AuditSink({ dir: root });
    try {
      const recorded = reopened.read();
      const exported = new AuditExporter().exportAudit(recorded, { type: 'auth.login', session: 'selected' }, 'csv');
      const rows = parseCsv(exported);
      assert.deepEqual(rows[0], [...columns]);
      assert.deepEqual(rows.slice(1), [
        ['2026-12-23T00:00:01.000Z', 'auth.login', 'selected', 'keep\rfirst'],
        ['2026-12-23T00:00:03.000Z', 'auth.login', 'selected', 'keep second\r\nnewline'],
      ]);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

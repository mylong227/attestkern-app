import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';
import { AuditChain } from '../src/apps/audit/AuditChain.ts';
import { AuditReportBuilder } from '../src/apps/audit/AuditReportBuilder.ts';
import { AuditReportStore } from '../src/apps/audit/AuditReportStore.ts';
import { AuditReportVerifier } from '../src/apps/audit/AuditReportVerifier.ts';
import { AuditTool } from '../src/apps/audit/AuditTool.ts';
import type { AuditLoadedSource, AuditReport } from '../src/apps/audit/AuditTypes.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

function realReport(): AuditReport {
  const source = {
    path: 'session.jsonl',
    sha256: 'a'.repeat(64),
    result: {
      format: 'attestkern',
      sessionId: 's-audit-shape',
      workspace: '/work',
      model: null,
      startedAt: '2026-12-22T00:00:00.000Z',
      endedAt: '2026-12-22T00:00:01.000Z',
      records: [{ ts: '2026-12-22T00:00:00.000Z', kind: 'user', title: 'user', text: 'hello' }],
      tokens: null,
      unrecognized: 0,
    },
  } as unknown as AuditLoadedSource;
  return new AuditReportBuilder().build(source, { generatorVersion: 'test' });
}

test('audit verifier returns one malformed verdict for decoded reports with invalid containers or non-canonical records', () => {
  const verifier = new AuditReportVerifier();
  const base = {
    schema: 'attestkern.audit.report/v1',
    integrity: { algorithm: 'sha256', genesis: AuditChain.GENESIS, head: AuditChain.GENESIS, count: 0 },
    summary: { total: 0 },
    source: { path: 'session.jsonl', workspace: '/work' },
    records: [],
  };
  const cases: Array<[string, unknown]> = [
    ['null root', null],
    ['array root', []],
    ['scalar root', 7],
    ['null integrity', { ...base, integrity: null }],
    ['array integrity', { ...base, integrity: [] }],
    ['scalar integrity', { ...base, integrity: 'sha256' }],
    ['missing records', { schema: base.schema, integrity: base.integrity, summary: base.summary, source: base.source }],
    ['object records', { ...base, records: {} }],
    ['string records', { ...base, records: '[]' }],
    ['null summary', { ...base, summary: null }],
    ['array summary', { ...base, summary: [] }],
    ['missing summary', { ...base, summary: undefined }],
    ['null source', { ...base, source: null }],
    ['array source', { ...base, source: [] }],
    ['null coverage', { ...base, coverage: null }],
    ['array coverage', { ...base, coverage: [] }],
    ['null redaction', { ...base, redaction: null }],
    ['scalar redaction', { ...base, redaction: 'off' }],
  ];
  for (const count of [1, 2]) {
    const records = [{ prev: AuditChain.GENESIS, hash: 'x', record: { seq: 1, text: 'hi' } }];
    cases.push([`null entry ${count}`, { ...base, integrity: { ...base.integrity, count }, summary: { total: count }, records: records.map(() => null) }]);
    cases.push([`scalar entry ${count}`, { ...base, integrity: { ...base.integrity, count }, summary: { total: count }, records: records.map(() => 7) }]);
    cases.push([`array entry ${count}`, { ...base, integrity: { ...base.integrity, count }, summary: { total: count }, records: records.map(() => []) }]);
    cases.push([`null record ${count}`, { ...base, integrity: { ...base.integrity, count }, summary: { total: count }, records: records.map(() => ({ prev: AuditChain.GENESIS, hash: 'x', record: null })) }]);
    cases.push([`missing record ${count}`, { ...base, integrity: { ...base.integrity, count }, summary: { total: count }, records: records.map(() => ({ prev: AuditChain.GENESIS, hash: 'x' })) }]);
  }
  // JSON.parse can yield Infinity from 1e309; canonical serialization must fail closed as malformed, not throw.
  cases.push(['non-finite nested record', {
    ...base,
    integrity: { ...base.integrity, head: 'x', count: 1 },
    summary: { total: 1 },
    records: [{ prev: AuditChain.GENESIS, hash: 'x', record: { seq: 1, text: 'hi', score: Infinity } }],
  }]);
  cases.push(['undefined record payload', {
    ...base,
    integrity: { ...base.integrity, head: 'x', count: 1 },
    summary: { total: 1 },
    records: [{ prev: AuditChain.GENESIS, hash: 'x', record: undefined }],
  }]);
  for (const [label, value] of cases) {
    assert.deepEqual(verifier.verify(value as AuditReport), { ok: false, brokenAt: null, reason: 'malformed' }, label);
    assert.deepEqual(verifier.verifyFile(value as AuditReport, '<html></html>', 'html'), { ok: false, brokenAt: null, reason: 'malformed' }, label);
  }
  const valid = realReport();
  assert.deepEqual(verifier.verify(valid), { ok: true, brokenAt: null, reason: null });
  assert.deepEqual(verifier.verifyFile(valid, '{}', 'json'), { ok: true, brokenAt: null, reason: null });
  assert.deepEqual(verifier.verify({ ...valid, schema: 'unknown' } as unknown as AuditReport), { ok: false, brokenAt: null, reason: 'schema' });
  assert.deepEqual(verifier.verify({ ...valid, summary: { ...valid.summary, total: -1 } } as AuditReport), { ok: false, brokenAt: null, reason: 'summary' });
  assert.deepEqual(verifier.verify({ ...valid, coverage: { ...valid.coverage!, recognized: -1 } } as AuditReport), { ok: false, brokenAt: null, reason: 'coverage' });
  assert.deepEqual(verifier.verify({ ...valid, redaction: { mode: 'paths', rules: [], hits: -1 } } as AuditReport), { ok: false, brokenAt: null, reason: 'redaction' });
  const badRecord = { ...valid, records: valid.records.map((entry) => ({ ...entry, record: { ...entry.record, text: 'tampered' } })) };
  assert.deepEqual(verifier.verify(badRecord), { ok: false, brokenAt: 0, reason: 'hash' });
});

test('audit verify command returns stable structured and human failure for malformed decoded reports without rewriting bytes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-audit-shape-'));
  try {
    const marker = 'audit-shape-secret-marker';
    const base = {
      schema: 'attestkern.audit.report/v1',
      integrity: { algorithm: 'sha256', genesis: AuditChain.GENESIS, head: AuditChain.GENESIS, count: 0 },
      summary: { total: 0 },
      source: { path: 'session.jsonl', workspace: '/work' },
      records: [],
      secret: marker,
    };
    const samples: readonly [string, unknown][] = [
      ['null-integrity', { ...base, integrity: null }],
      ['null-summary', { ...base, summary: null }],
      ['null-record', { ...base, integrity: { ...base.integrity, count: 1 }, summary: { total: 1 }, records: [null] }],
      ['null-source', { ...base, source: null }],
    ];
    const chunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array): boolean => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stdout.write);
    const tool = new AuditTool();
    for (const [name, value] of samples) {
      const file = join(dir, `${name}.json`);
      const raw = JSON.stringify(value);
      writeFileSync(file, raw, 'utf8');
      chunks.length = 0;
      assert.equal(tool.verify([file], true), 1, `${name}: JSON verify should fail with code 1`);
      const rows = JSON.parse(chunks.join('')) as Array<Record<string, unknown>>;
      assert.equal(rows.length, 1, name);
      assert.equal(rows[0]!.path, file, name);
      assert.equal(rows[0]!.ok, false, name);
      assert.equal(rows[0]!.brokenAt, null, name);
      assert.equal(rows[0]!.reason, 'malformed', name);
      assert.equal(typeof rows[0]!.records, 'number', name);
      assert.equal(typeof rows[0]!.head, 'string', name);
      assert.equal(chunks.join('').includes(marker), false, `${name}: JSON output should not echo unrelated secret field`);
      assert.equal(readFileSync(file, 'utf8'), raw, `${name}: failed verification must leave original bytes`);
      chunks.length = 0;
      assert.equal(tool.verify([file], false), 1, `${name}: human verify should also fail with code 1`);
      const output = chunks.join('');
      assert.match(output, /— 报告字段：malformed/u, name);
      assert.equal(output.includes(marker), false, `${name}: human output should not echo unrelated secret field`);
      assert.equal(readFileSync(file, 'utf8'), raw, `${name}: human verification must leave original bytes`);
    }
    // A genuine report still verifies through the same command and receives no malformed reason.
    const report = realReport();
    const file = join(dir, 'valid.json');
    new AuditReportStore().write(report, 'json', file);
    const raw = readFileSync(file, 'utf8');
    chunks.length = 0;
    assert.equal(tool.verify([file], true), 0);
    const rows = JSON.parse(chunks.join('')) as Array<Record<string, unknown>>;
    assert.equal(rows[0]!.ok, true);
    assert.equal(rows[0]!.reason, null);
    assert.equal(rows[0]!.records, 1);
    assert.equal(rows[0]!.head, report.integrity.head);
    assert.equal(readFileSync(file, 'utf8'), raw);
    // Missing top-level containers already fail at the report reader with its fixed diagnostic.
    const missing = join(dir, 'missing-records.json');
    const missingRaw = JSON.stringify({ ...base, records: undefined });
    writeFileSync(missing, missingRaw, 'utf8');
    assert.throws(
      () => tool.verify([missing], true),
      (error: unknown) => error instanceof Error && error.message === `${missing} 的审计载荷缺少 records / integrity 字段`,
    );
    assert.equal(readFileSync(missing, 'utf8'), missingRaw);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

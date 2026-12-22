import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AuditReportBuilder } from '../src/apps/audit/AuditReportBuilder.ts';
import { AuditReportStore } from '../src/apps/audit/AuditReportStore.ts';
import { AuditReportVerifier } from '../src/apps/audit/AuditReportVerifier.ts';
import type { AuditLoadedSource, AuditReport } from '../src/apps/audit/AuditTypes.ts';

function makeReport(): AuditReport {
  const source = {
    path: 'session.jsonl', sha256: 'a'.repeat(64),
    result: {
      format: 'attestkern', sessionId: 's-audit-payload', workspace: '/work', model: null,
      startedAt: '2026-12-17T00:00:00.000Z', endedAt: '2026-12-17T00:00:01.000Z',
      records: [{ ts: '2026-12-17T00:00:00.000Z', kind: 'user', title: 'user', text: 'hello' }],
      tokens: null, unrecognized: 0,
    },
  } as unknown as AuditLoadedSource;
  return new AuditReportBuilder().build(source, { generatorVersion: 'test' });
}

test('audit report readers normalize malformed JSON syntax without leaking parser details into diagnostics', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-report-json-'));
  try {
    const marker = 'audit-report-secret-marker';
    const malformed: readonly [string, string][] = [
      ['truncated JSON object', `{"records":[{"text":"${marker}"`],
      ['trailing garbage', `{"records":[],"integrity":{}} ${marker}`],
      ['invalid escape', `{"records":[],"integrity":{"note":"${marker}\\q"}}`],
    ];
    const store = new AuditReportStore();
    const expectedMessage = (path: string): string => `${path} 的审计载荷不是合法 JSON（语法错误；原数据保持不变）`;
    for (const [label, payload] of malformed) {
      // Bare JSON is the parser's own JSON report carrier.
      const file = join(root, 'report.json');
      writeFileSync(file, payload, 'utf8');
      assert.throws(
        () => store.read(file),
        (error: unknown) => {
          assert.ok(error instanceof Error, label);
          assert.equal(error.message, expectedMessage(file), label);
          assert.equal(error.message.includes(marker), false, label);
          assert.equal(/Unexpected|position|column|token|escape|JSON at/iu.test(error.message), false, label);
          return true;
        },
      );
      assert.equal(readFileSync(file, 'utf8'), payload, `${label}: rejected bare JSON keeps exact bytes`);
      // An HTML payload is decoded before it reaches the same parser.
      const carrier = `<script type="application/json" id="oh-audit-payload">${payload}</script>`;
      const virtualPath = 'D:/reports/export.html';
      assert.throws(
        () => store.parse(carrier, virtualPath),
        (error: unknown) => {
          assert.ok(error instanceof Error, label);
          assert.equal(error.message, expectedMessage(virtualPath), label);
          assert.equal(error.message.includes(marker), false, label);
          assert.equal(/Unexpected|position|column|token|escape|JSON at/iu.test(error.message), false, label);
          return true;
        },
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('audit report compatibility keeps real carrier round trips, structural diagnostics, and verification behavior', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-report-compatible-'));
  try {
    const store = new AuditReportStore();
    const verifier = new AuditReportVerifier();
    const report = makeReport();
    for (const [label, format, name] of [
      ['json', 'json', 'report.json'], ['html', 'html', 'report.html'], ['md', 'md', 'report.md'],
    ] as const) {
      const file = join(root, name);
      store.write(report, format, file);
      const original = readFileSync(file, 'utf8');
      const back = store.read(file);
      assert.equal(back.format, format, label);
      // HTML/Markdown carry the render-time artifact digest as part of their embedded report payload.
      const { artifact: _artifact, ...backPayload } = back.report;
      assert.deepEqual(backPayload, report, label);
      if (format === 'json') assert.equal(back.report.artifact, undefined, label);
      else assert.match(String(back.report.artifact?.sha256), /^[0-9a-f]{64}$/u, label);
      assert.equal(verifier.verifyFile(back.report, back.text, back.format).ok, true, label);
      assert.equal(readFileSync(file, 'utf8'), original, `${label}: reads do not rewrite the artifact`);
    }
    // Valid JSON of the wrong report shape stays distinct from a syntax failure and is never treated as verified.
    const shapeMessage = (text: string, path: string): Error => {
      let captured: unknown;
      assert.throws(() => {
        try { store.parse(text, path); } catch (error) { captured = error; throw error; }
      });
      assert.ok(captured instanceof Error);
      return captured;
    };
    // Bare non-object JSON is not recognized as a report carrier; an embedded JSON array still reaches shape validation.
    assert.equal(shapeMessage('[1,2,3]', 'report.json').message.includes('里找不到审计载荷'), true);
    assert.equal(
      shapeMessage('<script type="application/json" id="oh-audit-payload">[1,2,3]</script>', 'embedded.html').message,
      'embedded.html 的审计载荷不是对象',
    );
    assert.equal(shapeMessage('{"records":[]}', 'report.json').message,
      'report.json 的审计载荷缺少 records / integrity 字段');
    assert.equal(shapeMessage('<!doctype html><p>no payload</p>', 'external.html').message.includes('里找不到审计载荷'), true);
    // Decoded report integrity still detects a post-signing mutation inside the hashed record payload.
    const tampered = {
      ...report,
      records: report.records.map((row, index) => index === 0
        ? { ...row, record: { ...row.record, text: 'tampered after signing' } }
        : row),
    };
    const tamperedJson = JSON.stringify(tampered);
    const result = verifier.verify(JSON.parse(tamperedJson) as AuditReport);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'hash');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { AuditHtmlRenderer } from '../src/apps/audit/AuditHtmlRenderer.ts';
import { AuditReportBuilder } from '../src/apps/audit/AuditReportBuilder.ts';
import { AuditReportVerifier } from '../src/apps/audit/AuditReportVerifier.ts';
import { AUDIT_VERIFIER_SCRIPT } from '../src/apps/audit/AuditVerifierScript.ts';
import type { AuditChainVerification, AuditLoadedSource, AuditReport } from '../src/apps/audit/AuditTypes.ts';
import { Jcs } from '../src/host/kernel/util.ts';

function actualReport(): AuditReport {
  const source = {
    path: 'session.jsonl',
    sha256: 'a'.repeat(64),
    result: {
      format: 'attestkern',
      sessionId: 's-embedded-audit',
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

function harness(html: string): {
  readonly payload: string;
  readonly script: string;
  readonly badge: { className: string; textContent: string };
  readonly result: { textContent: string };
  readonly setPayload: (text: string) => void;
} {
  const payloadMatch = /<script type="application\/json" id="oh-audit-payload">([\s\S]*?)<\/script>/u.exec(html);
  assert.ok(payloadMatch?.[1] !== undefined, 'rendered HTML must embed the audit payload');
  const embedded = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)];
  const script = embedded.at(-1)?.[1];
  assert.ok(script !== undefined, 'rendered HTML must embed the verifier script');
  const badge = { className: '', textContent: '' };
  const result = { textContent: '' };
  let onClick: (() => void) | undefined;
  const nodes: Record<string, object> = {
    'oh-audit-payload': { textContent: payloadMatch[1] },
    'oh-verify-state': badge,
    'oh-verify-result': result,
    'oh-verify': { addEventListener: (_type: string, callback: () => void) => { onClick = callback; } },
  };
  const document = { getElementById: (id: string): object | null => nodes[id] ?? null };
  new Function('document', script)(document);
  assert.ok(onClick !== undefined, 'rendered verifier must register its click handler');
  return {
    payload: payloadMatch[1],
    script,
    badge,
    result,
    setPayload: (text: string): void => {
      (nodes['oh-audit-payload'] as { textContent: string }).textContent = text;
      onClick?.();
    },
  };
}

test('rendered HTML verifier badges malformed decoded report shapes fail-closed without throwing or echoing report data', () => {
  const view = harness(new AuditHtmlRenderer().render(actualReport()));
  assert.equal(view.badge.className, 'badge ok');
  assert.equal(view.badge.textContent, '链完整');
  assert.match(view.result.textContent, /^✓ 复核通过：1 条记录/u);
  const base = JSON.parse(view.payload) as Record<string, unknown>;
  const records = base['records'] as Array<Record<string, unknown>>;
  const validRecord = records[0]!;
  const withRecords = (value: unknown): Record<string, unknown> => ({
    ...base, records: value, integrity: { ...(base['integrity'] as Record<string, unknown>), count: 1 }, summary: { total: 1 },
  });
  const marker = 'embedded-audit-secret-marker';
  const cases: Array<[string, string]> = [
    ['null root', 'null'],
    ['array root', '[]'],
    ['string root', `"${marker}"`],
    ['number root', '7'],
    ['boolean root', 'true'],
    ['missing integrity', JSON.stringify({ ...base, integrity: undefined })],
    ['null integrity', JSON.stringify({ ...base, integrity: null })],
    ['array integrity', JSON.stringify({ ...base, integrity: [] })],
    ['scalar integrity', JSON.stringify({ ...base, integrity: marker })],
    ['missing records', JSON.stringify({ ...base, records: undefined })],
    ['object records', JSON.stringify({ ...base, records: {} })],
    ['scalar records', JSON.stringify({ ...base, records: marker })],
    ['null summary', JSON.stringify({ ...base, summary: null })],
    ['array summary', JSON.stringify({ ...base, summary: [] })],
    ['missing summary', JSON.stringify({ ...base, summary: undefined })],
    ['null source', JSON.stringify({ ...base, source: null })],
    ['array source', JSON.stringify({ ...base, source: [marker] })],
    ['null coverage', JSON.stringify({ ...base, coverage: null })],
    ['array coverage', JSON.stringify({ ...base, coverage: [] })],
    ['null redaction', JSON.stringify({ ...base, redaction: null })],
    ['array redaction', JSON.stringify({ ...base, redaction: [marker] })],
    ['null record entry', JSON.stringify(withRecords([null]))],
    ['array record entry', JSON.stringify(withRecords([[]]))],
    ['scalar record entry', JSON.stringify(withRecords([marker]))],
    ['null record payload', JSON.stringify(withRecords([{ ...validRecord, record: null }]))],
    ['array record payload', JSON.stringify(withRecords([{ ...validRecord, record: [marker] }]))],
  ];
  for (const [label, text] of cases) {
    assert.doesNotThrow(() => view.setPayload(text), label);
    assert.equal(view.badge.className, 'badge bad', label);
    assert.equal(view.badge.textContent, '不可信', label);
    assert.equal(view.result.textContent.includes('（malformed）'), true, label);
    assert.equal(view.result.textContent.includes(marker), false, `${label}: DOM verdict must not echo report content`);
    const verdict = new AuditReportVerifier().verify(JSON.parse(text) as AuditReport);
    assert.deepEqual(verdict, { ok: false, brokenAt: null, reason: 'malformed' }, `${label}: matches Node verdict`);
  }
  for (const [label, text, code] of [
    ['bad JSON', `{bad-json-${marker}`, 'bad-json'],
    ['wrong schema', JSON.stringify({ ...base, schema: 'unknown' }), 'schema'],
    ['wrong algorithm', JSON.stringify({ ...base, integrity: { ...(base['integrity'] as Record<string, unknown>), algorithm: 'md5' } }), 'algorithm'],
    ['wrong genesis', JSON.stringify({ ...base, integrity: { ...(base['integrity'] as Record<string, unknown>), genesis: 'x' } }), 'genesis'],
  ] as const) {
    assert.doesNotThrow(() => view.setPayload(text), label);
    assert.equal(view.badge.className, 'badge bad', label);
    assert.equal(view.result.textContent.includes(`（${code}）`), true, label);
    assert.equal(view.result.textContent.includes(marker), false, label);
  }
  // The normal report is unchanged and still verifies after rejected payloads.
  view.setPayload(view.payload);
  assert.equal(view.badge.className, 'badge ok');
  assert.equal(view.badge.textContent, '链完整');
  assert.match(view.result.textContent, /^✓ 复核通过：1 条记录/u);
  // Actual record tampering remains a hash failure (not a shape error).
  const tampered = structuredClone(base);
  const tamperedRecord = (tampered['records'] as Array<{ record: { text: string } }>)[0]!;
  tamperedRecord.record.text = 'tampered after signing';
  view.setPayload(JSON.stringify(tampered));
  assert.equal(view.badge.className, 'badge bad');
  assert.equal(view.result.textContent.includes('（hash）'), true);
  assert.equal(view.result.textContent.includes('（malformed）'), false);
  assert.deepEqual(new AuditReportVerifier().verifyFile(tampered as unknown as AuditReport, '<html></html>', 'html'), {
    ok: false, brokenAt: 0, reason: 'hash',
  });
  // Missing payload and bad syntax preserve their existing distinct DOM outcomes.
  assert.equal(view.script.includes('oh-audit-payload'), true);
  const noPayload = new Function('document', view.script);
  const missingBadge = { className: '', textContent: '' };
  const missingResult = { textContent: '' };
  noPayload({
    getElementById: (id: string): object | null => id === 'oh-audit-payload' ? null
      : id === 'oh-verify-state' ? missingBadge : id === 'oh-verify-result' ? missingResult : null,
  });
  assert.equal(missingBadge.className, 'badge bad');
  assert.equal(missingResult.textContent.includes('（missing-payload）'), true);
});

test('embedded canonicalization and full verification fail closed on nonfinite or overly deep record values', () => {
  const start = AUDIT_VERIFIER_SCRIPT.indexOf('function canon(');
  assert.ok(start > 0);
  let depth = 0;
  let end = start;
  for (let i = start; i < AUDIT_VERIFIER_SCRIPT.length; i += 1) {
    if (AUDIT_VERIFIER_SCRIPT[i] === '{') depth += 1;
    if (AUDIT_VERIFIER_SCRIPT[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  const canon = new Function(`return (${AUDIT_VERIFIER_SCRIPT.slice(start, end)});`)() as (value: unknown) => string;
  const nested = (levels: number): unknown => {
    let value: unknown = null;
    for (let i = 0; i < levels; i += 1) value = { child: value };
    return value;
  };
  assert.equal(canon(nested(64)), Jcs.serialize(nested(64)));
  assert.throws(() => canon(nested(65)));
  assert.throws(() => Jcs.serialize(nested(65)));
  assert.throws(() => canon({ score: Number.POSITIVE_INFINITY }));
  assert.throws(() => canon([undefined]));
  assert.throws(() => canon(undefined));
  // JSON.parse('1e309') is Infinity even though the original input bytes were valid JSON.
  const view = harness(new AuditHtmlRenderer().render(actualReport()));
  const base = JSON.parse(view.payload) as { records: Array<{ record: Record<string, unknown> }> };
  base.records[0]!.record['score'] = null;
  const nonfiniteText = JSON.stringify(base).replace('"score":null', '"score":1e309');
  assert.doesNotThrow(() => view.setPayload(nonfiniteText));
  assert.equal(view.badge.className, 'badge bad');
  assert.equal(view.result.textContent.includes('（malformed）'), true);
  assert.deepEqual(new AuditReportVerifier().verify(JSON.parse(nonfiniteText) as AuditReport), {
    ok: false, brokenAt: null, reason: 'malformed',
  } satisfies AuditChainVerification);
  // Huge depth from JSON input is rejected by both verifiers with a stable verdict.
  const deep = structuredClone(base);
  deep.records[0]!.record['deep'] = nested(65);
  const deepText = JSON.stringify(deep);
  assert.doesNotThrow(() => view.setPayload(deepText));
  assert.equal(view.badge.className, 'badge bad');
  assert.equal(view.result.textContent.includes('（malformed）'), true);
  assert.deepEqual(new AuditReportVerifier().verify(JSON.parse(deepText) as AuditReport), {
    ok: false, brokenAt: null, reason: 'malformed',
  });
  assert.equal(view.script.includes('missing-integrity'), false, 'script no longer emits the obsolete missing-integrity reason');
  assert.equal(readFileSync(new URL('../src/apps/audit/AuditVerifierScript.ts', import.meta.url), 'utf8').includes('Array.isArray(records)'), true);
});

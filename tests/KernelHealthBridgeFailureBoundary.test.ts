import assert from 'node:assert/strict';
import { test } from 'vitest';
import { KernelHealthBridge, type RuntimeHealthProbe } from '../src/apps/server/services/KernelHealthBridge.ts';
import type { ResolvedConfig } from '../src/host/kernel/contracts.ts';

const liveProbe: RuntimeHealthProbe = {
  sandboxName: 'policy',
  semanticRecallActive: false,
  spentUsd: 0,
  limitUsd: 5,
};

function bridgeWith(over: {
  readonly config?: () => ResolvedConfig;
  readonly probe?: () => RuntimeHealthProbe | undefined;
}): KernelHealthBridge {
  return new KernelHealthBridge({
    config: over.config ?? (() => ({ costBudgetUsd: 5 }) as unknown as ResolvedConfig),
    probe: over.probe ?? (() => liveProbe),
    runningSessions: () => ['session-one'],
    pluginNames: () => ['plugin-one'],
  });
}

test('unprintable or throwing probe errors yield redacted bounded section failures without escaping report', () => {
  const secret = 'sk-abcdefghijklmnopqrstuvwx';
  const throwingMessage = new Error('placeholder');
  Object.defineProperty(throwingMessage, 'message', { get() { throw new Error(secret); } });
  const hostileString = { toString() { throw new Error(secret); } };
  const getter = Object.defineProperty({}, 'message', { get() { throw new Error(secret); } });
  const unprintable: Array<[string, unknown]> = [
    ['foreign throwing toString', hostileString],
    ['Error throwing message getter', throwingMessage],
    ['foreign throwing getter', getter],
    ['throwing symbol wrapper', Object(Symbol('probe-failure'))],
  ];
  let selected: unknown = unprintable[0]![1];
  const bridge = bridgeWith({
    probe: () => {
      throw selected;
    },
  });
  for (const [label, thrown] of unprintable) {
    selected = thrown;
    let report: ReturnType<KernelHealthBridge['report']> | undefined;
    assert.doesNotThrow(() => { report = bridge.report(); }, label);
    assert.ok(report !== undefined, label);
    assert.deepEqual(report.sections.map((section) => section.name), ['receipts', 'telemetry', 'budget', 'sessions', 'plugins', 'sandbox', 'context'], label);
    assert.equal(report.summary, 'degraded(budget:HEALTH_SECTION_FAILED,sandbox:HEALTH_SECTION_FAILED,context:HEALTH_SECTION_FAILED)', label);
    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes(secret), false, `${label}: raw throwing text must not escape`);
    assert.equal(serialized.includes('toString boom'), false, label);
    for (const name of ['budget', 'sandbox', 'context']) {
      const section: (typeof report.sections)[number] = report.sections.find((item) => item.name === name)!;
      assert.equal(section.status, 'degraded', label);
      assert.equal(section.problems.length, 1, label);
      assert.equal(section.problems[0]?.code, 'HEALTH_SECTION_FAILED', label);
      assert.equal(section.problems[0]?.detail.startsWith(`${name}: `), true, label);
      assert.equal(section.problems[0]?.detail.length <= 320 + name.length + 2, true, label);
    }
    for (const name of ['sessions', 'plugins']) {
      assert.equal(report.sections.find((item) => item.name === name)?.status, 'ok', label);
    }
  }
});

test('probe error diagnostics strip credentials, control characters and excess detail while preserving useful context', () => {
  const secret = 'sk-abcdefghijklmnopqrstuvwx';
  const bearer = 'abcdefghijklmnopqrstuvwx';
  const throwingMessage = new Error('placeholder');
  Object.defineProperty(throwingMessage, 'message', { get() { throw new Error(secret); } });
  for (const thrown of [
    `Authorization: Bearer ${bearer} apiKey=${secret}\nreadiness probe timed out`,
    'line1\r\nline2\u0000\u0007timeout',
    'x'.repeat(600) + ` apiKey=${secret}`,
    throwingMessage,
    null,
    Number.NaN,
  ]) {
    const report = bridgeWith({
      probe: () => { throw thrown; },
    }).report();
    for (const section of report.sections.filter((item) => item.problems.length > 0)) {
      const detail = section.problems[0]!.detail;
      assert.equal(detail.includes(secret), false, `${section.name}: API key text leaked`);
      assert.equal(detail.includes(bearer), false, `${section.name}: Bearer token leaked`);
      assert.equal(/[\u0000-\u001f\u007f]/u.test(detail), false, `${section.name}: control characters escaped`);
      assert.equal(detail.length <= 320 + section.name.length + 2, true, `${section.name}: failure summary must stay bounded`);
      assert.equal(detail.startsWith(`${section.name}: `), true, section.name);
    }
    const message = JSON.stringify(report);
    assert.equal(message.includes(secret), false);
    assert.equal(message.includes(bearer), false);
  }
  const withContent = bridgeWith({ probe: () => { throw new Error('apiKey=realtoken timeout   near sandbox start'); } }).report();
  const detail = withContent.sections.find((item) => item.name === 'sandbox')?.problems[0]?.detail ?? '';
  assert.match(detail, /timeout/u);
  assert.equal(detail.includes('realtoken'), false);
  assert.equal(detail.includes('sandbox: '), true);
});

test('valid probe status and budget semantics remain unchanged after a failing section', () => {
  const report = bridgeWith({}).report();
  assert.deepEqual(report.sections.map((section) => [section.name, section.status]), [
    ['receipts', 'absent'],
    ['telemetry', 'absent'],
    ['budget', 'ok'],
    ['sessions', 'ok'],
    ['plugins', 'ok'],
    ['sandbox', 'ok'],
    ['context', 'absent'],
  ]);
  assert.equal(report.summary, 'ok');
  assert.deepEqual(report.sections.find((section) => section.name === 'budget')?.detail, {
    limitUsd: 5, spentUsd: 0, remainingUsd: 5, exceeded: false,
  });
  assert.deepEqual(report.sections.find((section) => section.name === 'sessions')?.detail, { running: ['session-one'] });
  const configFailure = bridgeWith({
    config: () => { throw new Error(`Authorization: Bearer ${'z'.repeat(32)}`); },
  }).report();
  assert.equal(JSON.stringify(configFailure).includes('zzzzzzzzzzzzzzzz'), false);
  assert.equal(configFailure.sections.find((section) => section.name === 'sessions')?.status, 'ok');
});

test('semantic recall enabled and active reports ok while an absent embedding port reports degraded', () => {
  const config = () => ({ semanticRecall: { mode: 'on' } }) as unknown as ResolvedConfig;
  const enabled: RuntimeHealthProbe = { ...liveProbe, semanticRecallActive: true };
  const healthy = bridgeWith({ config, probe: () => enabled }).report();
  assert.equal(healthy.sections.find((section) => section.name === 'context')?.status, 'ok');
  assert.equal(healthy.summary, 'ok');
  const fallback = bridgeWith({ config, probe: () => liveProbe }).report();
  assert.equal(fallback.sections.find((section) => section.name === 'context')?.status, 'degraded');
  assert.equal(fallback.sections.find((section) => section.name === 'context')?.problems[0]?.code, 'SEMANTIC_RECALL_DEGRADED');
  assert.match(fallback.summary, /context:SEMANTIC_RECALL_DEGRADED/u);
});

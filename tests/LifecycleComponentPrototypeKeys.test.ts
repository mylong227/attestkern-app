import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { LifecycleController } from '../src/apps/server/runtime/LifecycleController.ts';
import { RecentErrorBuffer } from '../src/apps/server/services/observability/RecentErrorBuffer.ts';
import { DiagnosticsService } from '../src/apps/server/services/observability/DiagnosticsService.ts';
import { DiagnosticsReportBuilder } from '../src/apps/server/services/observability/DiagnosticsReportBuilder.ts';

const names = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'normal'];

function lifecycleWithFlags(controls: Map<string, () => boolean>): LifecycleController {
  const lifecycle = new LifecycleController();
  lifecycle.markStarting();
  lifecycle.registerComponent('storage', () => true);
  lifecycle.registerComponent('broken', () => { throw new Error('probe cannot expose error details'); });
  for (const name of names) {
    const probe = controls.get(name);
    if (probe !== undefined) lifecycle.registerComponent(name, probe);
  }
  lifecycle.markReady();
  return lifecycle;
}

test('lifecycle snapshot records prototype-named components as own boolean probe results', () => {
  let throwNext = false;
  const controls = new Map<string, () => boolean>([
    ['__proto__', () => !throwNext],
    ['constructor', () => false],
    ['toString', () => true],
    ['hasOwnProperty', () => false],
    ['valueOf', () => true],
    ['normal', () => false],
  ]);
  const lifecycle = lifecycleWithFlags(controls);
  const ready = lifecycle.snapshot();
  assert.equal(ready.readinessComponents.storage, true);
  assert.equal(ready.readinessComponents.broken, false);
  for (const name of names) {
    assert.equal(Object.hasOwn(ready.readinessComponents, name), true, name);
    const descriptor = Object.getOwnPropertyDescriptor(ready.readinessComponents, name);
    assert.equal(descriptor?.value, controls.get(name)?.(), name);
    assert.equal(typeof descriptor?.value, 'boolean', name);
    assert.equal(descriptor?.enumerable, true, name);
  }
  assert.equal(Object.getPrototypeOf(ready.readinessComponents), Object.prototype);
  assert.equal(ready.readinessComponents['__proto__'], true);
  assert.equal(JSON.parse(JSON.stringify(ready.readinessComponents))['__proto__'], true);
  assert.equal(lifecycle.accepting, true);
  assert.equal(Object.hasOwn(Object.prototype, 'broken'), false);
  throwNext = true;
  const failing = lifecycle.snapshot().readinessComponents;
  assert.equal(Object.hasOwn(failing, '__proto__'), true);
  assert.equal(failing['__proto__'], false);
  assert.equal(typeof failing['__proto__'], 'boolean');
  assert.equal(failing.broken, false);
  assert.equal(JSON.stringify(failing).includes('probe cannot expose error details'), false);
  const fresh = new LifecycleController();
  assert.deepEqual(fresh.snapshot().readinessComponents, {});
  assert.equal(Object.hasOwn(fresh.snapshot().readinessComponents, '__proto__'), false);
});

test('diagnostics summaries keep prototype-named readiness flags through raw report and JSON serialization', () => {
  const lifecycle = lifecycleWithFlags(new Map(names.map((name, index) => [name, () => index % 2 === 0])));
  const snapshot = lifecycle.snapshot();
  const report = new DiagnosticsReportBuilder().build({
    lifecycle: snapshot,
    storage: { closed: true, verify: () => ({ ok: true, integrity: [], foreignKeyViolations: [] }) },
    config: {
      sources: [], userConfigPresent: false, projectConfigPresent: false, autoApprove: false, model: 'fixture',
      providerConfigured: false, access: { api: 'missing', providers: [] }, sandbox: 'readonly', policy: {},
    },
    recentErrors: [], errorCount: 0, now: () => Date.UTC(2026, 11, 23),
  });
  const expectedFlags = ['storage', 'broken', ...names];
  for (const flags of [report.components, report.lifecycle.readinessComponents]) {
    assert.deepEqual(Object.keys(flags), expectedFlags);
    assert.equal(Object.getPrototypeOf(flags), Object.prototype);
    for (const name of names) {
      assert.equal(Object.hasOwn(flags, name), true, name);
      assert.equal(flags[name], names.indexOf(name) % 2 === 0, name);
      assert.equal(typeof flags[name], 'boolean', name);
    }
    assert.equal(flags.storage, true);
    assert.equal(flags.broken, false);
  }
  const parsed = JSON.parse(JSON.stringify(report)) as { components: Record<string, unknown>; lifecycle: { readinessComponents: Record<string, unknown> } };
  assert.equal(Object.hasOwn(parsed.components, '__proto__'), true);
  assert.equal(parsed.components['__proto__'], true);
  assert.equal(parsed.components.normal, false);
  assert.equal(parsed.lifecycle.readinessComponents.normal, false);
  assert.equal(parsed.lifecycle.readinessComponents['__proto__'], true);
  assert.equal(JSON.stringify(report).includes('probe cannot expose error details'), false);
});

test('DiagnosticsService collects real lifecycle readiness without prototype loss or probe leakage', () => {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-lifecycle-readiness-'));
  try {
    mkdirSync(join(home, 'logs'));
    const lifecycle = lifecycleWithFlags(new Map(names.map((name, index) => [name, () => index % 2 === 0])));
    const before = lifecycle.snapshot();
    const errors = new RecentErrorBuffer();
    const report = new DiagnosticsService({
      lifecycle, storage: { closed: false, verify: () => ({ ok: true, integrity: [], foreignKeyViolations: [] }) },
      errors, runtimeHome: home,
      config: { sources: [join(home, 'attestkern.json')], userConfigPath: join(home, 'attestkern.json'), autoApprove: false, load: () => ({}) },
      now: () => Date.UTC(2026, 11, 23),
    }).generate();
    assert.deepEqual(Object.keys(report.components), ['storage', 'broken', ...names]);
    assert.equal(Object.hasOwn(report.components, '__proto__'), true);
    assert.equal(Object.getOwnPropertyDescriptor(report.components, '__proto__')?.value, true);
    assert.equal(report.components.constructor, false, 'index 1 probes false');
    assert.equal(report.components.toString, true, 'index 2 probes true');
    assert.equal(report.components.normal, false, 'index 5 probes false');
    assert.deepEqual(report.lifecycle.readinessComponents, before.readinessComponents);
    assert.equal(errors.count, 0);
    assert.equal(lifecycle.accepting, true);
    assert.equal(lifecycle.snapshot().state, 'ready');
    assert.equal(lifecycle.snapshot().changedAt, before.changedAt, 'generating diagnostics must be read-only');
    const raw = JSON.stringify(report);
    assert.equal(raw.includes('probe cannot expose error details'), false);
    assert.equal(JSON.parse(raw).components['__proto__'], true);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

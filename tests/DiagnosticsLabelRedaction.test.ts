import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { LifecycleController } from '../src/apps/server/runtime/LifecycleController.ts';
import { DiagnosticsMaterial } from '../src/apps/server/services/observability/DiagnosticsMaterial.ts';
import { DiagnosticsService } from '../src/apps/server/services/observability/DiagnosticsService.ts';
import { RecentErrorBuffer } from '../src/apps/server/services/observability/RecentErrorBuffer.ts';
import type { FileConfig } from '../src/host/kernel/config.ts';

const apiKeyShape = 'sk-abcdefghijklmnopqrstuvwxyz0123456789';

function serviceReport(file: FileConfig): ReturnType<DiagnosticsService['generate']> {
  const lifecycle = new LifecycleController();
  lifecycle.markStarting();
  lifecycle.registerComponent('storage', () => true);
  lifecycle.markReady();
  return new DiagnosticsService({
    lifecycle,
    storage: {
      closed: false,
      verify: () => ({ ok: true, integrity: [], foreignKeyViolations: [] }),
    },
    errors: new RecentErrorBuffer(),
    logsDirectory: join(tmpdir(), 'attestkern-diagnostics-label-unused'),
    config: {
      sources: [],
      userConfigPath: 'unused-config-path',
      autoApprove: false,
      load: () => file,
    },
  }).generate();
}

test('DiagnosticsService redacts full config labels before truncating them, including vendored credential names', () => {
  const label = 'x'.repeat(75) + ' ' + apiKeyShape;
  const report = serviceReport({
    model: label,
    apiKey: 'placeholder-provider-credential-storage',
    providerKeys: {
      ['vendor-' + apiKeyShape]: 'placeholder-provider-credential-storage',
    },
  });
  const raw = JSON.stringify(report);
  assert.equal(raw.includes(apiKeyShape), false);
  assert.equal(report.config.model.includes('sk-'), false, 'no prefix leaks across the 80-character boundary');
  const providerName = report.config.access.providers[0]?.name ?? '';
  assert.equal(providerName.includes('sk-'), false);
  assert.equal(providerName.includes('abcdefghijklmnopqrstuvwxyz'), false);
  assert.equal(report.config.access.providers[0]?.status, 'present');
  assert.equal(report.config.model.length <= 80, true);
});

test('DiagnosticsMaterial redacts real user-config labels before the 80-character bound', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-diagnostics-label-'));
  try {
    const home = join(root, 'home');
    const workspace = join(root, 'workspace');
    mkdirSync(home);
    mkdirSync(workspace);
    const label = 'x'.repeat(75) + ' ' + apiKeyShape;
    writeFileSync(
      join(home, 'attestkern.json'),
      JSON.stringify({
        model: label,
        apiKey: 'placeholder-provider-credential-storage',
        providerKeys: {
          ['vendor-' + apiKeyShape]: 'placeholder-provider-credential-storage',
        },
      }),
      'utf8',
    );
    const report = DiagnosticsMaterial.collect({ home, workspace });
    const raw = JSON.stringify(report);
    assert.equal(raw.includes(apiKeyShape), false);
    assert.equal(report.config.model.includes('sk-'), false);
    const providerName = report.config.access.providers[0]?.name ?? '';
    assert.equal(providerName.includes('sk-'), false);
    assert.equal(providerName.includes('abcdefghijklmnopqrstuvwxyz'), false);
    assert.equal(report.config.access.providers[0]?.status, 'present');
    assert.equal(report.config.model.length <= 80, true);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('ordinary diagnostic labels retain readable text and the existing output boundary', () => {
  const normal = 'provider/model-name_v2.5:latest';
  const longPlain = 'ordinary-model-name'.repeat(7);
  const root = mkdtempSync(join(tmpdir(), 'attestkern-diagnostics-label-plain-'));
  try {
    const materialReport = (): ReturnType<typeof DiagnosticsMaterial.collect> => {
      const home = join(root, 'home');
      const workspace = join(root, 'workspace');
      mkdirSync(home, { recursive: true });
      mkdirSync(workspace, { recursive: true });
      writeFileSync(join(home, 'attestkern.json'), JSON.stringify({ model: normal }), 'utf8');
      return DiagnosticsMaterial.collect({ home, workspace });
    };
    assert.equal(serviceReport({ model: normal }).config.model, normal);
    assert.equal(materialReport().config.model, normal);
    assert.equal(serviceReport({ model: longPlain }).config.model, longPlain.slice(0, 80));
    assert.equal(serviceReport({ model: longPlain }).config.model.length, 80);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

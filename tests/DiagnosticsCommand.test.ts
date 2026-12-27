import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test, vi } from 'vitest';
import { ENV } from '@attestkern/app-contracts';
import { DiagnosticsCommand } from '../src/apps/cli/DiagnosticsCommand.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-diagnostics-cli-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env[ENV.storageFailure];
  for (const dir of dirs.splice(0)) rmRfSync(dir);
});

const captureRun = (args: readonly string[]): { code: number; stdout: string; stderr: string } => {
  let stdout = '';
  let stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write);
  const code = new DiagnosticsCommand().run(args);
  return { code, stdout, stderr };
};

describe('W10 diagnostics CLI --out', () => {
  test('writes redacted JSON atomically to a new nested path and keeps stdout free of report data', () => {
    const dir = tempDir();
    const home = join(dir, 'home');
    const workspace = join(dir, 'workspace');
    mkdirSync(home, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const secret = 'sk-cli-diagnostics-secret-123456789';
    writeFileSync(join(home, 'attestkern.json'), JSON.stringify({ apiKey: secret, model: 'private-model' }), 'utf8');
    const out = join(dir, 'nested', 'report.json');
    const result = captureRun(['--home', home, '--workspace', workspace, '--out', out]);
    assert.equal(result.code, 0);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout.includes(secret), false);
    assert.deepEqual(JSON.parse(result.stdout), { ok: true, out });
    const body = readFileSync(out, 'utf8');
    assert.equal(body.includes(secret), false);
    const report = JSON.parse(body) as { schemaVersion: number; config: { access: { api: string } } };
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.config.access.api, 'present');
  });

  test('defaults to stdout JSON and rejects blank or missing --out values without writing', () => {
    const dir = tempDir();
    const home = join(dir, 'home');
    mkdirSync(home, { recursive: true });
    const plain = captureRun(['--home', home, '--workspace', home]);
    assert.equal(plain.code, 0);
    const report = JSON.parse(plain.stdout) as { schemaVersion: number; storage: { verify: { ok: boolean } } };
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.storage.verify.ok, false);
    const blank = captureRun(['--out', '   ', '--home', home]);
    assert.equal(blank.code, 1);
    assert.equal(blank.stdout, '');
    assert.match(blank.stderr, /validation_failed/u);
    const missing = captureRun(['--home', home, '--out']);
    assert.equal(missing.code, 1);
    assert.equal(missing.stdout, '');
    assert.match(missing.stderr, /validation_failed/u);
  });

  test('fails closed on a storage write failure and preserves the previous report', () => {
    const dir = tempDir();
    const home = join(dir, 'home');
    const out = join(dir, 'report.json');
    mkdirSync(home, { recursive: true });
    writeFileSync(out, 'previous-report', 'utf8');
    process.env[ENV.storageFailure] = 'before_rename';
    const result = captureRun(['--home', home, '--out', out]);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /aborted/u);
    assert.equal(readFileSync(out, 'utf8'), 'previous-report');
  });
});

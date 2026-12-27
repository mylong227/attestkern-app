import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test, vi } from 'vitest';
import { DiagnosticsCommand } from '../src/apps/cli/DiagnosticsCommand.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

const roots: string[] = [];
const tempRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-otlp-export-'));
  roots.push(root);
  return root;
};

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmRfSync(root);
});

async function captureAsync(args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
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
  const code = await new DiagnosticsCommand().runWithOtlp(args);
  return { code, stdout, stderr };
}

async function collector(respond: (body: string, path: string) => { status: number; body?: string }) {
  const requests: Array<{ method: string; path: string; headers: Record<string, string | string[] | undefined>; body: string }> = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body });
      const reply = respond(body, req.url ?? '');
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(reply.body ?? '{"partialSuccess":{}}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  return { origin: `http://127.0.0.1:${String(address.port)}`, requests, server };
}

describe('W10 optional OTLP diagnostics export', () => {
  test('explicit --otlp-endpoint posts a redacted OTLP JSON log to real loopback HTTP and keeps the local package', async () => {
    const root = tempRoot();
    const home = join(root, 'home');
    const workspace = join(root, 'workspace');
    mkdirSync(home, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const secret = 'sk-otlp-export-secret-1234567890';
    writeFileSync(join(home, 'attestkern.json'), JSON.stringify({ apiKey: secret, model: 'private-model' }), 'utf8');
    const sink = await collector(() => ({ status: 200 }));
    const out = join(root, 'nested', 'report.json');
    try {
      const result = await captureAsync([
        '--home', home, '--workspace', workspace, '--out', out, '--otlp-endpoint', `${sink.origin}/collector`,
      ]);
      assert.equal(result.code, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(sink.requests.length, 1);
      const request = sink.requests[0]!;
      assert.equal(request.method, 'POST');
      assert.equal(request.path, '/collector/v1/logs');
      assert.equal(request.headers['content-type'], 'application/json');
      assert.equal(request.body.includes(secret), false, 'OTLP payload must not contain raw credentials');
      const payload = JSON.parse(request.body) as {
        resourceLogs: Array<{
          resource: { attributes: Array<{ key: string; value: { stringValue?: string } }> };
          scopeLogs: Array<{ scope: { name: string }; logRecords: Array<{ body: { stringValue: string }; attributes: Array<{ key: string; value: Record<string, unknown> }> }> }>;
        }>;
      };
      const resource = payload.resourceLogs[0]!;
      assert.equal(resource.resource.attributes.find((item) => item.key === 'service.name')?.value.stringValue, 'attestkern');
      const record = resource.scopeLogs[0]!.logRecords[0]!;
      const report = JSON.parse(record.body.stringValue) as { schemaVersion: number; config: { access: { api: string } }; observability: { otlp: string } };
      assert.equal(report.schemaVersion, 1);
      assert.equal(report.config.access.api, 'present');
      assert.equal(report.observability.otlp, 'disabled', 'the pure local builder default is not misreported as configured');
      assert.equal(record.attributes.find((item) => item.key === 'attestkern.report.redacted')?.value['boolValue'], true);
      assert.equal(record.body.stringValue.includes(secret), false);
      const summary = JSON.parse(result.stdout) as { ok: boolean; out: string; otlp: { status: number; bytes: number; endpoint: string } };
      assert.equal(summary.ok, true);
      assert.equal(summary.out, out);
      assert.equal(summary.otlp.status, 200);
      assert.equal(summary.otlp.endpoint, `${sink.origin}/collector/v1/logs`);
      assert.ok(summary.otlp.bytes > 0);
      assert.equal(result.stdout.includes(secret) || summary.otlp.endpoint.includes(secret), false);
      assert.equal(readFileSync(out, 'utf8').includes(secret), false);
      assert.equal(JSON.parse(readFileSync(out, 'utf8')).observability.otlp, 'disabled');
    } finally {
      await new Promise<void>((resolve) => sink.server.close(() => resolve()));
    }
  });

  test('an endpoint with /v1/logs is not doubled, and a default run makes no network call', async () => {
    const root = tempRoot();
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, { recursive: true });
    const sink = await collector(() => ({ status: 204, body: '' }));
    try {
      const explicit = await captureAsync(['--workspace', workspace, '--otlp-endpoint', `${sink.origin}/v1/logs`]);
      assert.equal(explicit.code, 0, explicit.stderr);
      assert.equal(sink.requests.length, 1);
      assert.equal(sink.requests[0]!.path, '/v1/logs');
      assert.equal(JSON.parse(explicit.stdout).otlp.endpoint, `${sink.origin}/v1/logs`);
      const localOnly = await captureAsync(['--workspace', workspace]);
      assert.equal(localOnly.code, 0);
      assert.equal(sink.requests.length, 1, 'no OTLP endpoint means no network export');
      assert.equal(JSON.parse(localOnly.stdout).schemaVersion, 1);
      assert.equal(JSON.parse(localOnly.stdout).observability.otlp, 'disabled');
    } finally {
      await new Promise<void>((resolve) => sink.server.close(() => resolve()));
    }
  });

  test('invalid endpoints fail before writing or calling the collector; collector errors stay redacted', async () => {
    const root = tempRoot();
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, { recursive: true });
    const secret = 'sk-otlp-error-secret-1234567890';
    writeFileSync(join(root, 'attestkern.json'), JSON.stringify({ apiKey: secret }), 'utf8');
    const sink = await collector(() => ({ status: 500, body: `collector-error-${secret}` }));
    try {
      for (const endpoint of [
        '', '   ', 'file:///tmp/collector', 'http://user:pass@127.0.0.1:4318',
        `${sink.origin}/v1/logs?token=${secret}`, `${sink.origin}/v1/logs#fragment`,
      ]) {
        const out = join(root, `bad-${String(Math.random()).slice(2)}`, 'report.json');
        const result = await captureAsync(['--home', root, '--workspace', workspace, '--out', out, '--otlp-endpoint', endpoint]);
        assert.equal(result.code, 1, endpoint);
        assert.equal(result.stdout, '', endpoint);
        assert.match(result.stderr, /validation_failed/u, endpoint);
        assert.equal(result.stderr.includes(secret), false, endpoint);
        assert.equal(sink.requests.length, 0, endpoint);
        assert.throws(() => readFileSync(out), endpoint);
      }
      const out = join(root, 'failed-export.json');
      const failed = await captureAsync(['--home', root, '--workspace', workspace, '--out', out, '--otlp-endpoint', sink.origin]);
      assert.equal(failed.code, 1);
      assert.equal(failed.stdout, '');
      const error = JSON.parse(failed.stderr) as { ok: boolean; code: string; message: string };
      assert.equal(error.ok, false);
      assert.equal(error.code, 'unavailable');
      assert.match(error.message, /OTLP collector rejected diagnostics \(500\)/u);
      assert.equal(failed.stderr.includes(secret) || failed.stderr.includes('collector-error'), false);
      assert.equal(readFileSync(out, 'utf8').includes(secret), false, 'local report is written before the remote export');
      assert.equal(sink.requests.length, 1);
      assert.equal(sink.requests[0]!.body.includes(secret), false);
    } finally {
      await new Promise<void>((resolve) => sink.server.close(() => resolve()));
    }
  });
});

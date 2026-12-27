import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { ENV } from '@attestkern/app-contracts';
import { createAttestKernel } from '../src/apps/embed/CreateAttestKernel.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: 'pipe' });
}

function makeRepo(root: string): string {
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'base.txt'), 'base\n', 'utf8');
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'base');
  return repo;
}

test('explicit runtimeHome isolates proof key, decision settings, delivery/impact stores and default plugins', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-runtime-home-services-'));
  const repo = makeRepo(root);
  const home = join(root, 'runtime-home');
  const hostHome = join(root, 'host-attest-home');
  const token = 'runtime-home-isolation-token';
  const previousAttestHome = process.env[ENV.home];
  const previousPermissions = process.env[ENV.pluginPermissions];
  let harness: Awaited<ReturnType<typeof createAttestKernel>> | undefined;
  try {
    // 用独立 sentinel 代替真实宿主机用户目录，任何回退都会在这里留下可观察写入。
    process.env[ENV.home] = hostHome;
    process.env[ENV.pluginPermissions] = 'rpc.register';
    mkdirSync(join(home, 'plugins', 'runtime-only'), { recursive: true });
    mkdirSync(join(hostHome, 'plugins', 'host-only'), { recursive: true });
    writeFileSync(join(home, 'plugins', 'runtime-only', 'attestkern.plugin.json'), JSON.stringify({
      name: 'runtime-only', version: '1.0.0', source: 'local', entry: 'index.js', permissions: ['rpc.register'],
    }), 'utf8');
    writeFileSync(join(home, 'plugins', 'runtime-only', 'index.js'), [
      'export default {',
      '  meta: { name: "runtime-only", permissions: ["rpc.register"] },',
      '  apply(ctx) { ctx.registerRpc("test.runtimeHome.greet", async () => ({ scoped: true })); },',
      '};',
      '',
    ].join('\n'), 'utf8');
    writeFileSync(join(hostHome, 'plugins', 'host-only', 'attestkern.plugin.json'), JSON.stringify({
      name: 'host-only', version: '1.0.0', source: 'local', entry: 'index.js', permissions: ['rpc.register'],
    }), 'utf8');
    writeFileSync(join(hostHome, 'plugins', 'host-only', 'index.js'), 'throw new Error("host plugin must not load");\n', 'utf8');

    harness = await createAttestKernel({ workspace: repo, runtimeHome: home, transport: { http: { port: 0, token } } });
    const origin = new URL(harness.url!).origin;
    const rpc = async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
      const response = await fetch(`${origin}/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method, params }),
      });
      const body = await response.json() as { result: T; error?: unknown };
      assert.equal(body.error, undefined, JSON.stringify(body.error));
      return body.result;
    };

    assert.equal(existsSync(join(home, 'receipt-signing-key.pem')), true, 'signer key is directly under runtimeHome');
    const saved = await rpc<{ ok: boolean; settings: { enabled: boolean; principal?: string } }>(
      'decision.configure', { enabled: true, principal: 'local:isolated', confirm: true },
    );
    assert.deepEqual(saved, { ok: true, settings: { enabled: true, principal: 'local:isolated' } });
    assert.equal(JSON.parse(readFileSync(join(home, 'decision-ledger.json'), 'utf8')).enabled, true);
    assert.deepEqual(await rpc<{ plugins: string[] }>('profile.active'), { plugins: ['runtime-only'] });
    assert.deepEqual(await rpc<{ orderId?: string }>('test.runtimeHome.greet'), { scoped: true });
    assert.equal((await rpc<{ repo: string }>('delivery.list')).repo.length > 0, true);
    assert.equal(Array.isArray((await rpc<{ reports: unknown[] }>('impact.list')).reports), true);

    assert.equal(existsSync(join(home, 'deliveries')), true);
    assert.equal(existsSync(join(home, 'impact')), true);
    assert.equal(existsSync(join(home, '.attestkern')), false, 'explicit runtimeHome never nests .attestkern');
    assert.equal(existsSync(join(hostHome, 'receipt-signing-key.pem')), false, 'host proof key untouched');
    assert.equal(existsSync(join(hostHome, 'decision-ledger.json')), false, 'host decision ledger untouched');
    assert.equal(existsSync(join(hostHome, 'deliveries')), false, 'host delivery store untouched');
    assert.equal(existsSync(join(hostHome, 'impact')), false, 'host impact store untouched');
  } finally {
    await harness?.close();
    if (previousAttestHome === undefined) delete process.env[ENV.home];
    else process.env[ENV.home] = previousAttestHome;
    if (previousPermissions === undefined) delete process.env[ENV.pluginPermissions];
    else process.env[ENV.pluginPermissions] = previousPermissions;
    rmRfSync(root);
  }
});

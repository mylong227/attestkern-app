import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'vitest';
import { createAttestKernel } from '../src/apps/embed/CreateAttestKernel.ts';
import { CryptoVault, EnvVault, JsonFileKv } from '../src/host/kernel/adapters-misc.ts';
import type { VaultPort } from '../src/host/kernel/contracts.ts';
import { CredentialBackedModel } from '../src/apps/server/services/CredentialBackedModel.ts';
import { ModelCredentialStore } from '../src/apps/server/services/ModelCredentialStore.ts';
import { SecretProvider } from '../src/apps/server/services/security/SecretProvider.ts';
import { VaultSecretBackend } from '../src/apps/server/services/security/VaultSecretBackend.ts';
import { configFile } from '../src/host/kernel/config.ts';
import { skipUnlessRequired } from './helpers/RequireEnv.ts';

interface RecordedRequest {
  readonly method: string | undefined;
  readonly url: string;
  readonly authorization: string | undefined;
  readonly body: unknown;
}

interface HostInternals {
  readonly services?: {
    readonly secrets?: { readonly handles?: Set<{ metadata(): unknown }> };
    readonly secretsClosed?: boolean;
    readonly modelCredentials?: unknown;
    readonly configStore?: {
      fileConfig(): { readonly apiKey?: string; readonly providerKeys?: Readonly<Record<string, string>> };
    };
    readonly modelCatalog?: { resolveOverride(): import('../src/host/kernel/contracts.ts').ModelPort | undefined };
  };
}

/** Real CryptoVault behind a transparent lifecycle/call counter. */
class TrackedVault implements VaultPort {
  public getCalls = 0;
  public setCalls = 0;
  public closeCalls = 0;

  public constructor(private readonly inner: VaultPort) {}

  public get name(): string { return this.inner.name; }
  public getSecret(name: string): Promise<string | undefined> { this.getCalls += 1; return this.inner.getSecret(name); }
  public setSecret(name: string, value: string): Promise<void> { this.setCalls += 1; return this.inner.setSecret(name, value); }
  public deleteSecret(name: string): Promise<boolean> { return this.inner.deleteSecret(name); }
  public hasSecret(name: string): Promise<boolean> { return this.inner.hasSecret(name); }
  public listSecrets(): Promise<readonly string[]> { return this.inner.listSecrets(); }
  public async close(): Promise<void> { this.closeCalls += 1; await this.inner.close(); }
}

async function startModelEndpoint(requests: RecordedRequest[]): Promise<{ server: Server; endpoint: string }> {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => { raw += chunk.toString('utf8'); });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET' && req.url?.endsWith('/models') === true) {
        requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body: undefined });
        res.end(JSON.stringify({ data: [{ id: 'gpt-4o-mini' }] }));
        return;
      }
      const body = JSON.parse(raw) as { stream?: boolean; model?: string };
      requests.push({ method: req.method, url: req.url ?? '', authorization: req.headers.authorization, body });
      if (body.stream === true) {
        res.setHeader('content-type', 'text/event-stream');
        res.write(`data: ${JSON.stringify({ id: 'chatcmpl-w11', object: 'chat.completion.chunk', created: 1, model: body.model ?? 'gpt-4o-mini', choices: [{ index: 0, delta: { role: 'assistant', content: 'vault-fallback-ok' }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ id: 'chatcmpl-w11', object: 'chat.completion.chunk', created: 1, model: body.model ?? 'gpt-4o-mini', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'vault-fallback-ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { server, endpoint: `http://127.0.0.1:${String(port)}/v1` };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
}

async function rpc<T>(baseUrl: string, token: string, method: string, params: Record<string, unknown>): Promise<T> {
  const response = await fetch(new URL('/rpc', baseUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, connection: 'close' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const reply = await response.json() as { result?: T; error?: unknown };
  assert.equal(reply.error, undefined, JSON.stringify(reply.error));
  return reply.result as T;
}

function storedMap(file: string): Record<string, string> {
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
}

function realVault(kvFile: string, keyFile: string): CryptoVault {
  return new CryptoVault({ kv: new JsonFileKv(kvFile), keyFile, envVar: 'ATTESTKERN_TEST_UNSET_VAULT_KEY' });
}

function vaultOnlyProvider(vault: VaultPort): SecretProvider {
  return new SecretProvider({ vault: new VaultSecretBackend(vault) });
}

function childEnvironment(runtimeHome: string, token: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (
      upper.startsWith('ATTESTKERN_') || upper === 'OPENAI_API_KEY' || upper === 'ANTHROPIC_API_KEY'
      || upper === 'DEEPSEEK_API_KEY' || upper === 'MODEL_ROUTER_API_KEY' || upper === 'PSMODULEPATH'
    ) continue;
    env[key] = value;
  }
  Object.assign(env, {
    ATTESTKERN_HOME: runtimeHome,
    ATTESTKERN_NO_OPEN: '1',
    ATTESTKERN_NO_SERVE_INSTANCE: '1',
    ATTESTKERN_MAINTENANCE: 'off',
    ATTESTKERN_SERVE_HOST: '127.0.0.1',
    ATTESTKERN_SERVE_TOKEN: token,
    ATTESTKERN_CONTROL_STDIO: '1',
  });
  return env;
}

function exitOf(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode);
  return new Promise<number | null>((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      rejectExit(new Error('serve child did not exit within its bounded shutdown window'));
    }, timeoutMs);
    const onExit = (code: number | null): void => {
      clearTimeout(timer);
      resolveExit(code);
    };
    child.once('exit', onExit);
  });
}

async function launchServeChild(
  workspace: string, runtimeHome: string, keyFile: string, kvFile: string, token: string, secret: string,
): Promise<{ child: ChildProcessWithoutNullStreams; origin: string; output: () => string }> {
  const entry = resolve(import.meta.dirname, '..', 'dist', 'src', 'apps', 'cli', 'exec.js');
  const child = spawn(process.execPath, [
    entry, 'serve', '--port', '0', '--workspace', workspace,
    '--vault-key-file', keyFile, '--kv-adapter', 'json-file', '--kv-file', kvFile,
  ], {
    cwd: workspace,
    env: childEnvironment(runtimeHome, token),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-16000);
  });
  const describe = (): string => `${stdout}\n${stderr}`
    .split(secret).join('[redacted]').split(token).join('[redacted]')
    .replace(/#bootstrap=[^\s]+/gu, '#bootstrap=[redacted]');
  try {
    const deadline = Date.now() + 90000;
    let origin: string | undefined;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`serve exited before announcing its UI URL (code ${String(child.exitCode)}): ${describe()}`);
      }
      const match = /AttestKernel UI:\s*(https?:\/\/\S+#bootstrap=[A-Za-z0-9_-]+)/u.exec(stdout);
      if (match?.[1] !== undefined) {
        origin = new URL(match[1]).origin;
        break;
      }
      await new Promise<void>((resolveWait) => setTimeout(resolveWait, 100));
    }
    if (origin === undefined) throw new Error(`serve child did not announce its UI URL in 90s: ${describe()}`);
    const ready = await fetch(new URL('/readyz', origin), { headers: { connection: 'close' } });
    assert.equal(ready.status, 200, `CLI serve process must become ready: ${describe()}`);
    return { child, origin, output: describe };
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exitOf(child, 5000).catch(() => undefined);
    throw error;
  }
}

async function waitForGracefulDrain(child: ChildProcessWithoutNullStreams, logFile: string): Promise<void> {
  const deadline = Date.now() + 15000;
  let report: string | undefined;
  while (Date.now() < deadline) {
    if (existsSync(logFile)) {
      const lines = readFileSync(logFile, 'utf8').split('\n');
      report = lines.findLast((line) => line.includes('"event":"shutdown.drain"'));
      if (report !== undefined) break;
    }
    if (child.exitCode !== null || child.signalCode !== null) break;
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 100));
  }
  assert.ok(report !== undefined, 'graceful CONTROL shutdown must reach AppServer drain before teardown');
  const summary = JSON.parse(report) as { ok?: unknown; timedOut?: unknown; incomplete?: unknown };
  assert.equal(summary.ok, true, 'drain reports all required shutdown stages completed');
  assert.equal(summary.timedOut, false);
  assert.equal(summary.incomplete, 0);
}

async function waitForNoHandles(handles: Set<unknown> | undefined): Promise<void> {
  const deadline = Date.now() + 3000;
  while ((handles?.size ?? 0) > 0 && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(handles?.size ?? 0, 0, 'concurrent probes and calls must release their credential handles');
}

test('W11 真实 Vault 回退：仅有 Vault 的 SecretProvider 产出 AES-GCM 密文，重启后解密访问模型，损坏拒绝，撤销删除密文并关闭后端', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-w11-real-vault-'));
  const runtimeHome = join(root, 'runtime');
  const workspace = join(root, 'workspace');
  const pluginsDir = join(root, 'plugins');
  const keyFile = join(root, 'vault.key');
  const kvFile = join(root, 'vault-store.json');
  const credentialFile = join(runtimeHome, 'credentials', 'model-credentials.json');
  mkdirSync(runtimeHome, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  mkdirSync(pluginsDir, { recursive: true });
  const secret = `sk-w11-vault-real-${process.pid}-${Date.now()}-${'v'.repeat(22)}`;
  const token = 'w11-vault-rpc-token';
  const requests: RecordedRequest[] = [];
  const modelEndpoint = await startModelEndpoint(requests);
  let harness: Awaited<ReturnType<typeof createAttestKernel>> | undefined;
  try {
    // First process lifetime: Vault-only provider (no OS DPAPI backend in this provider).
    const firstTracked = new TrackedVault(realVault(kvFile, keyFile));
    harness = await createAttestKernel({
      workspace, pluginsDir, runtimeHome,
      transport: { http: { port: 0, token } },
      allowModelOverride: true,
      managedSecrets: vaultOnlyProvider(firstTracked),
    });
    const baseUrl = new URL(harness.url!).origin;
    const internals = harness.app as unknown as HostInternals;
    assert.equal(internals.services?.secrets?.handles?.size ?? 0, 0);

    const update = await rpc<{ ok: boolean }>(baseUrl, token, 'config.update', {
      apiKey: secret, modelAdapter: 'openai', baseUrl: modelEndpoint.endpoint, model: 'gpt-4o-mini',
    });
    assert.equal(update.ok, true);
    assert.equal(existsSync(credentialFile), false, 'Vault-only provider must not mint a DPAPI file');
    const reference = internals.services?.configStore?.fileConfig().apiKey ?? '';
    assert.match(reference, /^modelcred\.top\.[a-f0-9]{24}$/u);
    assert.equal(CredentialBackedModel.isReference(reference), true);

    const savedText = readFileSync(join(runtimeHome, 'attestkern.json'), 'utf8');
    assert.equal(savedText.includes(secret), false, 'plaintext must not enter persisted settings');
    const savedConfig = JSON.parse(savedText) as { model?: { apiKey?: string; apiKeyDpapi?: string } };
    if (savedConfig.model?.apiKey !== undefined) {
      assert.equal(savedConfig.model.apiKey, reference, 'without kernel DPAPI the persisted value is the opaque reference');
    } else {
      assert.match(savedConfig.model?.apiKeyDpapi ?? '', /^[a-f0-9]+$/u, 'on Windows the kernel retains its existing DPAPI envelope for settings fields');
    }
    assert.equal(savedText.includes(`"${reference}"`), false, 'the Vault entry name is not literal persisted settings on Windows');
    const ciphertext = storedMap(kvFile)[reference];
    assert.equal(typeof ciphertext, 'string');
    assert.match(ciphertext ?? '', /^[^:]+:[^:]+:[^:]+$/u, 'CryptoVault stores iv:cipher:tag, not a raw reference or plaintext');
    assert.equal(ciphertext?.includes(secret), false);
    assert.equal(ciphertext?.includes(Buffer.from(secret).toString('base64')), false);
    assert.equal(readFileSync(keyFile, 'utf8').includes(secret), false);
    assert.ok(firstTracked.setCalls >= 1, 'the plaintext was written through the injected real CryptoVault');
    assert.equal(firstTracked.getCalls, 0, 'writing a fresh reference does not need to decrypt it');
    const publicView = await rpc<Record<string, unknown>>(baseUrl, token, 'config.get', {});
    assert.equal(JSON.stringify(publicView).includes(secret) || JSON.stringify(publicView).includes(reference), false);

    const turn = await rpc<{ threadId: string }>(baseUrl, token, 'turns.run', { threadId: 'w11-vault-turn', prompt: 'hello' });
    assert.equal(turn.threadId, 'w11-vault-turn');
    assert.equal(requests.length, 1, 'exactly one model call in this lifetime');
    assert.equal(requests[0]?.url, '/v1/chat/completions');
    assert.equal(requests[0]?.authorization, `Bearer ${secret}`, 'adapter received decrypted secret, not the opaque reference');
    assert.equal((requests[0]?.body as { model?: string }).model, 'gpt-4o-mini');
    assert.ok(firstTracked.getCalls >= 1);
    assert.equal(internals.services?.secrets?.handles?.size ?? 0, 0);
    await harness.close();
    harness = undefined;
    assert.equal(internals.services?.secretsClosed, true);
    assert.equal(firstTracked.closeCalls, 1, 'host shutdown closed the handed provider and its real Vault backend once');

    // Second process lifetime: a genuinely fresh CryptoVault decrypts the same durable JSON KV + key file.
    const secondTracked = new TrackedVault(realVault(kvFile, keyFile));
    harness = await createAttestKernel({
      workspace, pluginsDir, runtimeHome,
      transport: { http: { port: 0, token } },
      allowModelOverride: true,
      managedSecrets: vaultOnlyProvider(secondTracked),
    });
    const reopenedUrl = new URL(harness.url!).origin;
    const reopenedInternals = harness.app as unknown as HostInternals;
    assert.equal(reopenedInternals.services?.configStore?.fileConfig().apiKey, reference);
    await waitForNoHandles(reopenedInternals.services?.secrets?.handles);
    // Touch model identity so the embedded host selects the persisted provider-managed model for the next turn.
    assert.equal((await rpc<{ ok: boolean }>(reopenedUrl, token, 'config.update', { model: 'gpt-4o-mini' })).ok, true);
    requests.length = 0;
    await rpc(reopenedUrl, token, 'turns.run', { threadId: 'w11-vault-reopened', prompt: 'hello again' });
    const reopenedChat = requests.filter((request) => request.url === '/v1/chat/completions');
    assert.equal(reopenedChat.length, 1);
    assert.ok(requests.every((request) => request.authorization === `Bearer ${secret}`));
    assert.ok(secondTracked.getCalls >= 1, 'the reopened Vault, not the closed process memory, decrypted the credential');
    await waitForNoHandles(reopenedInternals.services?.secrets?.handles);
    await harness.close();
    harness = undefined;
    assert.equal(secondTracked.closeCalls, 1);

    // Third lifetime: damage the authenticated ciphertext on disk. A fresh Vault must reject, never send anonymously.
    const originalBytes = readFileSync(kvFile);
    const originalCiphertext = storedMap(kvFile)[reference] ?? '';
    const parts = originalCiphertext.split(':');
    assert.equal(parts.length, 3);
    const cipherBytes = Buffer.from(parts[1] ?? '', 'base64');
    assert.ok(cipherBytes.length > 0);
    cipherBytes[0] = (cipherBytes[0] ?? 0) ^ 0x01;
    writeFileSync(kvFile, JSON.stringify({ ...storedMap(kvFile), [reference]: `${parts[0]}:${cipherBytes.toString('base64')}:${parts[2]}` }), 'utf8');
    const damagedTracked = new TrackedVault(realVault(kvFile, keyFile));
    harness = await createAttestKernel({
      workspace, pluginsDir, runtimeHome,
      transport: { http: { port: 0, token } },
      allowModelOverride: true,
      managedSecrets: vaultOnlyProvider(damagedTracked),
    });
    const damagedUrl = new URL(harness.url!).origin;
    const damagedInternals = harness.app as unknown as HostInternals;
    assert.equal((await rpc<{ ok: boolean }>(damagedUrl, token, 'config.update', { model: 'gpt-4o-mini' })).ok, true);
    const damagedModel = damagedInternals.services?.modelCatalog?.resolveOverride();
    assert.equal(damagedModel instanceof CredentialBackedModel, true);
    requests.length = 0;
    await assert.rejects(
      damagedModel!.generate({ messages: [{ role: 'user', content: 'must fail closed' }], tools: [] }),
      (error: unknown) => error instanceof Error && 'appCode' in error && error.appCode === 'unavailable',
    );
    assert.equal(requests.length, 0, 'an authenticated-ciphertext failure must not turn into an anonymous model call');
    assert.ok(damagedTracked.getCalls >= 1, 'a fresh backend attempted the damaged Vault entry');
    await waitForNoHandles(damagedInternals.services?.secrets?.handles);
    await harness.close();
    harness = undefined;
    assert.equal(damagedTracked.closeCalls, 1);

    // Restore the exact original ciphertext, verify recovery through a new Vault, then retire via configuration.
    writeFileSync(kvFile, originalBytes);
    const recoveredTracked = new TrackedVault(realVault(kvFile, keyFile));
    harness = await createAttestKernel({
      workspace, pluginsDir, runtimeHome,
      transport: { http: { port: 0, token } },
      allowModelOverride: true,
      managedSecrets: vaultOnlyProvider(recoveredTracked),
    });
    const recoveredUrl = new URL(harness.url!).origin;
    const recoveredInternals = harness.app as unknown as HostInternals;
    assert.equal((await rpc<{ ok: boolean }>(recoveredUrl, token, 'config.update', { model: 'gpt-4o-mini' })).ok, true);
    const recoveredModel = recoveredInternals.services?.modelCatalog?.resolveOverride();
    assert.equal(recoveredModel instanceof CredentialBackedModel, true);
    requests.length = 0;
    const output = await recoveredModel!.generate({ messages: [{ role: 'user', content: 'recovered' }], tools: [] });
    assert.equal(output.text, 'vault-fallback-ok');
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.authorization, `Bearer ${secret}`);
    await waitForNoHandles(recoveredInternals.services?.secrets?.handles);

    assert.equal((await rpc<{ ok: boolean }>(recoveredUrl, token, 'config.update', { apiKey: null })).ok, true);
    assert.equal((await rpc<Record<string, unknown>>(recoveredUrl, token, 'config.get', {}))['apiKey'], undefined);
    assert.equal(Object.hasOwn(storedMap(kvFile), reference), false, 'retiring the managed reference deletes its encrypted entry');
    assert.equal(existsSync(credentialFile), false);
    await harness.close();
    harness = undefined;
    assert.equal(recoveredTracked.closeCalls, 1);
  } finally {
    await harness?.close();
    await closeServer(modelEndpoint.server);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

const runRealCliAcceptance = process.platform === 'win32' && process.env['ATTESTKERN_W11_CLI_SERVE'] === '1';

test.skipIf(skipUnlessRequired(runRealCliAcceptance, 'ATTESTKERN_REQUIRE_W11_CLI_SERVE'))('W11 CLI serve 实际进程（显式 opt-in）：Vault 中保存的模型凭据经 OS→Vault 启动回退，发送 Bearer 并自然退出', { timeout: 120000 }, async () => {
  assert.equal(process.platform, 'win32', 'real CLI acceptance requires Windows DPAPI and a built production entry');
  assert.equal(existsSync(resolve(import.meta.dirname, '..', 'dist', 'src', 'apps', 'cli', 'exec.js')), true, 'run npm run build before this real production CLI acceptance test');
  const root = mkdtempSync(join(tmpdir(), 'attestkern-w11-cli-vault-'));
  const runtimeHome = join(root, 'runtime');
  const workspace = join(root, 'workspace');
  const keyFile = join(root, 'vault.key');
  const kvFile = join(root, 'vault-store.json');
  mkdirSync(runtimeHome, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const secret = `sk-w11-cli-vault-${process.pid}-${Date.now()}-${'c'.repeat(24)}`;
  const token = `w11-cli-token-${process.pid}-${Date.now()}`;
  const requests: RecordedRequest[] = [];
  const endpoint = await startModelEndpoint(requests);
  let child: ChildProcessWithoutNullStreams | undefined;
  try {
    // Seed a real model reference through the same public model-credential facade. This provider is
    // Vault-only on purpose: the CLI startup under test will use OS-first + Vault fallback instead.
    const seedingVault = new TrackedVault(realVault(kvFile, keyFile));
    const seedProvider = vaultOnlyProvider(seedingVault);
    try {
      const seedStore = new ModelCredentialStore(seedProvider);
      const reference = await seedStore.create('top', secret);
      assert.match(reference, /^modelcred\.top\.[a-f0-9]{24}$/u);
      assert.equal(Object.values(storedMap(kvFile)).some((value) => value.includes(secret)), false);
      const userSettings = join(runtimeHome, 'attestkern.json');
      configFile.save(userSettings, { modelAdapter: 'openai', baseUrl: endpoint.endpoint, model: 'gpt-4o-mini', apiKey: reference });
      const rawSaved = readFileSync(userSettings, 'utf8');
      assert.equal(rawSaved.includes(secret), false);
      assert.equal(rawSaved.includes(reference), false, 'Windows kernel DPAPI-seals the settings slot; Vault keeps the actual credential');
      const nested = JSON.parse(rawSaved) as { model?: { apiKeyDpapi?: string; apiKey?: string } };
      assert.equal(typeof nested.model?.apiKeyDpapi, 'string', 'this assertion covers real DPAPI-sealed persisted settings on Windows');
    } finally {
      await seedProvider.close();
    }
    assert.equal(existsSync(join(runtimeHome, 'credentials', 'model-credentials.json')), false, 'no OS model credential file is needed for the fallback');

    const serve = await launchServeChild(workspace, runtimeHome, keyFile, kvFile, token, secret);
    child = serve.child;
    assert.equal(existsSync(join(runtimeHome, 'credentials', 'model-credentials.json')), false, 'the host did not create a new DPAPI model file to satisfy the Vault-only reference');
    // Startup has already selected the referenced model. A real turn must get its credential through fallback.
    const result = await rpc<{ threadId: string }>(serve.origin, token, 'turns.run', { threadId: 'w11-cli-vault-turn', prompt: 'hello' });
    assert.equal(result.threadId, 'w11-cli-vault-turn');
    const chat = requests.filter((request) => request.method === 'POST' && request.url === '/v1/chat/completions');
    assert.equal(chat.length, 1, `one real model call; requests=${requests.map((r) => `${r.method ?? '?'} ${r.url}`).join(', ')}; ${serve.output()}`);
    assert.equal(chat[0]?.authorization, `Bearer ${secret}`, 'OS missed the reference, so the shared real Vault decrypted and supplied the Bearer');
    assert.equal((chat[0]?.body as { model?: string }).model, 'gpt-4o-mini');
    const modelProbes = requests.filter((request) => request.url === '/v1/models');
    assert.ok(requests.every((request) => request.authorization === `Bearer ${secret}`), 'no pre-probe or chat request leaked anonymous or wrong credentials');
    assert.ok(modelProbes.every((request) => request.method === 'GET'));
    const catalog = await rpc<{ active?: { models?: string[] } }>(serve.origin, token, 'model.catalog', {});
    assert.equal(catalog.active?.models?.includes('gpt-4o-mini'), true);
    // A real desktop parent sends CONTROL shutdown and closes the pipe (or exits). Ending our
    // test-owned stdin here mirrors that lifecycle; keeping it resumed would keep Node alive.
    child.stdin.write(`${JSON.stringify({ type: 'shutdown' })}\n`);
    child.stdin.end();
    try {
      await waitForGracefulDrain(child, join(runtimeHome, 'logs', 'runtime.log'));
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}; output tail:\n${serve.output()}`);
    }
    const exitCode = await exitOf(child, 15000).catch(async () => {
      child!.kill();
      await exitOf(child!, 5000).catch(() => undefined);
      return null;
    });
    assert.equal(exitCode, 0, 'CLI serve must exit naturally after the parent closes its stdin control pipe');
    child = undefined;
    assert.equal(existsSync(join(runtimeHome, 'credentials', 'model-credentials.json')), false);
    assert.equal(existsSync(keyFile), true, 'the durable Vault key file remains on disk');
    const durable = storedMap(kvFile);
    const refEntry = Object.keys(durable).find((key) => key.startsWith('modelcred.top.'));
    assert.equal(typeof refEntry, 'string');
    assert.equal(JSON.stringify(durable).includes(secret), false);

    // The durable encrypted entry survives the real serving process and can be decrypted by a brand-new instance.
    const fresh = realVault(kvFile, keyFile);
    try {
      assert.equal(await fresh.getSecret(refEntry!), secret, 'fresh CryptoVault instance decrypts after the real server lifecycle');
    } finally {
      await fresh.close();
    }
  } finally {
    if (child !== undefined) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await exitOf(child, 5000).catch(() => undefined);
      }
    }
    await closeServer(endpoint.server);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('W11 Vault 宿主边界：模型覆盖关闭时不消费亦不铸造引用，仍释放托管 provider；真实 EnvVault 仅会话回退', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-w11-vault-scope-'));
  const runtimeHome = join(root, 'runtime');
  const workspace = join(root, 'workspace');
  const pluginsDir = join(root, 'plugins');
  mkdirSync(runtimeHome, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  mkdirSync(pluginsDir, { recursive: true });
  const envKey = 'ATTESTKERN_W11_TEST_VAULT_W11_FALLBACK_ENTRY';
  const previousEnv = process.env[envKey];
  let disabledHost: Awaited<ReturnType<typeof createAttestKernel>> | undefined;
  let envHost: Awaited<ReturnType<typeof createAttestKernel>> | undefined;
  try {
    process.env[envKey] = 'env-vault-fixture-value';
    const envVault = new EnvVault({ envPrefix: 'ATTESTKERN_W11_TEST_VAULT_' });
    assert.equal(await envVault.getSecret('w11_fallback_entry'), 'env-vault-fixture-value', 'real EnvVault reads its mapped process environment key');

    const spyTracked = new TrackedVault(new (class implements VaultPort {
      public readonly name = 'unused-spy';
      public async getSecret(): Promise<string | undefined> { return undefined; }
      public async setSecret(): Promise<void> {}
      public async deleteSecret(): Promise<boolean> { return false; }
      public async hasSecret(): Promise<boolean> { return false; }
      public async listSecrets(): Promise<readonly string[]> { return []; }
      public async close(): Promise<void> {}
    })());
    disabledHost = await createAttestKernel({
      workspace, pluginsDir, runtimeHome,
      transport: { http: { port: 0, token: 'w11-vault-disabled-token' } },
      allowModelOverride: false,
      managedSecrets: vaultOnlyProvider(spyTracked),
    });
    const disabled = disabledHost.app as unknown as HostInternals;
    assert.equal(disabled.services?.secrets, undefined, 'embedded mock-only host keeps model overrides and SecretProvider disabled');
    assert.equal(disabled.services?.modelCredentials, undefined, 'without an active credential boundary no references can be minted');
    assert.equal(spyTracked.getCalls + spyTracked.setCalls, 0, 'disabled overrides never read or write the handed Vault');
    assert.equal(existsSync(join(runtimeHome, 'credentials', 'model-credentials.json')), false);
    await disabledHost.close();
    disabledHost = undefined;
    assert.equal(disabled.services?.secretsClosed, true);
    assert.equal(spyTracked.closeCalls, 1, 'a handed provider is closed even though model overrides are disabled');

    const envProvider = vaultOnlyProvider(envVault);
    envHost = await createAttestKernel({
      workspace, pluginsDir, runtimeHome: join(root, 'env-runtime'),
      transport: { http: { port: 0, token: 'w11-env-vault-token' } },
      allowModelOverride: true,
      managedSecrets: envProvider,
    });
    const envServices = envHost.app as unknown as HostInternals;
    const envBase = new URL(envHost.url!).origin;
    const value = 'env-vault-session-only-value';
    assert.equal((await rpc<{ ok: boolean }>(envBase, 'w11-env-vault-token', 'config.update', {
      apiKey: value, modelAdapter: 'openai', baseUrl: 'http://127.0.0.1:9/v1', model: 'gpt-4o-mini',
    })).ok, true);
    const reference = envServices.services?.configStore?.fileConfig().apiKey ?? '';
    assert.match(reference, /^modelcred\.top\.[a-f0-9]{24}$/u);
    assert.equal(await envVault.getSecret(reference), value, 'real EnvVault session override backs the managed reference without an OS store');
    assert.equal(envServices.services?.secrets?.handles?.size ?? 0, 0);
    await envHost.close();
    envHost = undefined;
  } finally {
    if (previousEnv === undefined) delete process.env[envKey];
    else process.env[envKey] = previousEnv;
    await envHost?.close();
    await disabledHost?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

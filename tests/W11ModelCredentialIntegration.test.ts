import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { CredentialBackedModel } from '../src/apps/server/services/CredentialBackedModel.ts';
import { CliBuildConfig } from '../src/apps/cli/CliBuildConfig.ts';
import type { CliArgs } from '../src/apps/cli/ArgParser.ts';
import { ModelCatalogService } from '../src/apps/server/services/ModelCatalogService.ts';
import { ModelCredentialStore } from '../src/apps/server/services/ModelCredentialStore.ts';
import { ServerConfigStore } from '../src/apps/server/services/ServerConfigStore.ts';
import { OsCredentialBackend } from '../src/apps/server/services/security/OsCredentialBackend.ts';
import { OsDpapiCredentialStore } from '../src/apps/server/services/security/OsDpapiCredentialStore.ts';
import { SecretProvider } from '../src/apps/server/services/security/SecretProvider.ts';
import { ENV } from '@attestkern/app-contracts';

function storeFor(directory: string, credentials: ModelCredentialStore): ServerConfigStore {
  const runtimeHome = runtimeHomeFor(directory);
  return new ServerConfigStore({
    displayConfig: { workspace: join(directory, 'workspace') },
    runtimeConfigRoot: runtimeHome,
    autoApprove: false,
    probeProvider: async () => undefined,
    credentials,
    onChanged: () => undefined,
  });
}

function runtimeHomeFor(directory: string): string {
  const runtimeHome = join(directory, 'home');
  mkdirSync(runtimeHome, { recursive: true });
  return runtimeHome;
}

function credentialStoreFor(directory: string): ModelCredentialStore {
  const store = ModelCredentialStore.openOsDpapi(runtimeHomeFor(directory));
  assert.ok(store !== undefined);
  return store;
}

class StartupModelProbe extends CliBuildConfig {
  public modelFor(args: Partial<CliArgs>): import('../src/host/kernel/contracts.ts').ModelPort {
    return this.buildModel(args as CliArgs);
  }
}

test('W11 配置与模型引用：真实 DPAPI 落盘、重启解析引用与删除不可达密文', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-w11-model-integration-'));
  const credentialFile = join(runtimeHomeFor(directory), 'credentials', 'model-credentials.json');
  const secret = `sk-w11-real-${process.pid}-${Date.now()}-${'s'.repeat(20)}`;
  const topSecret = `sk-w11-top-${process.pid}-${Date.now()}-${'t'.repeat(20)}`;
  const secondSecrets = new SecretProvider({ os: new OsCredentialBackend(new OsDpapiCredentialStore(credentialFile)) });
  try {
    const first = storeFor(directory, credentialStoreFor(directory));
    await first.update({ setProviderKey: { vendor: 'openai', key: secret } });
    const providerRef = first.fileConfig().providerKeys?.['openai'] ?? '';
    assert.equal(CredentialBackedModel.isReference(providerRef), true);
    assert.equal(providerRef.startsWith('modelcred.provider.'), true);
    assert.equal(providerRef.includes(secret), false);

    await first.update({ apiKey: topSecret, modelAdapter: 'openai', model: 'gpt-4o-mini' });
    const topRef = first.fileConfig().apiKey ?? '';
    assert.equal(CredentialBackedModel.isReference(topRef), true);
    assert.equal(topRef.startsWith('modelcred.top.'), true);
    assert.equal(first.modelDirty(), true);

    const saved = readFileSync(join(directory, 'home', 'attestkern.json'), 'utf8');
    assert.equal(saved.includes(secret), false, 'provider plaintext must not enter config JSON');
    assert.equal(saved.includes(topSecret), false, 'top-level plaintext must not enter config JSON');
    const sealed = readFileSync(credentialFile, 'utf8');
    assert.equal(sealed.includes(secret), false, 'provider plaintext must not enter DPAPI file');
    assert.equal(sealed.includes(topSecret), false, 'top-level plaintext must not enter DPAPI file');
    assert.equal(sealed.includes(Buffer.from(secret).toString('hex')), false);
    const publicView = first.get() as Record<string, unknown>;
    assert.notEqual(publicView['apiKey'], topRef, 'get must still mask the key field');
    assert.equal(JSON.stringify(publicView).includes(topSecret), false);
    assert.equal(JSON.stringify(publicView).includes('modelcred.top.'), false);
    const firstSecrets = new SecretProvider({ os: new OsCredentialBackend(new OsDpapiCredentialStore(credentialFile)) });
    assert.equal((await firstSecrets.listStatus()).length, 2);
    await firstSecrets.close();

    const second = storeFor(directory, new ModelCredentialStore(secondSecrets));
    assert.equal(second.fileConfig().apiKey, topRef, 'opaque reference survives restart');
    assert.equal(second.fileConfig().providerKeys?.['openai'], providerRef);
    assert.equal(second.hasManagedCredentials(), true);
    assert.equal(second.modelDirty(), false);
    second['modelConfigDirty'] = true;
    const catalog = new ModelCatalogService({
      fileConfig: () => second.fileConfig(),
      adapterOverride: () => second.adapterOverride(),
      modelDirty: () => second.modelDirty(),
      secrets: secondSecrets,
    });
    const model = catalog.resolveOverride();
    assert.equal(model instanceof CredentialBackedModel, true);
    assert.equal(model?.name, 'gpt-4o-mini');

    // Disabling the top key retires only that reference; the provider key remains usable.
    await second.update({ apiKey: null });
    assert.equal(second.fileConfig().apiKey, undefined);
    assert.equal(second.fileConfig().providerKeys?.['openai'], providerRef);
    await assert.rejects(() => secondSecrets.issueHandle(topRef), (error: unknown) =>
      error instanceof Error && 'appCode' in error && error.appCode === 'not_found');
    const remaining = await secondSecrets.issueHandle(providerRef);
    try {
      assert.equal(remaining.use((value) => value === secret), true);
    } finally {
      remaining.dispose();
    }
    // Deleting the provider retires its credential from the real durable store.
    await second.update({ setProviderKey: { vendor: 'openai', key: '' } });
    assert.equal(second.fileConfig().providerKeys?.['openai'], undefined);
    assert.deepEqual(await secondSecrets.listStatus(), []);
    assert.equal(CredentialBackedModel.isReference(await secondSecrets.describe(providerRef)), false);
    assert.equal(readFileSync(join(directory, 'home', 'attestkern.json'), 'utf8').includes('modelcred.'), false);
    assert.equal(readFileSync(credentialFile, 'utf8').includes(Buffer.from(secret).toString('hex')), false);

    // The saved top-level reference is also usable from the CLI startup path.
    await first.update({ apiKey: topSecret, modelAdapter: 'openai', model: 'gpt-4o-mini' });
    const cliRef = first.fileConfig().apiKey ?? '';
    assert.equal(CredentialBackedModel.isReference(cliRef), true);
    const previousHome = process.env[ENV.home];
    process.env[ENV.home] = runtimeHomeFor(directory);
    try {
      const model = new StartupModelProbe().modelFor({
        modelAdapter: 'openai', apiKey: cliRef, model: 'gpt-4o-mini', baseUrl: 'http://127.0.0.1:9/v1',
      });
      assert.equal(model instanceof CredentialBackedModel, true);
      assert.equal(model.name, 'gpt-4o-mini');
    } finally {
      if (previousHome === undefined) delete process.env[ENV.home];
      else process.env[ENV.home] = previousHome;
    }
  } finally {
    await secondSecrets.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('W11 模型引用：真实 DPAPI + loopback HTTP 发送解密后的凭据，完成后释放句柄', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-w11-loopback-'));
  const runtimeHome = runtimeHomeFor(directory);
  const credentialFile = join(runtimeHome, 'credentials', 'model-credentials.json');
  const secret = `sk-w11-http-${process.pid}-${Date.now()}-${'h'.repeat(24)}`;
  const requests: Array<{ url?: string; authorization?: string; body: unknown }> = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
    req.on('end', () => {
      requests.push({
        ...(req.url !== undefined ? { url: req.url } : {}),
        ...(req.headers.authorization !== undefined ? { authorization: req.headers.authorization } : {}),
        body: JSON.parse(body) as unknown,
      });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'real-adapter-ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${String(address.port)}/v1`;
  const first = storeFor(directory, credentialStoreFor(directory));
  await first.update({ apiKey: secret, modelAdapter: 'openai', baseUrl: endpoint, model: 'gpt-4o-mini' });
  const saved = first.fileConfig();
  assert.equal(CredentialBackedModel.isReference(saved.apiKey), true);
  const readerSecrets = new SecretProvider({ os: new OsCredentialBackend(new OsDpapiCredentialStore(credentialFile)) });
  try {
    const restarted = storeFor(directory, new ModelCredentialStore(readerSecrets));
    // The in-process model identity changes when the user saves configuration.
    await restarted.update({ model: 'gpt-4o-mini' });
    const catalog = new ModelCatalogService({
      fileConfig: () => restarted.fileConfig(),
      adapterOverride: () => restarted.adapterOverride(),
      modelDirty: () => restarted.modelDirty(),
      secrets: readerSecrets,
    });
    const model = catalog.resolveOverride();
    assert.ok(model !== undefined);
    const output = await model.generate({
      messages: [{ role: 'user', content: 'hello' }],
      tools: [],
    });
    assert.equal(output.text, 'real-adapter-ok');
    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request?.url, '/v1/chat/completions');
    assert.equal(request?.authorization, `Bearer ${secret}`);
    assert.equal((request?.body as { model?: string }).model, 'gpt-4o-mini');
    assert.equal(requests[0]?.authorization?.includes(savedReference(restarted)), false);
    const statuses = await readerSecrets.listStatus();
    assert.equal(statuses.length, 1);
    assert.equal(statuses[0]?.configured, true);
    assert.equal(JSON.stringify(statuses).includes(secret), false);
  } finally {
    await readerSecrets.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
    rmSync(directory, { recursive: true, force: true });
  }
});

function savedReference(store: ServerConfigStore): string {
  return store.fileConfig().apiKey ?? '';
}

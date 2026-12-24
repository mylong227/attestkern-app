import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { CliAuthCmds } from '../src/apps/cli/CliAuthCmds.ts';
import { CliArgReader } from '../src/apps/cli/CliArgReader.ts';
import { OpenIdClientFlow } from '../src/apps/enterprise/OpenIdClientFlow.ts';
import { OidcLoginStateStore } from '../src/apps/server/services/security/OidcLoginStateStore.ts';
import type { AuthState } from '../src/host/contracts/ports/enterprise/AuthState.ts';
import { createAttestKernel } from '../src/apps/embed/CreateAttestKernel.ts';
import { CredentialBackedModel } from '../src/apps/server/services/CredentialBackedModel.ts';
import { CliBuildConfig } from '../src/apps/cli/CliBuildConfig.ts';
import type { CliArgs } from '../src/apps/cli/ArgParser.ts';
import { ModelCatalogService } from '../src/apps/server/services/ModelCatalogService.ts';
import { ModelCredentialStore } from '../src/apps/server/services/ModelCredentialStore.ts';
import { ServerConfigStore } from '../src/apps/server/services/ServerConfigStore.ts';
import { OsCredentialBackend } from '../src/apps/server/services/security/OsCredentialBackend.ts';
import { OsDpapiCredentialStore } from '../src/apps/server/services/security/OsDpapiCredentialStore.ts';
import { SecretProvider } from '../src/apps/server/services/security/SecretProvider.ts';
import type { SecretBackend } from '../src/apps/server/services/security/SecretBackend.ts';
import { ENV } from '@attestkern/app-contracts';
import { DoctorRunner } from '../src/apps/cli/DoctorRunner.ts';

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
    const previousHome = process.env[ENV.home];
    process.env[ENV.home] = runtimeHome;
    try {
      const cliModel = new StartupModelProbe().modelFor({
        modelAdapter: 'openai', apiKey: saved.apiKey, model: 'gpt-4o-mini', baseUrl: endpoint,
      });
      assert.equal(cliModel instanceof CredentialBackedModel, true);
      assert.equal((await cliModel.generate({
        messages: [{ role: 'user', content: 'from CLI startup' }],
        tools: [],
      })).text, 'real-adapter-ok');
    } finally {
      if (previousHome === undefined) delete process.env[ENV.home];
      else process.env[ENV.home] = previousHome;
    }
    assert.equal(requests.length, 2);
    assert.equal(requests[1]?.authorization, `Bearer ${secret}`);
  } finally {
    await readerSecrets.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
    rmSync(directory, { recursive: true, force: true });
  }
});

function savedReference(store: ServerConfigStore): string {
  return store.fileConfig().apiKey ?? '';
}

test('W11 配置回滚：真实 DPAPI 新建后校验失败，恢复内存/磁盘并清掉新建密文', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-w11-rollback-'));
  const runtimeHome = runtimeHomeFor(directory);
  const credentialFile = join(runtimeHome, 'credentials', 'model-credentials.json');
  const keptSecret = `sk-w11-kept-${process.pid}-${Date.now()}-${'k'.repeat(20)}`;
  const rejectedSecret = `sk-w11-rejected-${process.pid}-${Date.now()}-${'r'.repeat(20)}`;
  const store = storeFor(directory, credentialStoreFor(directory));
  const inspect = new SecretProvider({ os: new OsCredentialBackend(new OsDpapiCredentialStore(credentialFile)) });
  try {
    await store.update({ apiKey: keptSecret, modelAdapter: 'openai', model: 'gpt-4o-mini' });
    const keptRef = store.fileConfig().apiKey ?? '';
    assert.equal(CredentialBackedModel.isReference(keptRef), true);
    const configBytesBefore = readFileSync(join(runtimeHome, 'attestkern.json'), 'utf8');
    const credentialBytesBefore = readFileSync(credentialFile, 'utf8');
    await assert.rejects(
      store.update({ apiKey: rejectedSecret, modelCircuitBreaker: 'invalid' }),
      /模型熔断|modelCircuitBreaker|布尔|boolean/i,
    );
    assert.equal(store.fileConfig().apiKey, keptRef);
    assert.equal(store.fileConfig().modelCircuitBreaker, undefined);
    assert.equal(readFileSync(join(runtimeHome, 'attestkern.json'), 'utf8'), configBytesBefore);
    assert.deepEqual(await inspect.listStatus(), [
      { reference: keptRef, configured: true, backend: 'os' },
    ]);
    assert.equal(readFileSync(credentialFile, 'utf8').includes(Buffer.from(rejectedSecret).toString('hex')), false);
    // The original handle remains valid; the rejected one was disposed rather than left active.
    await inspect.clearMemory();
    const valid = await inspect.issueHandle(keptRef);
    try {
      assert.equal(valid.use((value) => value === keptSecret), true);
    } finally {
      valid.dispose();
    }
    assert.equal(readFileSync(credentialFile, 'utf8'), credentialBytesBefore);
  } finally {
    await inspect.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('W11 配置并发：同一存储的排队更新保留各自字段与凭据，不产生孤立引用', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-w11-queue-'));
  const runtimeHome = runtimeHomeFor(directory);
  const credentialFile = join(runtimeHome, 'credentials', 'model-credentials.json');
  const store = storeFor(directory, credentialStoreFor(directory));
  const firstSecret = `sk-w11-first-${process.pid}-${Date.now()}-${'q'.repeat(22)}`;
  const secondSecret = `sk-w11-second-${process.pid}-${Date.now()}-${'z'.repeat(22)}`;
  const inspector = new SecretProvider({ os: new OsCredentialBackend(new OsDpapiCredentialStore(credentialFile)) });
  try {
    const results = await Promise.allSettled([
      store.update({ apiKey: firstSecret, model: 'first-model' }),
      store.update({ apiKey: secondSecret, model: 'second-model' }),
    ]);
    assert.equal(results.every((result) => result.status === 'fulfilled'), true, JSON.stringify(results));
    const saved = store.fileConfig();
    assert.equal(saved.model, 'second-model');
    assert.equal(CredentialBackedModel.isReference(saved.apiKey), true);
    assert.equal(saved.apiKey?.startsWith('modelcred.top.'), true);
    assert.equal(readFileSync(join(runtimeHome, 'attestkern.json'), 'utf8').includes(firstSecret), false);
    assert.equal(readFileSync(join(runtimeHome, 'attestkern.json'), 'utf8').includes(secondSecret), false);
    assert.deepEqual(await inspector.listStatus(), [
      { reference: saved.apiKey, configured: true, backend: 'os' },
    ]);
    const live = await inspector.issueHandle(saved.apiKey ?? '');
    try {
      assert.equal(live.use((value) => value === secondSecret), true);
    } finally {
      live.dispose();
    }
  } finally {
    await inspector.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('W11 配置失败：保存异常既不清退休旧密文，也不将明文残留内存或留下新句柄', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-w11-save-failure-'));
  const runtimeHome = runtimeHomeFor(directory);
  const credentialFile = join(runtimeHome, 'credentials', 'model-credentials.json');
  const store = storeFor(directory, credentialStoreFor(directory));
  const oldSecret = `sk-w11-old-${process.pid}-${Date.now()}-${'o'.repeat(24)}`;
  const rejectedSecret = `sk-w11-reject-save-${process.pid}-${Date.now()}-${'x'.repeat(24)}`;
  const inspector = new SecretProvider({ os: new OsCredentialBackend(new OsDpapiCredentialStore(credentialFile)) });
  try {
    await store.update({ apiKey: oldSecret, model: 'kept-model', modelAdapter: 'openai' });
    const oldRef = store.fileConfig().apiKey ?? '';
    assert.equal(CredentialBackedModel.isReference(oldRef), true);
    const originalBytes = readFileSync(join(runtimeHome, 'attestkern.json'), 'utf8');
    const originalOverrides = (store as unknown as { overrides: Record<string, unknown> }).overrides;
    const originalDirty = store.modelDirty();
    const realPersist = store.persist.bind(store);
    store.persist = () => { throw new Error(`simulated synchronous disk failure ${rejectedSecret}`); };
    try {
      await assert.rejects(
        store.update({ apiKey: rejectedSecret, model: 'must-not-commit' }),
        /simulated synchronous disk failure/,
      );
    } finally {
      store.persist = realPersist;
    }
    const overridesNow = (store as unknown as { overrides: Record<string, unknown> }).overrides;
    assert.equal(overridesNow, originalOverrides, 'failed commit must preserve the candidate identity');
    assert.equal(store.fileConfig().apiKey, oldRef);
    assert.equal(store.fileConfig().model, 'kept-model');
    assert.equal(store.modelDirty(), originalDirty);
    assert.equal(readFileSync(join(runtimeHome, 'attestkern.json'), 'utf8'), originalBytes);
    assert.equal(JSON.stringify(overridesNow).includes(rejectedSecret), false);
    assert.deepEqual(await inspector.listStatus(), [
      { reference: oldRef, configured: true, backend: 'os' },
    ]);
    // A subsequent legitimate save stores only its own new reference.
    await store.update({ model: 'after-failure' });
    const newConfig = readFileSync(join(runtimeHome, 'attestkern.json'), 'utf8');
    assert.equal(newConfig.includes(rejectedSecret), false);
    assert.equal((await inspector.listStatus()).length, 1);
  } finally {
    await inspector.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('W11 配置排队：DPAPI 写入期间完成的工作区操作在模型更新提交后仍然保留', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-w11-interleave-'));
  const runtimeHome = runtimeHomeFor(directory);
  const credentialFile = join(runtimeHome, 'credentials', 'model-credentials.json');
  const store = storeFor(directory, credentialStoreFor(directory));
  const secret = `sk-w11-interleave-${process.pid}-${Date.now()}-${'i'.repeat(24)}`;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let entered: () => void = () => undefined;
  const protectedStarted = new Promise<void>((resolve) => { entered = resolve; });
  const internals = store as unknown as {
    protectModelSecrets?: (next: Partial<import('../src/host/kernel/contracts.ts').FileConfig>, created: string[]) => Promise<void>;
  };
  const originalProtect = internals.protectModelSecrets?.bind(store);
  assert.ok(originalProtect !== undefined);
  internals.protectModelSecrets = async (next, created) => {
    entered();
    await gate;
    await originalProtect(next, created);
  };
  const extra = join(directory, 'extra-workspace');
  mkdirSync(extra, { recursive: true });
  const inspector = new SecretProvider({ os: new OsCredentialBackend(new OsDpapiCredentialStore(credentialFile)) });
  try {
    const pending = store.update({ apiKey: secret, model: 'queued-model', modelAdapter: 'openai' });
    await protectedStarted;
    store.addWorkspace(extra);
    release();
    await pending;
    assert.equal(store.workspaces().workspaces.includes(extra), true);
    assert.equal(store.fileConfig().model, 'queued-model');
    const persisted = JSON.parse(readFileSync(join(runtimeHome, 'attestkern.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(CredentialBackedModel.isReference(store.fileConfig().apiKey), true);
    assert.equal(JSON.stringify(persisted).includes(secret), false);
    assert.equal(JSON.stringify(persisted).includes('extra-workspace'), true);
    const restarted = storeFor(directory, credentialStoreFor(directory));
    assert.equal(restarted.workspaces().workspaces.includes(extra), true);
    assert.equal(restarted.fileConfig().apiKey, store.fileConfig().apiKey);
    assert.equal((await inspector.listStatus()).length, 1);
  } finally {
    release();
    await inspector.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('W11 探测：托管厂商引用经短期句柄真实请求 /models，结束后不保留句柄', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-w11-probe-'));
  const runtimeHome = runtimeHomeFor(directory);
  const credentialFile = join(runtimeHome, 'credentials', 'model-credentials.json');
  const secret = `sk-w11-probe-${process.pid}-${Date.now()}-${'p'.repeat(22)}`;
  const requests: Array<{ url?: string; authorization?: string }> = [];
  const server = createServer((req, res) => {
    requests.push({
      ...(req.url !== undefined ? { url: req.url } : {}),
      ...(req.headers.authorization !== undefined ? { authorization: req.headers.authorization } : {}),
    });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'w11-managed-model-a' }, { id: 'w11-managed-model-b' }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${String(address.port)}/v1`;
  const secrets = new SecretProvider({ os: new OsCredentialBackend(new OsDpapiCredentialStore(credentialFile)) });
  const credentials = new ModelCredentialStore(secrets);
  try {
    const reference = await credentials.create('provider', secret);
    const preset = {
      id: 'w11-loopback-provider',
      label: 'W11 loopback',
      adapter: 'openai' as const,
      baseUrl: endpoint,
      defaultModel: 'w11-managed-model-a',
      needsKey: true,
      models: ['fallback-only'],
      reasoningEffort: [],
      notes: 'attestkern-provider-config:openai-compatible',
    };
    const catalog = new ModelCatalogService({
      fileConfig: () => ({
        modelAdapter: 'openai',
        baseUrl: endpoint,
        model: 'w11-managed-model-a',
        providerPresets: [preset],
        providerKeys: { [preset.id]: reference },
      }),
      adapterOverride: () => undefined,
      secrets,
    });
    const result = await catalog.probe({ provider: preset.id }) as {
      providers: Array<{ id: string; configured: boolean; ok: boolean; models: string[]; source: string }>;
    };
    assert.equal(result.providers.length, 1);
    assert.equal(result.providers[0]?.configured, true);
    assert.equal(result.providers[0]?.ok, true);
    assert.equal(result.providers[0]?.source, 'models-endpoint');
    assert.deepEqual(result.providers[0]?.models, ['w11-managed-model-a', 'w11-managed-model-b']);
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.url, '/v1/models');
    assert.equal(requests[0]?.authorization, `Bearer ${secret}`);
    assert.equal(JSON.stringify(result).includes(secret), false);
    assert.equal(JSON.stringify(result).includes(reference), false);
    assert.equal((secrets as unknown as { handles: Set<unknown> }).handles.size, 0);
    const live = catalog.catalog() as {
      configs: Array<{ id: string; status: string; maskedKey?: string; models: string[] }>;
    };
    assert.equal(live.configs[0]?.id, preset.id);
    assert.equal(live.configs[0]?.status, 'ok');
    assert.deepEqual(live.configs[0]?.models, ['w11-managed-model-a', 'w11-managed-model-b']);
    assert.equal(JSON.stringify(live).includes(secret), false);
    assert.equal(JSON.stringify(live).includes(reference), false);
  } finally {
    await secrets.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
    rmSync(directory, { recursive: true, force: true });
  }
});

test('W11 AppServer：config.update 生成真实 DPAPI 引用，下一回合用该凭据访问 loopback 模型', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-w11-appserver-'));
  const runtimeHome = runtimeHomeFor(directory);
  const workspace = join(directory, 'workspace');
  const pluginsDir = join(directory, 'plugins');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(pluginsDir, { recursive: true });
  const secret = `sk-w11-appserver-${process.pid}-${Date.now()}-${'a'.repeat(22)}`;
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
      if ((JSON.parse(body) as { stream?: boolean }).stream === true) {
        res.setHeader('content-type', 'text/event-stream');
        res.write(`data: ${JSON.stringify({
          choices: [{ delta: { role: 'assistant', content: 'appserver-real-adapter-ok' }, finish_reason: 'stop' }],
        })}\n\n`);
        res.end('data: [DONE]\n\n');
      } else {
        res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'appserver-real-adapter-ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
        }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${String(address.port)}/v1`;
  const token = 'w11-appserver-token';
  const harness = await createAttestKernel({
    workspace,
    pluginsDir,
    runtimeHome,
    transport: { http: { port: 0, token } },
    allowModelOverride: true,
  });
  const rpc = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    const response = await fetch(new URL('/rpc', harness.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const body = await response.json() as { result?: T; error?: unknown };
    assert.equal(body.error, undefined, JSON.stringify(body.error));
    return body.result as T;
  };
  try {
    await rpc('config.update', { apiKey: secret, modelAdapter: 'openai', baseUrl: endpoint, model: 'gpt-4o-mini' });
    const configText = readFileSync(join(runtimeHome, 'attestkern.json'), 'utf8');
    const internals = harness.app as unknown as {
      services?: {
        secrets?: { handles?: Set<unknown> };
        secretsClosed?: boolean;
        configStore?: { fileConfig: () => { apiKey?: string } };
      };
      configStore?: { fileConfig: () => { apiKey?: string } };
    };
    const liveReference = internals.services?.configStore?.fileConfig().apiKey
      ?? internals.configStore?.fileConfig().apiKey;
    const reference = liveReference;
    assert.equal(CredentialBackedModel.isReference(reference), true);
    assert.equal(configText.includes(secret), false);
    const credentialText = readFileSync(join(runtimeHome, 'credentials', 'model-credentials.json'), 'utf8');
    assert.equal(credentialText.includes(secret), false);
    assert.equal(credentialText.includes(Buffer.from(secret).toString('hex')), false);
    const publicView = await rpc<Record<string, unknown>>('config.get', {});
    assert.equal(JSON.stringify(publicView).includes(secret), false);
    assert.equal(JSON.stringify(publicView).includes('modelcred.'), false);

    const turn = await rpc<{ threadId: string }>('turns.run', { threadId: 'w11-real-model-turn', prompt: 'hello' });
    assert.equal(turn.threadId, 'w11-real-model-turn');
    assert.equal(requests.length, 1, 'exactly one real model request');
    assert.equal(requests[0]?.url, '/v1/chat/completions');
    assert.equal(requests[0]?.authorization, `Bearer ${secret}`);
    assert.equal((requests[0]?.body as { model?: string }).model, 'gpt-4o-mini');
    const thread = await rpc<Record<string, unknown>>('threads.get', { threadId: turn.threadId });
    assert.equal(JSON.stringify(thread).includes('appserver-real-adapter-ok'), true);
    assert.equal(internals.services?.secrets?.handles?.size ?? 0, 0);
    assert.equal(internals.services?.secretsClosed, false);
  } finally {
    await harness.close();
    const internals = harness.app as unknown as { services?: { secretsClosed?: boolean } };
    assert.equal(internals.services?.secretsClosed, true);
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
    rmSync(directory, { recursive: true, force: true });
  }
});

test('W11 探测失败：缺失、解码失败或后端不可用的受管引用不发送匿名请求或伪造成功', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-w11-probe-fail-'));
  const runtimeHome = runtimeHomeFor(directory);
  const credentialFile = join(runtimeHome, 'credentials', 'model-credentials.json');
  const secret = `sk-w11-probe-backend-failure-${process.pid}-${Date.now()}-${'f'.repeat(22)}`;
  const realSecrets = new SecretProvider({ os: new OsCredentialBackend(new OsDpapiCredentialStore(credentialFile)) });
  const requests: Array<{ url?: string; authorization?: string }> = [];
  const server = createServer((req, res) => {
    requests.push({
      ...(req.url !== undefined ? { url: req.url } : {}),
      ...(req.headers.authorization !== undefined ? { authorization: req.headers.authorization } : {}),
    });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'must-not-be-probed-anonymously' }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${String(address.port)}/v1`;
  try {
    const creator = new ModelCredentialStore(realSecrets);
    const validRef = await creator.create('provider', secret);
    const damagedRef = await creator.create('provider', `${secret}-damaged`);
    const missingRef = 'modelcred.provider.' + 'b'.repeat(24);
    // Corrupt the real DPAPI ciphertext, then mix unavailable, missing and valid providers.
    const document = JSON.parse(readFileSync(credentialFile, 'utf8')) as {
      version: number;
      entries: Record<string, string>;
    };
    const key = damagedRef;
    const sealed = document.entries[key] ?? '';
    assert.ok(sealed.length > 16);
    document.entries[key] = sealed.slice(0, -1) + (sealed.endsWith('0') ? '1' : '0');
    writeFileSync(credentialFile, JSON.stringify(document));
    const noProvider = 'modelcred.provider.' + 'd'.repeat(24);
    const definitions = [
      { id: 'w11-probe-missing', ref: missingRef, ok: false },
      { id: 'w11-probe-corrupt', ref: damagedRef, ok: false },
      { id: 'w11-probe-no-secrets', ref: noProvider, ok: false },
      { id: 'w11-probe-healthy', ref: validRef, ok: true },
    ] as const;
    const presets = definitions.map((item) => ({
      id: item.id,
      label: item.id,
      adapter: 'openai' as const,
      baseUrl: endpoint,
      defaultModel: `${item.id}-fallback`,
      needsKey: true,
      models: [`${item.id}-preset-fallback`],
      reasoningEffort: [],
      notes: 'attestkern-provider-config:openai-compatible',
    }));
    const providerKeys = Object.fromEntries(definitions.map((item) => [item.id, item.ref]));
    const withSecrets = new ModelCatalogService({
      fileConfig: () => ({ modelAdapter: 'openai', baseUrl: endpoint, providerPresets: presets, providerKeys }),
      adapterOverride: () => undefined,
      secrets: realSecrets,
    });
    const missing = await withSecrets.probe({ provider: 'w11-probe-missing' }) as {
      providers: Array<{ id: string; configured: boolean; ok: boolean; source: string; error?: string; models: string[] }>;
    };
    assert.equal(missing.providers[0]?.configured, true);
    assert.equal(missing.providers[0]?.ok, false);
    assert.equal(missing.providers[0]?.source, 'none');
    assert.deepEqual(missing.providers[0]?.models, ['w11-probe-missing-preset-fallback']);
    const corrupt = await withSecrets.probe({ provider: 'w11-probe-corrupt' }) as typeof missing;
    assert.equal(corrupt.providers[0]?.configured, true);
    assert.equal(corrupt.providers[0]?.ok, false);
    assert.equal(corrupt.providers[0]?.source, 'none');
    assert.equal(JSON.stringify(corrupt).includes('must-not-be-probed-anonymously'), false);
    assert.equal(JSON.stringify(corrupt).includes('Corrupt') || JSON.stringify(corrupt).includes('decrypt'), false);
    assert.equal(requests.length, 0, 'unavailable managed credentials never become anonymous requests');
    // A missing SecretProvider is also not equivalent to an intentionally anonymous local provider.
    const noSecrets = new ModelCatalogService({
      fileConfig: () => ({ modelAdapter: 'openai', baseUrl: endpoint, providerPresets: presets, providerKeys }),
      adapterOverride: () => undefined,
      secrets: undefined,
    });
    const isolated = await noSecrets.probe({ provider: 'w11-probe-no-secrets' }) as typeof missing;
    assert.equal(isolated.providers[0]?.ok, false);
    assert.equal(isolated.providers[0]?.configured, true);
    assert.equal(requests.length, 0, 'reference without a credential host does not send anonymous requests');
    // Restore a valid DPAPI credential so a real probe can resolve and release its handle.
    document.entries[key] = sealed;
    writeFileSync(credentialFile, JSON.stringify(document));
    const all = await withSecrets.probe({}) as typeof missing;
    const definitionIds = new Set<string>(definitions.map((item) => item.id));
    assert.deepEqual(
      all.providers.filter((entry) => definitionIds.has(entry.id)).map((entry) => [entry.id, entry.ok]),
      definitions.map((item) => [item.id, item.id === 'w11-probe-corrupt' ? true : item.ok]),
    );
    assert.deepEqual(
      requests.map((request) => [request.url, request.authorization]).sort(),
      [
        ['/v1/models', `Bearer ${secret}`],
        ['/v1/models', `Bearer ${secret}-damaged`],
      ].sort(),
      'only the two restored provider credentials are probed',
    );
    assert.equal(JSON.stringify(all).includes(secret), false);
    assert.equal(JSON.stringify(all).includes('modelcred.'), false);
    assert.equal((realSecrets as unknown as { handles: Set<unknown> }).handles.size, 0);
    // Ensure cacheProbe also uses the same unavailable failure without leaking backend errors.
    const mixed = new SecretProvider({ os: (() => {
      const backend = new OsCredentialBackend(new OsDpapiCredentialStore(credentialFile));
      const original = backend.get.bind(backend);
      backend.get = async (name: string) => {
        if (name === 'modelcred.provider.' + 'e'.repeat(24)) throw new Error(`backend leak ${secret}`);
        return original(name);
      };
      return backend;
    })() as SecretBackend });
    try {
      const backendRef = 'modelcred.provider.' + 'e'.repeat(24);
      const failing = new ModelCatalogService({
        fileConfig: () => ({
          modelAdapter: 'openai', baseUrl: endpoint, providerPresets: [presets[0]!],
          providerKeys: { [presets[0]!.id]: backendRef },
        }),
        adapterOverride: () => undefined,
        secrets: mixed,
      });
      await failing.cacheProbe(presets[0]!, backendRef);
      const catalog = failing.catalog() as { configs: Array<{ status: string; error?: string }> };
      assert.equal(catalog.configs[0]?.status, 'err');
      assert.equal(JSON.stringify(failing.catalog()).includes(secret), false);
      assert.equal(JSON.stringify(failing.catalog()).includes(backendRef), false);
      assert.equal(requests.length, 2);
      assert.equal((mixed as unknown as { handles: Set<unknown> }).handles.size, 0);
    } finally {
      await mixed.close();
    }
  } finally {
    await realSecrets.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
    rmSync(directory, { recursive: true, force: true });
  }
});

test('W11 doctor：受管凭据探针用真实 DPAPI 解析一次，失败不做匿名请求或泄漏引用', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-w11-doctor-'));
  const runtimeHome = runtimeHomeFor(directory);
  const workspace = join(directory, 'workspace');
  mkdirSync(join(runtimeHome, 'plugins'), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const credentialFile = join(runtimeHome, 'credentials', 'model-credentials.json');
  const secret = `sk-w11-doctor-${process.pid}-${Date.now()}-${'d'.repeat(22)}`;
  const requests: Array<{ url?: string; authorization?: string }> = [];
  const server = createServer((req, res) => {
    requests.push({
      ...(req.url !== undefined ? { url: req.url } : {}),
      ...(req.headers.authorization !== undefined ? { authorization: req.headers.authorization } : {}),
    });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'doctor-real-model' }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${String(address.port)}/v1`;
  const secrets = new SecretProvider({ os: new OsCredentialBackend(new OsDpapiCredentialStore(credentialFile)) });
  const creator = new ModelCredentialStore(secrets);
  const oldHome = process.env[ENV.home];
  process.env[ENV.home] = runtimeHome;
  try {
    const reference = await creator.create('top', secret);
    const configPath = join(runtimeHome, 'attestkern.json');
    writeFileSync(configPath, JSON.stringify({
      modelAdapter: 'openai', baseUrl: endpoint, model: 'doctor-model',
      apiKey: reference,
      providerPresets: [{
        id: 'openai', label: 'Doctor loopback', adapter: 'openai', baseUrl: endpoint,
        defaultModel: 'doctor-model', models: ['doctor-model'], needsKey: true,
        reasoningEffort: [], notes: 'test-preset',
      }],
    }), 'utf8');
    // Doctor reaches the loopback provider with a short-lived decrypted key.
    const healthy = await DoctorRunner.runDoctor({ workspaceRoot: workspace, configPath, probeModel: true });
    assert.equal(healthy.modelProbe?.attempted, true);
    assert.equal(healthy.modelProbe?.ok, true, JSON.stringify(healthy.modelProbe));
    assert.equal(healthy.modelProbe?.detail?.includes(reference), false);
    assert.equal(JSON.stringify(healthy).includes(secret), false);
    assert.deepEqual(requests.map((request) => [request.url, request.authorization]), [
      ['/v1/models', `Bearer ${secret}`],
    ]);
    // Corrupt the DPAPI document; doctor fails closed without parser text or anonymous fallback.
    const damaged = readFileSync(credentialFile, 'utf8');
    writeFileSync(credentialFile, damaged.slice(0, -1) + (damaged.endsWith('0') ? '1' : '0'));
    const corrupt = await DoctorRunner.runDoctor({ workspaceRoot: workspace, configPath, probeModel: true });
    assert.equal(corrupt.modelProbe?.attempted, true);
    assert.equal(corrupt.modelProbe?.ok, false);
    assert.equal(corrupt.modelProbe?.detail, 'Doctor loopback 不可达：受管模型凭据暂不可用，请重新保存 API Key');
    assert.equal(JSON.stringify(corrupt).includes(reference), false);
    assert.equal(JSON.stringify(corrupt).includes('DPAPI'), false);
    assert.equal(requests.length, 1, 'doctor does not fall back to anonymous probing');
    // Restore to verify a later doctor probe can succeed again.
    writeFileSync(credentialFile, damaged);
    const restored = await DoctorRunner.runDoctor({ workspaceRoot: workspace, configPath, probeModel: true });
    assert.equal(restored.modelProbe?.ok, true);
    assert.equal(requests.length, 2);
    // A raw config with an unavailable credential must remain non-network as well.
    const plain = await DoctorRunner.runDoctor({ workspaceRoot: workspace, configPath: join(workspace, 'no-config.json'), probeModel: true });
    assert.equal(plain.modelProbe?.attempted, false);
    assert.equal(requests.length, 2);
  } finally {
    if (oldHome === undefined) delete process.env[ENV.home];
    else process.env[ENV.home] = oldHome;
    await secrets.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
    rmSync(directory, { recursive: true, force: true });
  }
});

test('W11 OIDC：DPAPI 保护完整登录中间态，真实回调核验 PKCE、state 和 nonce 后清除', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-w11-oidc-'));
  const runtimeHome = runtimeHomeFor(directory);
  const credentialFile = join(runtimeHome, 'credentials', 'oidc-login-state.json');
  const oldLegacyFile = join(runtimeHome, 'auth-state.json');
  const oldHome = process.env[ENV.home];
  process.env[ENV.home] = runtimeHome;
  const clientSecret = `w11-oidc-client-secret-${process.pid}-${Date.now()}-${'c'.repeat(24)}`;
  const clientId = 'w11-oidc-client';
  const redirectUri = 'http://127.0.0.1/oidc-callback';
  const tokenRequests: Array<Record<string, string>> = [];
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = keys.publicKey.export({ format: 'jwk' });
  const requests: Array<{ url: string; method: string; body?: string }> = [];
  const tokens = [
    ['access-token-', 'one-for-successful-callback'].join(''),
    ['access-token-', 'two-for-rejected-attempt'].join(''),
  ];
  let nextToken = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    let body = '';
    req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
    req.on('end', () => {
      requests.push({ url: url.pathname, method: req.method ?? 'GET', ...(body.length > 0 ? { body } : {}) });
      const issuer = `http://127.0.0.1:${String(serverPort())}`;
      res.setHeader('content-type', 'application/json');
      if (url.pathname === '/.well-known/openid-configuration') {
        res.end(JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
        }));
        return;
      }
      if (url.pathname === '/jwks') {
        res.end(JSON.stringify({ keys: [{ ...publicJwk, kid: 'w11', alg: 'RS256', use: 'sig' }] }));
        return;
      }
      if (url.pathname === '/token' && req.method === 'POST') {
        const parameters = Object.fromEntries(new URLSearchParams(body).entries());
        tokenRequests.push(parameters);
        const access = tokens[nextToken]!;
        nextToken += 1;
        const authorizeNonce = nonceFromLastAuthorization;
        const verified = challengeFromLastAuthorization ===
          createHash('sha256').update(parameters['code_verifier'] ?? '').digest('base64url');
        if (!verified || parameters['client_secret'] !== clientSecret) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'invalid_client' }));
          return;
        }
        const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'w11', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(JSON.stringify({
          iss: issuer, sub: 'w11-user', aud: clientId,
          nonce: nonceOverride ?? authorizeNonce,
          iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300,
        })).toString('base64url');
        const signingInput = `${header}.${payload}`;
        const signature = sign('RSA-SHA256', Buffer.from(signingInput), keys.privateKey).toString('base64url');
        res.end(JSON.stringify({
          access_token: access, token_type: 'Bearer', expires_in: 60,
          id_token: `${signingInput}.${signature}`,
        }));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  const serverPort = (): number => {
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('missing loopback address');
    return address.port;
  };
  let nonceFromLastAuthorization = '';
  let challengeFromLastAuthorization = '';
  let nonceOverride: string | undefined;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const issuer = `http://127.0.0.1:${String(serverPort())}`;
  const invoke = async (args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
    const standardOut = process.stdout.write;
    const standardError = process.stderr.write;
    let stdout = '';
    let stderr = '';
    process.stdout.write = ((chunk: string | Uint8Array): boolean => {
      stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array): boolean => {
      stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stderr.write;
    try {
      const code = await new CliAuthCmds({
        flagValue: (rest, flag) => new CliArgReader(rest).value(flag),
        createOidcFlow: () => new OpenIdClientFlow({ insecureHttp: true }),
      }).run(args);
      return { code, stdout, stderr };
    } finally {
      process.stdout.write = standardOut;
      process.stderr.write = standardError;
    }
  };
  try {
    writeFileSync(oldLegacyFile, JSON.stringify({ clientSecret: 'retired' }), 'utf8');
    const login = await invoke(['login', '--issuer', issuer, '--client-id', clientId,
      '--client-secret', clientSecret, '--redirect-uri', redirectUri, '--scope', 'openid profile']);
    assert.equal(login.code, 0);
    assert.equal(existsSync(oldLegacyFile), false, 'legacy plaintext intermediate state is removed');
    const authorizationUrl = new URL(login.stdout.split('\n\n')[1] ?? '');
    assert.equal(authorizationUrl.pathname, '/authorize');
    const state = authorizationUrl.searchParams.get('state') ?? '';
    const challenge = authorizationUrl.searchParams.get('code_challenge') ?? '';
    nonceFromLastAuthorization = authorizationUrl.searchParams.get('nonce') ?? '';
    challengeFromLastAuthorization = challenge;
    assert.equal(state.length, 32);
    assert.equal(challenge.length > 20, true);
    assert.equal(nonceFromLastAuthorization.length, 32);
    assert.equal(login.stdout.includes(clientSecret), false);
    const plainDocument = readFileSync(credentialFile, 'utf8');
    assert.equal(plainDocument.includes(state), false, 'script state must not be plaintext');
    assert.equal(plainDocument.includes(clientSecret), false, 'script client secret must not be plaintext');
    assert.equal(plainDocument.includes(nonceFromLastAuthorization), false, 'script nonce must not be plaintext');
    const freshStore = OidcLoginStateStore.openOsDpapi(runtimeHome);
    assert.ok(freshStore !== undefined);
    try {
      const saved = await freshStore.load();
      assert.ok(saved);
      assert.equal(saved.state, state);
      assert.equal(saved.clientSecret, clientSecret);
      assert.equal(saved.nonce, nonceFromLastAuthorization);
      assert.equal(saved.codeVerifier.length >= 43, true);
      assert.equal(createHash('sha256').update(saved.codeVerifier).digest('base64url'), challenge);
      assert.equal((freshStore as unknown as { secrets: { handles: Set<unknown> } }).secrets.handles.size, 0);
    } finally {
      await freshStore.close();
    }
    const rejected = await invoke(['callback', '--code', 'authorization-code', '--state', 'stale-state']);
    assert.equal(rejected.code, 1);
    assert.match(rejected.stderr, /state/u);
    assert.equal(requests.some((entry) => entry.url === '/token'), false);
    nonceOverride = 'different-nonce';
    await assert.rejects(
      () => invoke(['callback', '--code', 'authorization-code', '--state', state]),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /unexpected JWT claim value/u);
        assert.equal(error.message.includes(clientSecret), false);
        assert.equal(error.message.includes(nonceFromLastAuthorization), false);
        assert.equal(error.message.includes('different-nonce'), false);
        assert.equal(error.message.includes(tokens[0]!), false);
        return true;
      },
      'a nonce-mismatched signed id_token is rejected by the real OIDC flow',
    );
    nonceOverride = undefined;
    assert.equal(tokenRequests.length, 1);
    assert.equal(tokenRequests[0]?.['state'] ?? 'absent', 'absent', 'the OIDC state stays in the callback URL rather than the token body');
    const callback = await invoke(['callback', '--code', 'authorization-code', '--state', state]);
    assert.equal(callback.code, 0);
    assert.match(callback.stdout, /^登录成功（access_token \w{6}…\w{4}，token_type Bearer，有效期 60s）\nid_token 已获取\n$/u);
    assert.equal(callback.stdout.includes(clientSecret), false);
    assert.equal(callback.stdout.includes(nonceFromLastAuthorization), false);
    assert.equal(callback.stdout.includes(tokens[0]!), false, 'only a masked access token is printed');
    const tokenRequest = requests.find((entry) => entry.url === '/token');
    assert.ok(tokenRequest?.body !== undefined);
    const parameters = new URLSearchParams(tokenRequest.body);
    assert.equal(parameters.get('client_secret'), clientSecret);
    assert.equal(parameters.get('code'), 'authorization-code');
    assert.equal(parameters.get('redirect_uri'), redirectUri);
    assert.equal(parameters.get('client_id'), clientId);
    assert.equal(parameters.get('grant_type'), 'authorization_code');
    assert.ok((parameters.get('code_verifier') ?? '').length >= 43);
    assert.equal(callback.stderr, '');
    assert.equal(tokenRequests.length, 2, 'a nonce-mismatched response was rejected before a valid one');
    const after = OidcLoginStateStore.openOsDpapi(runtimeHome);
    assert.ok(after !== undefined);
    try {
      await assert.rejects(() => after.load(), /不存在/u);
    } finally {
      await after.close();
    }
    const replay = await invoke(['callback', '--code', 'authorization-code', '--state', state]);
    assert.equal(replay.code, 1);
    assert.match(replay.stderr, /不存在/u);
    assert.equal(requests.filter((entry) => entry.url === '/token').length, 2);
    nonceOverride = undefined;
    // A corrupted protected entry fails closed and does not send an exchange request.
    const secondLogin = await invoke(['login', '--issuer', issuer, '--client-id', clientId,
      '--client-secret', clientSecret, '--redirect-uri', redirectUri]);
    assert.equal(secondLogin.code, 0);
    const damaged = readFileSync(credentialFile, 'utf8');
    writeFileSync(credentialFile, damaged.slice(0, -1) + (damaged.endsWith('0') ? '1' : '0'), 'utf8');
    const secondState = new URL(secondLogin.stdout.split('\n\n')[1] ?? '').searchParams.get('state') ?? '';
    const corrupt = await invoke(['callback', '--code', 'authorization-code', '--state', secondState]);
    assert.equal(corrupt.code, 1);
    assert.equal(corrupt.stderr.includes(clientSecret), false);
    assert.equal(corrupt.stderr.includes('DPAPI'), false);
    assert.equal(requests.filter((entry) => entry.url === '/token').length, 2);
    // Restore the last valid protected document before testing TTL on a genuinely persisted entry.
    writeFileSync(credentialFile, damaged, 'utf8');
    // An expired already-persisted entry is rejected before discovery or exchange.
    const old = Date.now() - 11 * 60 * 1000;
    const stale: AuthState = {
      issuer, clientId, state: secondState, codeVerifier: 'pkce-verifier', createdAt: new Date(old).toISOString(),
    };
    const saveStore = OidcLoginStateStore.openOsDpapi(runtimeHome);
    assert.ok(saveStore !== undefined);
    try {
      await assert.rejects(() => saveStore.save(stale), /过期|expired|invalid timestamp/u, 'expired values cannot be newly saved');
    } finally {
      await saveStore.close();
    }
    // Only the clock advances in this probe; the expiry boundary is checked on real reads.
    const realNow = Date.now;
    const expiredSecrets = new SecretProvider({
      os: new OsCredentialBackend(new OsDpapiCredentialStore(credentialFile)),
    });
    try {
      Date.now = () => old;
      const clocked = new OidcLoginStateStore(expiredSecrets);
      await clocked.save(stale);
      Date.now = realNow;
      const denied = await invoke(['callback', '--code', 'authorization-code', '--state', secondState]);
      assert.equal(denied.code, 1);
      assert.match(denied.stderr, /过期|expired/u);
      assert.equal(denied.stderr.includes(clientSecret), false);
      assert.equal(requests.filter((entry) => entry.url === '/token').length, 2);
      // The OS entry was really persisted, but the TTL denies consumption without another exchange.
      const expiryStore = OidcLoginStateStore.openOsDpapi(runtimeHome);
      assert.ok(expiryStore !== undefined);
      try {
        await assert.rejects(() => expiryStore.load(), /过期|expired|invalid timestamp/u);
      } finally {
        await expiryStore.close();
      }
    } finally {
      Date.now = realNow;
      await expiredSecrets.close();
    }
    // Updating any secret entry in the protected document invalidates authentication as well.
    const secondDamaged = readFileSync(credentialFile, 'utf8');
    const document = JSON.parse(secondDamaged) as { entries: Record<string, string> };
    const keyName = 'oidc.login.state';
    const encrypted = document.entries[keyName];
    assert.ok(encrypted !== undefined);
    document.entries[keyName] = encrypted.slice(0, -1) + (encrypted.endsWith('0') ? '1' : '0');
    writeFileSync(credentialFile, JSON.stringify(document), 'utf8');
    const afterDamagedPath = await invoke(['callback', '--code', 'authorization-code', '--state', secondState]);
    assert.equal(afterDamagedPath.code, 1);
    assert.equal(afterDamagedPath.stderr.includes(clientSecret), false);
    assert.equal(afterDamagedPath.stderr.includes(secondState), false);
    assert.equal(requests.filter((entry) => entry.url === '/token').length, 2);
  } finally {
    if (oldHome === undefined) delete process.env[ENV.home];
    else process.env[ENV.home] = oldHome;
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

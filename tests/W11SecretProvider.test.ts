/**
 * W11 凭据统一入口的行为判据（静态/纯内存，不触达真实 OS 凭据库或网络）：
 * - OS 凭据库优先、Vault 回退；显式前缀只走指定后端；
 * - 领域只拿短期 SecretHandle：序列化/字符串/元数据不含明文，TTL 到期与释放后立即拒绝；
 * - 后端抛出的带明文错误不透传；
 * - auto 引用删除同时清两个后端，避免 Vault 旧值“复活”。
 */
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { test } from 'vitest';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import type { VaultPort } from '../src/host/kernel/contracts.ts';
import { SecretProvider } from '../src/apps/server/services/security/SecretProvider.ts';
import { SecretReference } from '../src/apps/server/services/security/SecretReference.ts';
import { SecretHandle } from '../src/apps/server/services/security/SecretHandle.ts';
import { OsCredentialBackend } from '../src/apps/server/services/security/OsCredentialBackend.ts';
import { VaultSecretBackend } from '../src/apps/server/services/security/VaultSecretBackend.ts';
import type { SecretBackend } from '../src/apps/server/services/security/SecretBackend.ts';
import type { OsCredentialStore } from '../src/apps/server/services/security/OsCredentialStore.ts';

/** 纯内存后端（判据替身）；可配置为抛错以验证脱敏。 */
class MemoryBackend implements SecretBackend {
  public readonly values = new Map<string, string>();
  public failGet: Error | undefined;
  public failSet: Error | undefined;
  public failClear: Error | undefined;
  public failClose: Error | undefined;
  public clearCalls = 0;
  public closeCalls = 0;
  public constructor(public readonly kind: 'os' | 'vault') {}
  public async get(name: string): Promise<string | undefined> {
    if (this.failGet !== undefined) throw this.failGet;
    return this.values.get(name);
  }
  public async set(name: string, value: string): Promise<void> {
    if (this.failSet !== undefined) throw this.failSet;
    this.values.set(name, value);
  }
  public async delete(name: string): Promise<boolean> {
    return this.values.delete(name);
  }
  public async list(): Promise<readonly string[]> {
    return [...this.values.keys()];
  }
  public clearMemory(): void {
    this.clearCalls += 1;
    if (this.failClear !== undefined) throw this.failClear;
  }
  public async close(): Promise<void> {
    this.closeCalls += 1;
    if (this.failClose !== undefined) throw this.failClose;
  }
}

/** 最小 VaultPort 替身，验证 Vault 适配器只做名称映射。 */
class FakeVault implements VaultPort {
  public readonly name = 'fake';
  public readonly values = new Map<string, string>();
  public async getSecret(name: string): Promise<string | undefined> {
    return this.values.get(name);
  }
  public async setSecret(name: string, value: string): Promise<void> {
    this.values.set(name, value);
  }
  public async deleteSecret(name: string): Promise<boolean> {
    return this.values.delete(name);
  }
  public async hasSecret(name: string): Promise<boolean> {
    return this.values.has(name);
  }
  public async listSecrets(): Promise<readonly string[]> {
    return [...this.values.keys()];
  }
  public async close(): Promise<void> {}
}

test('W11 凭据：OS 凭据库优先，未命中/不可用时回退 Vault', async () => {
  const os = new MemoryBackend('os');
  const vault = new MemoryBackend('vault');
  os.values.set('model.openai', 'sk-from-os-qualified');
  vault.values.set('model.openai', 'sk-from-vault-qualified');
  vault.values.set('webhook.github', 'wh-from-vault-qualified');
  const provider = new SecretProvider({ os, vault });
  const first = await provider.issueHandle('model.openai');
  assert.equal(first.reference, 'model.openai');
  assert.equal(first.metadata().backend, 'os');
  assert.equal(first.use((secret) => secret), 'sk-from-os-qualified');
  const fallback = await provider.issueHandle('vault:model.openai');
  assert.equal(fallback.metadata().backend, 'vault');
  assert.equal(fallback.use((secret) => secret), 'sk-from-vault-qualified');
  const fromVault = await provider.issueHandle('webhook.github');
  assert.equal(fromVault.metadata().backend, 'vault');
  os.failGet = new Error('dpapi unavailable');
  const fallbackAfterFailure = await provider.issueHandle('webhook.github');
  assert.equal(fallbackAfterFailure.metadata().backend, 'vault');
  assert.equal(fallbackAfterFailure.use((secret) => secret), 'wh-from-vault-qualified');
  const stillFallback = await provider.issueHandle('vault:webhook.github');
  assert.equal(stillFallback.use((secret) => secret), 'wh-from-vault-qualified');
  provider.clearMemory();
  assert.equal(os.clearCalls, 1);
  assert.equal(vault.clearCalls, 1);
  await provider.close();
  assert.equal(os.clearCalls, 2);
  assert.equal(vault.clearCalls, 2);
  assert.equal(os.closeCalls, 1);
  assert.equal(vault.closeCalls, 1);
});

test('W11 凭据：无 OS 后端时 auto 引用直接走 Vault；无任何后端明确不可用', async () => {
  const vault = new MemoryBackend('vault');
  vault.values.set('oidc.client', 'oidc-secret-qualified');
  const provider = new SecretProvider({ vault });
  const handle = await provider.issueHandle('oidc.client', { ttlMs: 1000 });
  assert.equal(handle.metadata().backend, 'vault');
  await assert.rejects(
    () => new SecretProvider({}).issueHandle('oidc.client'),
    (error: unknown) => error instanceof AppError && error.appCode === 'unavailable',
  );
});

test('W11 凭据：引用拒绝路径、明文样值与多余空白，错误不回显输入', () => {
  assert.equal(SecretReference.parse('model.openai').toString(), 'model.openai');
  assert.equal(SecretReference.parse('os:model.openai').toString(), 'os:model.openai');
  assert.equal(SecretReference.parse('vault:webhook.github').toString(), 'vault:webhook.github');
  for (const bad of ['', ' model', 'sk-very-secret\n', '../escape', 'os:', 'vault:a/b', 'a:b']) {
    assert.throws(
      () => SecretReference.parse(bad),
      (error: unknown) => error instanceof AppError && error.appCode === 'validation_failed',
    );
  }
  try {
    SecretReference.parse('sk-leak-attempt-value');
    assert.fail('应拒绝非法引用');
  } catch (error) {
    assert.ok(error instanceof AppError);
    assert.ok(!error.message.includes('sk-leak-attempt-value'));
  }
});

test('W11 凭据：句柄元数据/序列化/字符串不含明文；释放与 TTL 到期后拒绝使用', async () => {
  const secret = 'sk-secret-handle-value-9f3a';
  const os = new MemoryBackend('os');
  os.values.set('model.deepseek', secret);
  let now = 1_000;
  const provider = new SecretProvider({ os, clock: () => now });
  const handle = await provider.issueHandle('model.deepseek', { ttlMs: 5_000 });
  const metadata = handle.metadata();
  assert.deepEqual(metadata, {
    reference: 'model.deepseek',
    backend: 'os',
    issuedAt: 1_000,
    expiresAt: 6_000,
    active: true,
  });
  const serialized = `${JSON.stringify({ handle })} ${String(handle)} ${inspect(handle, { showHidden: true })}`;
  assert.ok(!serialized.includes(secret), '元数据/序列化/inspect 不应出现明文');
  assert.ok(
    !Object.keys(handle).some(
      (key) => (handle as unknown as Record<string, unknown>)[key] === secret,
    ),
  );
  assert.equal(handle.use((value) => value.length), secret.length);
  handle.dispose();
  assert.equal(handle.usable, false);
  assert.throws(
    () => handle.use(() => 'never'),
    (error: unknown) => error instanceof AppError && error.appCode === 'forbidden',
  );
  // TTL 到期（注入时钟推进）后即便未手动 dispose 也拒绝。
  const second = await provider.issueHandle('model.deepseek', { ttlMs: 5_000 });
  now = 6_000;
  assert.equal(second.usable, false);
  assert.throws(
    () => second.use(() => 'never'),
    (error: unknown) => error instanceof AppError && error.appCode === 'forbidden',
  );
  assert.equal(second.metadata().active, false);
});

test('W11 凭据：非正/非有限 TTL 被拒绝；缺失条目返回 not_found', async () => {
  const os = new MemoryBackend('os');
  const provider = new SecretProvider({ os });
  for (const ttlMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(
      () => provider.issueHandle('model.missing', { ttlMs }),
      (error: unknown) => error instanceof AppError && error.appCode === 'validation_failed',
    );
  }
  await assert.rejects(
    () => provider.issueHandle('model.missing'),
    (error: unknown) => error instanceof AppError && error.appCode === 'not_found',
  );
  assert.throws(
    () => SecretHandle.issue({
      value: 'x',
      reference: 'r',
      backend: 'os',
      ttlMs: 0,
      clock: () => 0,
    }),
    (error: unknown) => error instanceof AppError && error.appCode === 'validation_failed',
  );
});

test('W11 凭据：底层错误里的明文不透传；状态投影只有存在/缺失与后端', async () => {
  const leak = 'sk-backend-error-must-not-escape';
  const vault = new MemoryBackend('vault');
  vault.failGet = new Error(`decrypt failed for ${leak}`);
  vault.failSet = new Error(`write failed for ${leak}`);
  const broken = new SecretProvider({ vault });
  await assert.rejects(
    () => broken.issueHandle('model.openai'),
    (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.appCode, 'unavailable');
      assert.ok(!error.message.includes(leak));
      return true;
    },
  );
  await assert.rejects(
    () => broken.store('vault:model.openai', leak),
    (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.ok(!error.message.includes(leak));
      return true;
    },
  );
  const status = await broken.describe('model.openai');
  assert.deepEqual(status, { reference: 'model.openai', configured: false, backend: null });
  assert.ok(!JSON.stringify(status).includes(leak));

  const fake = new FakeVault();
  fake.values.set('model.deepseek', leak);
  const healthy = new SecretProvider({ vault: new VaultSecretBackend(fake) });
  const active = await healthy.describe('vault:model.deepseek');
  assert.deepEqual(active, { reference: 'vault:model.deepseek', configured: true, backend: 'vault' });
  const listed = await healthy.listStatus();
  assert.deepEqual(listed, [
    { reference: 'vault:model.deepseek', configured: true, backend: 'vault' },
  ]);
  const issued = await healthy.issueHandle('vault:model.deepseek');
  assert.equal(issued.use((value) => value), leak);
  healthy.clearMemory();
  await healthy.close();
});

test('W11 凭据：auto 删除同时清 OS 与 Vault，写 auto 优先 OS', async () => {
  const os = new MemoryBackend('os');
  const vault = new MemoryBackend('vault');
  vault.values.set('webhook.gh', 'old-vault-value');
  os.values.set('webhook.gh', 'old-os-value');
  const provider = new SecretProvider({ os, vault });
  assert.equal(await provider.remove('webhook.gh'), true);
  assert.equal(os.values.has('webhook.gh'), false);
  assert.equal(vault.values.has('webhook.gh'), false);
  assert.equal(await provider.remove('webhook.gh'), false);
  await provider.store('model.key', 'new-value');
  assert.equal(os.values.get('model.key'), 'new-value');
  assert.equal(vault.values.has('model.key'), false);
  // 写 auto 覆盖已有 OS 值时，必须先清掉旧 Vault 同项，防止主库不可用时旧凭据复活。
  vault.values.set('model.key', 'stale-vault-value');
  os.values.set('model.key', 'old-os-value');
  await provider.store('model.key', 'replacement-value');
  assert.equal(os.values.get('model.key'), 'replacement-value');
  assert.equal(vault.values.has('model.key'), false);
  os.failGet = new Error('dpapi unavailable');
  await assert.rejects(
    () => provider.issueHandle('model.key'),
    (error: unknown) => error instanceof AppError && error.appCode === 'unavailable',
  );
  os.failGet = undefined;
  await provider.store('vault:model.key', 'new-vault-value');
  assert.equal(vault.values.get('model.key'), 'new-vault-value');
  await assert.rejects(
    () => provider.store('model.key', ''),
    (error: unknown) => error instanceof AppError && error.appCode === 'validation_failed',
  );
});

test('W11 凭据：OsCredentialBackend 仅做端口适配（不缓存值）', async () => {
  const store: OsCredentialStore = {
    get: async (name) => (name === 'oidc.client' ? 'oidc-port-value' : undefined),
    set: async () => {},
    delete: async () => true,
    list: async () => ['oidc.client'],
  };
  const backend = new OsCredentialBackend(store);
  assert.equal(backend.kind, 'os');
  assert.equal(await backend.get('oidc.client'), 'oidc-port-value');
  assert.equal(await backend.get('absent'), undefined);
  assert.deepEqual(await backend.list(), ['oidc.client']);
  backend.clearMemory();
  await backend.close();
});

test('W11 凭据：清理失败仍释放其余句柄并继续清两个后端，脱敏后报告可用性错误', async () => {
  const secret = 'sk-cleanup-failure-must-not-escape';
  const os = new MemoryBackend('os');
  const vault = new MemoryBackend('vault');
  os.values.set('model.one', secret);
  vault.values.set('webhook.two', secret);
  os.failClear = new Error(`leaked ${secret}`);
  const provider = new SecretProvider({ os, vault });
  const first = await provider.issueHandle('model.one');
  const second = await provider.issueHandle('webhook.two');
  assert.throws(() => provider.clearMemory(), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.appCode, 'unavailable');
    assert.equal(error.message.includes(secret), false);
    return true;
  });
  assert.equal(first.usable, false);
  assert.equal(second.usable, false);
  assert.equal(os.clearCalls, 1);
  assert.equal(vault.clearCalls, 1, 'a failing OS clear must not skip clearing the vault backend');
  assert.equal(provider['handles'].size, 0);
});

test('W11 凭据：close 在清理/某一后端故障时仍尝试关闭其余后端且不传播原始错误', async () => {
  const secret = 'sk-close-failure-must-not-escape';
  const os = new MemoryBackend('os');
  const vault = new MemoryBackend('vault');
  os.values.set('model.one', secret);
  os.failClear = new Error(`clear leaked ${secret}`);
  os.failClose = new Error(`close leaked ${secret}`);
  vault.failClose = new Error(`vault close leaked ${secret}`);
  const provider = new SecretProvider({ os, vault });
  const handle = await provider.issueHandle('model.one');
  await assert.rejects(() => provider.close(), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.appCode, 'unavailable');
    assert.equal(error.message.includes(secret), false);
    return true;
  });
  assert.equal(handle.usable, false);
  assert.equal(os.closeCalls, 1);
  assert.equal(vault.closeCalls, 1, 'an OS close failure must not skip closing the vault backend');
});

test('W11 凭据：个别句柄释放回调失败不会阻止释放其余句柄与清理两个后端', async () => {
  const os = new MemoryBackend('os');
  const vault = new MemoryBackend('vault');
  os.values.set('model.one', 'sk-one-handle');
  vault.values.set('webhook.two', 'sk-two-handle');
  const provider = new SecretProvider({ os, vault });
  const first = await provider.issueHandle('model.one');
  const second = await provider.issueHandle('vault:webhook.two');
  const originalDispose = first.dispose.bind(first);
  first.dispose = () => { originalDispose(); throw new Error('dispose callback failed with sk-one-handle'); };
  assert.throws(() => provider.clearMemory(), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.appCode, 'unavailable');
    assert.equal(error.message.includes('sk-one-handle'), false);
    return true;
  });
  assert.equal(first.usable, false);
  assert.equal(second.usable, false);
  assert.equal(os.clearCalls, 1);
  assert.equal(vault.clearCalls, 1);
  assert.equal((provider as unknown as { handles: Set<SecretHandle> }).handles.size, 0);
});

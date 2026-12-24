import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { OsDpapiCredentialStore } from '../src/apps/server/services/security/OsDpapiCredentialStore.ts';

test('W11 OS 凭据库：真实 DPAPI 只落密文、重启可读、删除后不可恢复，明文不进入文件', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-w11-dpapi-'));
  const file = join(dir, 'credentials.json');
  const secret = `sentinel-${process.pid}-${Date.now()}`;
  try {
    const first = new OsDpapiCredentialStore(file);
    await first.set('model.openai', secret);
    const persisted = readFileSync(file, 'utf8');
    assert.equal(persisted.includes(secret), false, '密文文件不能出现明文凭据');
    assert.equal((JSON.parse(persisted) as { version: number }).version, 1, '存储文件是严格 JSON');
    const second = new OsDpapiCredentialStore(file);
    assert.equal(await second.get('model.openai'), secret, '同一 Windows 用户的新实例应解密同一凭据');
    assert.deepEqual(await second.list(), ['model.openai']);
    assert.equal(await second.delete('model.openai'), true);
    assert.equal(await second.get('model.openai'), undefined);
    assert.equal(await second.delete('model.openai'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('W11 OS 凭据库：篡改密文、坏JSON与非法名称均 fail-closed 且不回显密文', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-w11-dpapi-invalid-'));
  const file = join(dir, 'credentials.json');
  const secret = `sentinel-invalid-${process.pid}-${Date.now()}`;
  try {
    const store = new OsDpapiCredentialStore(file);
    await store.set('model.openai', secret);
    const document = JSON.parse(readFileSync(file, 'utf8')) as { version: number; entries: Record<string, string> };
    const ciphertext = document.entries['model.openai']!;
    assert.equal(typeof ciphertext, 'string');
    assert.ok(ciphertext.length >= 16, '必须实际生成 DPAPI 密文');
    assert.equal(ciphertext.includes(secret), false);
    const corrupted = `${ciphertext.slice(0, -1)}${ciphertext.endsWith('0') ? '1' : '0'}`;
    writeFileSync(file, JSON.stringify({ version: 1, entries: { 'model.openai': corrupted } }));
    await assert.rejects(() => store.get('model.openai'), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message.includes(secret), false);
      assert.equal(error.message.includes('sentinel'), false);
      return true;
    });
    writeFileSync(file, '{bad json ' + secret);
    await assert.rejects(() => store.list(), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message.includes(secret), false);
      return true;
    });
    await assert.rejects(() => store.get('../escape'), /Invalid credential name/u);
    await assert.rejects(() => store.set('constructor', ''), /Invalid credential value/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

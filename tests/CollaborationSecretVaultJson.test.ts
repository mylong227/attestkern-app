import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { CollaborationSecretVault } from '../src/apps/server/services/collaboration/CollaborationSecretVault.ts';

function sealedFixture(directory: string, plaintext: string): { readonly keyFile: string; readonly dataFile: string } {
  mkdirSync(directory, { recursive: true });
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const keyFile = join(directory, 'webhook-secrets.key');
  const dataFile = join(directory, 'webhook-secrets.json');
  writeFileSync(keyFile, key);
  writeFileSync(dataFile, JSON.stringify({ iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }));
  return { keyFile, dataFile };
}

test('secret vault authenticates but does not turn non-object decrypted JSON into webhook IDs', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-secret-vault-shape-'));
  try {
    const marker = 'vault-authenticated-plaintext-sentinel';
    // These are legitimately authenticated envelopes but not maps written by set()/persist().
    const wrongShapes: readonly [string, string][] = [
      ['array values', JSON.stringify([marker, 'second-secret'])],
      ['string characters', JSON.stringify(marker)],
      ['number', JSON.stringify(7)],
      ['boolean', JSON.stringify(true)],
      ['null', JSON.stringify(null)],
    ];
    for (const [label, plaintext] of wrongShapes) {
      const vaultDir = join(root, label.replaceAll(' ', '-'));
      const { keyFile, dataFile } = sealedFixture(vaultDir, plaintext);
      const keyBytes = readFileSync(keyFile);
      const dataBytes = readFileSync(dataFile);
      const vault = new CollaborationSecretVault(vaultDir);
      const probeIds = ['0', '1', '2', 'v', 'a', 'u', 't', 'n', '7', marker];
      for (const id of probeIds) assert.equal(vault.get(id), undefined, `${label}: ${id}`);
      assert.deepEqual(readFileSync(keyFile), keyBytes, 'loading a malformed payload must not rotate the key');
      assert.deepEqual(readFileSync(dataFile), dataBytes, 'loading a malformed payload must not rewrite the sealed bytes');
      // A subsequent owner write is based on an empty in-memory map and persists canonical JSON.
      vault.set('new-webhook', 'new-secret');
      assert.equal(vault.get('new-webhook'), 'new-secret');
      assert.equal(vault.get('0'), undefined);
      assert.equal(new CollaborationSecretVault(vaultDir).get('new-webhook'), 'new-secret');
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('secret vault keeps valid string entries across restart, skips only invalid values, and fails open on malformed or unauthenticated data', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-secret-vault-roundtrip-'));
  try {
    const dir = join(root, 'roundtrip');
    const writer = new CollaborationSecretVault(dir);
    writer.set('webhook-one', 'first-secret');
    writer.set('webhook-two', 'second-secret');
    const sealed = readFileSync(join(dir, 'webhook-secrets.json'), 'utf8');
    assert.equal(sealed.includes('first-secret'), false);
    assert.equal(sealed.includes('second-secret'), false);
    const reopened = new CollaborationSecretVault(dir);
    assert.equal(reopened.get('webhook-one'), 'first-secret');
    assert.equal(reopened.get('webhook-two'), 'second-secret');
    assert.deepEqual(readFileSync(join(dir, 'webhook-secrets.json'), 'utf8'), sealed, 'valid read-only load keeps bytes');
    reopened.delete('webhook-one');
    assert.equal(reopened.get('webhook-one'), undefined);
    assert.equal(new CollaborationSecretVault(dir).get('webhook-one'), undefined);
    assert.equal(new CollaborationSecretVault(dir).get('webhook-two'), 'second-secret');

    const mixedDir = join(root, 'mixed');
    const mixedData = JSON.stringify({ 'webhook-valid': 'usable-secret', badNumber: 7, badNull: null, badArray: ['x'], badObject: { text: 'x' } });
    const mixed = sealedFixture(mixedDir, mixedData);
    const mixedBytes = readFileSync(mixed.dataFile);
    const mixedVault = new CollaborationSecretVault(mixedDir);
    assert.equal(mixedVault.get('webhook-valid'), 'usable-secret');
    for (const id of ['badNumber', 'badNull', 'badArray', 'badObject', '0']) assert.equal(mixedVault.get(id), undefined, id);
    assert.deepEqual(readFileSync(mixed.dataFile), mixedBytes);

    for (const [label, body] of [['array envelope', '[]'], ['string envelope', '"sealed-sentinel"'], ['null envelope', 'null']] as const) {
      const badDir = join(root, label.replaceAll(' ', '-'));
      mkdirSync(badDir);
      writeFileSync(join(badDir, 'webhook-secrets.key'), randomBytes(32));
      writeFileSync(join(badDir, 'webhook-secrets.json'), body);
      const vault = new CollaborationSecretVault(badDir);
      assert.equal(vault.get('0'), undefined, label);
      assert.equal(vault.get('iv'), undefined, label);
      assert.equal(readFileSync(join(badDir, 'webhook-secrets.json'), 'utf8'), body);
    }
    // A changed ciphertext/tag is rejected even when its shape looks authentic.
    const tampered = JSON.parse(sealed) as { iv: string; tag: string; data: string };
    tampered.tag = randomBytes(16).toString('base64');
    writeFileSync(join(dir, 'webhook-secrets.json'), JSON.stringify(tampered));
    assert.equal(new CollaborationSecretVault(dir).get('webhook-two'), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

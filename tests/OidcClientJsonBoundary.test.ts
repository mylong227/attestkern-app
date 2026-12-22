import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { OidcClient } from '../src/apps/enterprise/OidcClient.ts';
import { AppText } from '../src/apps/i18n/AppText.ts';

function encoded(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

test('OIDC JWT decoding rejects malformed and non-object segments without exposing parser text or input fragments', () => {
  const client = new OidcClient();
  const marker = 'oidc-jwt-secret-marker';
  const validHeader = encoded(JSON.stringify({ alg: 'RS256', kid: 'key-1' }));
  const validPayload = encoded(JSON.stringify({ sub: 'subject-1', iss: 'https://idp.invalid' }));
  const invalidJsonSegments = [
    `bad-json-${marker}`,
    `{"sub":"${marker}"`,
    `{"sub":"${marker}"} trailing`,
    `"${marker}\\q"`,
    `\ufeff{"sub":"${marker}"}`,
    '',
  ];
  for (const bad of invalidJsonSegments) {
    for (const token of [
      `${encoded(bad)}.${validPayload}.signature`,
      `${validHeader}.${encoded(bad)}.signature`,
    ]) {
      assert.throws(
        () => client.decodeJwt(token),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error.message, AppText.t('非法 JWT：头部或载荷无法解析'));
          assert.equal(error.message.includes(marker), false);
          assert.equal(/Unexpected|position|column|token|escape|JSON at/iu.test(error.message), false);
          return true;
        },
      );
    }
  }
  const invalidShapes = ['[]', '["array-secret-marker"]', 'null', 'true', '42', '"scalar"'];
  for (const bad of invalidShapes) {
    for (const token of [
      `${encoded(bad)}.${validPayload}.signature`,
      `${validHeader}.${encoded(bad)}.signature`,
    ]) {
      assert.throws(
        () => client.decodeJwt(token),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error.message, AppText.t('非法 JWT：头部或载荷必须是对象'));
          assert.equal(error.message.includes('array-secret-marker'), false);
          return true;
        },
      );
    }
  }
  // Existing wrong segment count, valid object decoding, and signature-verified path remain unchanged.
  assert.throws(() => client.decodeJwt('not-a-jwt'), /段数不为 3/u);
  const valid = client.decodeJwt(`${validHeader}.${validPayload}.signature`);
  assert.deepEqual(valid, {
    header: { alg: 'RS256', kid: 'key-1' },
    payload: { sub: 'subject-1', iss: 'https://idp.invalid' },
    signature: 'signature',
    signingInput: `${validHeader}.${validPayload}`,
  });
});

test('OIDC auth state rejects malformed or non-object JSON with fixed errors while retaining persisted bytes and valid-state checks', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-oidc-state-json-'));
  try {
    const client = new OidcClient();
    const file = join(root, 'auth-state.json');
    const marker = 'oidc-state-secret-marker';
    for (const raw of [
      `bad-json-${marker}`,
      `{"clientSecret":"${marker}"`,
      `{"issuer":"https://idp.invalid"} ${marker}`,
      `"${marker}\\q"`,
      `\ufeff{"issuer":"https://idp.invalid"}`,
      '',
    ]) {
      writeFileSync(file, raw, 'utf8');
      assert.throws(
        () => client.readAuthState(file),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error.message, AppText.t('auth state 形状非法：JSON 无法解析'));
          assert.equal(error.message.includes(marker), false);
          assert.equal(/Unexpected|position|column|token|escape|JSON at/iu.test(error.message), false);
          return true;
        },
      );
      assert.equal(readFileSync(file, 'utf8'), raw, 'malformed auth state files are never rewritten by reads');
    }
    for (const shape of ['[]', '["auth-array-marker"]', 'null', '"valid-state-text"', '7', 'true']) {
      writeFileSync(file, shape, 'utf8');
      assert.throws(
        () => client.readAuthState(file),
        (error: unknown) => error instanceof Error && error.message.endsWith(AppText.t('auth state 形状非法：不是对象')),
        shape,
      );
      assert.equal(readFileSync(file, 'utf8'), shape);
    }
    const valid = {
      issuer: 'https://idp.invalid', clientId: 'client-one', clientSecret: 'private-marker',
      redirectUri: 'http://127.0.0.1/callback', scope: 'openid profile',
      state: 'expected-state', nonce: 'expected-nonce', codeVerifier: 'pkce-verifier',
      createdAt: new Date().toISOString(),
    };
    writeFileSync(file, JSON.stringify(valid), 'utf8');
    assert.deepEqual(client.readAuthState(file), valid);
    assert.equal(readFileSync(file, 'utf8'), JSON.stringify(valid), 'valid reads are non-mutating');
    const missing = join(root, 'missing.json');
    assert.throws(() => client.readAuthState(missing),
      (error: unknown) => error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT');
    const stale = { ...valid, createdAt: new Date(Date.now() - 11 * 60 * 1000).toISOString() };
    writeFileSync(file, JSON.stringify(stale), 'utf8');
    assert.throws(() => client.readAuthState(file), /已过期|has expired/u);
    const invalid = { ...valid, createdAt: 'not-a-date' };
    writeFileSync(file, JSON.stringify(invalid), 'utf8');
    assert.throws(() => client.readAuthState(file), /已过期|has expired/u);
    const missingFields = { issuer: valid.issuer, clientId: valid.clientId };
    writeFileSync(file, JSON.stringify(missingFields), 'utf8');
    assert.throws(() => client.readAuthState(file), /缺少 issuer|missing issuer/u);
    // The owned write path still produces a readable intermediate state and a fresh file can be read back.
    const fresh = { ...valid, createdAt: new Date().toISOString() };
    client.writeAuthState(file, fresh);
    assert.deepEqual(client.readAuthState(file), fresh);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { EvolutionCommand } from '../src/apps/cli/EvolutionCommand.ts';
import { Ed25519AgentIdentity } from '../src/host/kernel/adapters-misc.ts';
import { HashChainPromotionLedger } from '../src/host/kernel/evolution.ts';
import { ProvenanceIssuer } from '../src/host/kernel/platform.ts';

async function captureCli(run: () => Promise<number>): Promise<{ code: number; stdout: string; stderr: string }> {
  const originalStdout = process.stdout.write;
  const originalStderr = process.stderr.write;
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
    return { code: await run(), stdout, stderr };
  } finally {
    process.stdout.write = originalStdout;
    process.stderr.write = originalStderr;
  }
}

test('lineage verify keeps syntax failures separate from a readable malformed certificate verdict', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-lineage-json-'));
  try {
    const marker = 'lineage-json-secret-marker';
    const file = join(root, 'certificate.json');
    const syntaxCases = [
      `bad-json-${marker}`,
      `{"version":1,"pack":{"name":"${marker}"`,
      `{"version":1} ${marker}`,
      `{"version":1,"secret":"${marker}\\q"}`,
      `\ufeff{"version":1,"secret":"${marker}"}`,
      '',
      '   \n\t',
    ];
    for (const raw of syntaxCases) {
      writeFileSync(file, raw, 'utf8');
      const result = await captureCli(() => new EvolutionCommand().run(['lineage', '--verify', file, '--json']));
      assert.equal(result.code, 1, raw);
      assert.equal(result.stdout, '', raw);
      assert.equal(result.stderr, `无法读取证书 ${file}：证书文件不是合法 JSON\n`, raw);
      assert.equal(result.stderr.includes(marker), false, raw);
      assert.equal(/Unexpected|SyntaxError|position|column|token|escape|JSON at/iu.test(result.stderr), false, raw);
      assert.equal(readFileSync(file, 'utf8'), raw, 'decode errors do not rewrite the certificate');
    }
    // These valid JSON values reach unchanged verifier shape checks, not the file decode error.
    for (const raw of ['null', '[]', '7', 'true', `"${marker}"`]) {
      writeFileSync(file, raw, 'utf8');
      const result = await captureCli(() => new EvolutionCommand().run(['lineage', '--verify', file, '--json']));
      assert.equal(result.code, 1, raw);
      const verdict = JSON.parse(result.stdout) as { ok: boolean; codes: string[]; signatureChecked: boolean };
      assert.equal(verdict.ok, false, raw);
      assert.deepEqual(verdict.codes, ['malformed-certificate'], raw);
      assert.equal(verdict.signatureChecked, false, raw);
      assert.equal(result.stderr.includes('证书文件不是合法 JSON'), false, raw);
      assert.equal(result.stderr.includes(marker), false, raw);
      assert.equal(readFileSync(file, 'utf8'), raw);
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('lineage verify preserves I/O diagnostics and valid signed provenance verdicts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-lineage-valid-'));
  try {
    const missing = join(root, 'missing.json');
    const absent = await captureCli(() => new EvolutionCommand().run(['lineage', '--verify', missing]));
    assert.equal(absent.code, 1);
    assert.equal(absent.stdout, '');
    assert.equal(absent.stderr.includes('无法读取证书'), true);
    assert.equal(absent.stderr.includes('ENOENT'), true);
    assert.equal(absent.stderr.includes('证书文件不是合法 JSON'), false);

    // Build a real provenance certificate backed by the kernel ledger, signed by a test identity.
    const ledger = new HashChainPromotionLedger();
    ledger.append({ name: 'skill-a', source: 'registry' });
    const identity = new Ed25519AgentIdentity({ agentRuntimeId: 'lineage-json-test' });
    const certificate = new ProvenanceIssuer(ledger).build({
      packName: 'json-boundary-pack',
      issuedAt: '2026-12-22T00:00:00.000Z',
      assets: [{ name: 'skill-a' }, { name: 'unproven-skill' }],
      identity,
    });
    const file = join(root, 'signed.json');
    const raw = JSON.stringify(certificate);
    writeFileSync(file, raw, 'utf8');
    const verified = await captureCli(async () => {
      const result = await new EvolutionCommand().run([
        'lineage', '--verify', file, '--trust', identity.publicKeySsh(), '--json',
      ]);
      return result;
    });
    assert.equal(verified.code, 0);
    const verdict = JSON.parse(verified.stdout) as {
      ok: boolean; problems: string[]; codes: string[]; signatureChecked: boolean;
      assets: Array<{ name: string; origin: string; recomputed: boolean }>;
    };
    assert.equal(verdict.ok, true);
    assert.equal(verdict.signatureChecked, true);
    assert.deepEqual(verdict.codes, []);
    assert.deepEqual(verdict.problems, []);
    assert.equal(verdict.assets.find((asset) => asset.name === 'skill-a')?.origin, 'ledger-promotion');
    assert.equal(verdict.assets.find((asset) => asset.name === 'skill-a')?.recomputed, true);
    assert.equal(verdict.assets.find((asset) => asset.name === 'unproven-skill')?.origin, 'unproven');
    assert.equal(readFileSync(file, 'utf8'), raw, 'verification reads without rewriting the signed certificate');
    assert.equal(verified.stderr.includes('证书文件不是合法 JSON'), false);

    const human = await captureCli(() => new EvolutionCommand().run([
      'lineage', '--verify', file, '--trust', identity.publicKeySsh(),
    ]));
    assert.equal(human.code, 0);
    assert.match(human.stdout, /^复核 .*：合格/u);
    assert.match(human.stdout, /已验签/u);

    // A tampered signature remains a verifier verdict (not a decode/read failure).
    const tampered = { ...certificate, issuer: { ...certificate.issuer!, signatureEd25519: Buffer.alloc(64).toString('base64') } };
    const tamperedFile = join(root, 'tampered.json');
    writeFileSync(tamperedFile, JSON.stringify(tampered), 'utf8');
    const tamperedResult = await captureCli(() => new EvolutionCommand().run([
      'lineage', '--verify', tamperedFile, '--trust', identity.publicKeySsh(), '--json',
    ]));
    assert.equal(tamperedResult.code, 1);
    const tamperedVerdict = JSON.parse(tamperedResult.stdout) as { ok: boolean; codes: string[]; signatureChecked: boolean };
    assert.equal(tamperedVerdict.ok, false);
    assert.equal(tamperedVerdict.signatureChecked, true);
    assert.equal(tamperedVerdict.codes.includes('signature-invalid'), true);
    assert.equal(tamperedResult.stderr.includes('证书文件不是合法 JSON'), false);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

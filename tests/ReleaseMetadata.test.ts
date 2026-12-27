import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'vitest';
import { ReleaseMetadataCodec, type ReleaseMetadata } from '../scripts/release/ReleaseMetadata.ts';
import { ReleasePackageSet } from '../scripts/release/ReleasePackageSet.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

const root = resolve(import.meta.dirname, '..');
const metadata = (): ReleaseMetadata => ReleaseMetadataCodec.parse(readFileSync(join(root, 'config/release/release-metadata.json'), 'utf8'), 'fixture');

test('release versions unify app, web, desktop, contracts and metadata on the existing alpha release', () => {
  const current = metadata();
  assert.equal(current.version, '0.6.0-alpha.5');
  assert.equal(current.contracts.version, current.version);
  assert.equal(current.runtime.packageManager, 'npm@11.19.1');
  for (const file of ['package.json', 'web/package.json', 'desktop/package.json', 'packages/contracts/package.json']) {
    assert.equal((JSON.parse(readFileSync(join(root, file), 'utf8')) as { version: string }).version, current.version, file);
  }
  assert.equal(readFileSync(join(root, '.node-version'), 'utf8').trim(), current.runtime.node);
  for (const file of ['.github/workflows/verify.yml', '.github/workflows/nightly.yml', '.github/workflows/verify-unix.yml']) {
    assert.match(readFileSync(join(root, file), 'utf8'), /node-version: '22\.18\.0'/u, file);
  }
});

test('metadata parser fails closed on unknown fields, schema drift, and broken kernel links', () => {
  const broken = { ...metadata(), version: '0.6.0-alpha.6' };
  assert.throws(() => ReleaseMetadataCodec.validate(broken, 'fixture'), /contracts\.version|kernel\.version|kernel\.dependency/u);
  assert.throws(() => ReleaseMetadataCodec.validate({ ...metadata(), schemaVersion: 2 }, 'fixture'), /only schemaVersion 1/u);
  assert.throws(() => ReleaseMetadataCodec.validate({ ...metadata(), extra: true }, 'fixture'), /unknown field extra/u);
  assert.throws(() => ReleaseMetadataCodec.validate({
    ...metadata(), migration: { minimumSupportedSchemaVersion: 4, latestSchemaVersion: 3 },
  }, 'fixture'), /migration range/u);
});

test('metadata check detects package version drift and reports the lock migration without false pass', () => {
  const temp = mkdtempSync(join(tmpdir(), 'attestkern-release-check-'));
  try {
    for (const path of ['package.json', 'package-lock.json', 'web/package.json', 'desktop/package.json', 'desktop/desktop.config.json',
      'packages/contracts/package.json', 'config/release', '.node-version', '.github/workflows', 'src/apps/server/storage/migrations',
      'vendor/attestkern-kernel-0.1.0-alpha.66.tgz']) {
      cpSync(join(root, path), join(temp, path), { recursive: true });
    }
    const initial = new ReleasePackageSet(temp).check();
    assert.deepEqual(initial.errors, []);
    assert.equal(initial.ok, true);
    assert.deepEqual(initial.pending, []);
    writeFileSync(join(temp, 'package-lock.json'), readFileSync(join(temp, 'package-lock.json'), 'utf8').replace('"node_modules/@attestkern/app-desktop"', '"node_modules/@attestkern/app-desktop-absent"'));
    assert.ok(new ReleasePackageSet(temp).check().errors.some((error) => error.includes('hoisted desktop workspace link')));
    cpSync(join(root, 'package-lock.json'), join(temp, 'package-lock.json'));
    writeFileSync(join(temp, 'desktop/package-lock.json'), '{}');
    assert.ok(new ReleasePackageSet(temp).check().errors.some((error) => error.includes('second lock')));
    writeFileSync(join(temp, 'desktop/package.json'), readFileSync(join(temp, 'desktop/package.json'), 'utf8').replace('"version": "0.6.0-alpha.5"', '"version": "0.6.0-alpha.4"'));
    const drifted = new ReleasePackageSet(temp).check();
    assert.ok(drifted.errors.some((error) => error.includes('desktop version differs')));
    writeFileSync(join(temp, 'src/apps/server/storage/migrations/0004_gap.sql'), 'SELECT 1;');
    assert.ok(new ReleasePackageSet(temp).check().errors.some((error) => error.includes('migration.latestSchemaVersion')));
  } finally {
    rmRfSync(temp);
  }
});

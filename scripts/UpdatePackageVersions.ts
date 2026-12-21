#!/usr/bin/env node
/** The only release version writer: synchronize app manifests + metadata, never edit generated locks by hand. */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ReleasePackageSet } from './release/ReleasePackageSet.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
if (args.length === 0 || args.length > 2 || !['check', 'set'].includes(args[0] ?? '') || (args[0] === 'check' && args.length !== 1)) {
  process.stderr.write('Usage: node scripts/UpdatePackageVersions.ts check | set <semver>\n');
  process.exit(2);
}
const set = new ReleasePackageSet(root);
try {
  if (args[0] === 'check') {
    const result = set.check();
    for (const error of result.errors) process.stderr.write(`${error}\n`);
    process.exit(result.ok ? 0 : 1);
  }
  const version = args[1] ?? '';
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.test(version)) {
    throw new Error('version must be a plain semantic version without build metadata');
  }
  set.sync(version);
  process.stdout.write('Updated release metadata and version fields. Regenerate lockfiles with npm install --package-lock-only --ignore-scripts at an allowed validation point.\n');
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}

#!/usr/bin/env node
/** Verify release metadata, package versions, update channel, and the migration range. Never writes. */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ReleasePackageSet } from './release/ReleasePackageSet.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const result = new ReleasePackageSet(root).check();
for (const error of result.errors) process.stderr.write(`release metadata: ${error}\n`);
for (const action of result.pending) process.stdout.write(`release metadata deferred until validation gate: ${action}\n`);
if (process.argv.includes('--require-single-lock') && result.pending.length > 0) {
  process.stderr.write('release metadata: single-lock requirement pending\n');
  process.exit(1);
}
if (!result.ok) process.exit(1);
process.stdout.write(`release metadata OK (${result.pending.length} deferred lockfile action${result.pending.length === 1 ? '' : 's'})\n`);

#!/usr/bin/env node
/** Exercises forward migration from the oldest supported schema, backup/restore, and future-schema rejection. */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UpgradeVerifier } from './release/UpgradeVerifier.ts';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
try {
  const report = await new UpgradeVerifier(appRoot).verify();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
}

#!/usr/bin/env node
/** Run every compiler project without passing through a shell. Existing tsc binary remains the compiler. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
if (!existsSync(tsc)) {
  process.stderr.write('typecheck: typescript compiler is not installed\n');
  process.exit(1);
}
const projects = ['tsconfig.json', 'web/tsconfig.json', 'desktop/tsconfig.json', 'scripts/tsconfig.json', 'tsconfig.tests.json', 'tsconfig.contracts.json'];
for (const project of projects) {
  process.stdout.write(`typecheck ${project}\n`);
  const result = spawnSync(process.execPath, [tsc, '-p', project, '--noEmit'], { cwd: root, stdio: 'inherit', timeout: 10 * 60_000 });
  if (result.error !== undefined || result.status !== 0) {
    process.stderr.write(`typecheck failed: ${project} (${result.error?.message ?? `exit ${String(result.status)}`})\n`);
    process.exit(1);
  }
}

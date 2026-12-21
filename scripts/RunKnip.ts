#!/usr/bin/env node
/** Execute the repository's configured knip entrypoint directly, preserving its exit status. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const knip = join(root, 'node_modules', 'knip', 'bin', 'knip.js');
if (!existsSync(knip)) {
  process.stderr.write('unused-static: knip is not installed\n');
  process.exit(1);
}
const result = spawnSync(process.execPath, [knip], { cwd: root, stdio: 'inherit', timeout: 8 * 60_000 });
process.exit(result.error !== undefined ? 1 : result.status ?? 1);

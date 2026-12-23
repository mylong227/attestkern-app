// Fixed allowlist bridge to the desktop package's own declared commands. Never accepts arbitrary shell text.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const commands = { test: ['test'], build: ['build'], 'dist:ci': ['dist:ci'] };
const command = process.argv[2] ?? 'test';
const target = commands[command];
if (target === undefined) {
  process.stderr.write(`desktop bridge: allowed commands are ${Object.keys(commands).join(', ')}\n`);
  process.exit(2);
}
if (!existsSync(join(root, 'node_modules', 'electron-builder', 'package.json'))
  && !existsSync(join(root, 'desktop', 'node_modules', 'electron-builder', 'package.json'))) {
  process.stderr.write('desktop bridge: desktop dependencies are not installed; install dependencies at validation before running this layer\n');
  process.exit(1);
}
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const result = spawnSync(npm, ['--prefix', 'desktop', 'run', ...target], {
  cwd: root, stdio: 'inherit', shell: process.platform === 'win32',
});
if (result.error !== undefined) {
  process.stderr.write(`desktop bridge: ${result.error.message}\n`);
  process.exit(1);
}
process.exit(result.status ?? 1);

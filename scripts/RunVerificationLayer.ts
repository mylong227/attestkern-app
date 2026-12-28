#!/usr/bin/env node
/** Execute exactly one declared layer. Missing opt-ins are skipped with a reason; missing dependencies fail closed. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ReleasePackageSet } from './release/ReleasePackageSet.ts';
import { VerificationCatalogReader, type Step, type VerificationCatalog } from './release/VerificationCatalog.ts';

/** Execute a validated Node script command without a shell or string concatenation. */
function nodeCommand(command: string): { readonly nodeFlags: string[]; readonly script: string; readonly args: string[] } {
  const tokens = command.trim().split(/\s+/u);
  const nodeFlags: string[] = [];
  let index = 1;
  while (index < tokens.length && (tokens[index] ?? '').startsWith('--')) nodeFlags.push(tokens[index++]!);
  const script = tokens[index++]!;
  return { nodeFlags, script, args: tokens.slice(index) };
}

const args = process.argv.slice(2);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const layerName = args[0] ?? '';
const dryRun = args.includes('--dry-run');
if (args.length === 0 || layerName.startsWith('-')) {
  process.stderr.write('Usage: node scripts/RunVerificationLayer.ts <layer|all|verify> [--dry-run]\n');
  process.exit(2);
}
let catalog: VerificationCatalog;
try { catalog = new VerificationCatalogReader(root).read(); }
catch (error) {
  process.stderr.write(`verification catalog invalid: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
const pendingSingleLock = new ReleasePackageSet(root).check().pending.length > 0;

/** The formal local chain stays compatible before lock migration; layered runs make the requirement explicit. */
function selected(name: string): Step[] {
  if (name === 'verify') return [...catalog.layers['static']!.steps.filter((step) => !step.deferWhenSingleLockPending), ...(pendingSingleLock ? [] : catalog.layers['static']!.steps.filter((step) => step.deferWhenSingleLockPending)), ...catalog.layers.fast!.steps, ...catalog.layers.integration!.steps, ...(pendingSingleLock ? [] : catalog.layers.web!.steps), ...catalog.layers.process!.steps, ...catalog.layers.upgrade!.steps];
  const layer = catalog.layers[name];
  if (layer === undefined) {
    process.stderr.write(`unknown verification layer ${name}; choose ${Object.keys(catalog.layers).join(', ')}, verify\n`);
    process.exit(2);
  }
  return [...layer.steps];
}

const npmRun = (command: string, env: NodeJS.ProcessEnv): number => spawnSync(
  process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', command],
  { cwd: root, stdio: 'inherit', shell: process.platform === 'win32', env, timeout: 15 * 60_000 },
).status ?? 1;
const requireBuild = (command: string, env: NodeJS.ProcessEnv): void => {
  if (npmRun(command, env) !== 0) throw new Error(`prerequisite npm run ${command} failed`);
};
const built = { full: false, desktop: false };
let failed = false;
const steps = layerName === 'all' ? VerificationCatalogReader.layers.flatMap((name) => selected(name)) : selected(layerName);
for (const step of steps) {
  if (step.optInEnv !== undefined && process.env[step.optInEnv] !== '1') {
    process.stdout.write(`SKIP ${step.id}: opt-in ${step.optInEnv}=1 not set (not counted as passed)\n`);
    continue;
  }
  if (step.deferWhenSingleLockPending && pendingSingleLock) {
    process.stdout.write(`DEFER ${step.id}: single-lock migration pending; required at validation\n`);
    continue;
  }
  if (step.requiresDesktopDependencies === true
    && !existsSync(join(root, 'node_modules/electron-builder/package.json'))
    && !existsSync(join(root, 'desktop/node_modules/electron-builder/package.json'))) {
    process.stderr.write(`BLOCKED ${step.id}: desktop dependencies are not installed\n`);
    failed = true;
    break;
  }
  const nodeCommandParts = step.runner === 'vitest' ? undefined : nodeCommand(step.script ?? '');
  const [program, commandArgs]: [string, string[]] = step.runner === 'vitest'
    ? [process.execPath, [join(root, 'scripts/RunVitest.mjs'), 'run', '--config', step.config ?? '']]
    : [process.execPath, [...nodeCommandParts!.nodeFlags, join(root, nodeCommandParts!.script), ...nodeCommandParts!.args]];
  const label = `${program} ${commandArgs.join(' ')}`;
  process.stdout.write(`RUN ${step.id} (timeout ${String(step.timeoutMinutes)}m): ${label}\n`);
  if (dryRun) continue;
  // 夹具临时目录必须在仓库工作树之外，否则 os.tmpdir() 会落进主仓库，非 Git / 仓库离线测试会读到真实工作树 diff。
  const vmTemp = mkdtempSync(join(tmpdir(), `attestkern-verify-${step.id}-`));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, ...(step.env ?? {}), TMP: vmTemp, TEMP: vmTemp, TMPDIR: vmTemp };
    try {
      if (step.requiresBuild === true && !built.full) {
        requireBuild('build', env);
        requireBuild('build:web', env);
        built.full = true;
      }
      if (step.requiresDesktopBuild === true && !built.desktop) {
        if (!built.full) { requireBuild('build', env); requireBuild('build:web', env); }
        requireBuild('desktop:build', env);
        built.full = true;
        built.desktop = true;
      }
    } catch (error) {
      process.stderr.write(`BLOCKED ${step.id}: ${error instanceof Error ? error.message : String(error)}\n`);
      failed = true;
      break;
    }
    const result = spawnSync(program, commandArgs, { cwd: root, stdio: 'inherit', env, timeout: step.timeoutMinutes * 60_000 });
    if (result.error !== undefined || result.status !== 0) {
      process.stderr.write(`FAIL ${step.id} (${result.error?.message ?? `exit ${String(result.status)}`})\n`);
      failed = true;
      break;
    }
    process.stdout.write(`PASS ${step.id}\n`);
  } catch (error) {
    process.stderr.write(`ERROR ${step.id}: ${error instanceof Error ? error.message : String(error)}\n`);
    failed = true;
    break;
  } finally {
    try {
      rmSync(vmTemp, { recursive: true, force: true });
    } catch (error) {
      process.stderr.write(`WARN ${step.id}: temporary directory cleanup failed: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }
}
if (failed) process.exit(1);
if (dryRun) process.stdout.write(`dry-run: ${String(steps.length)} declared steps; no commands executed\n`);
else process.stdout.write(`layer ${layerName} finished; opt-in skips above are not validation receipts\n`);

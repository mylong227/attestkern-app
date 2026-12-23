#!/usr/bin/env node
/**
 * electron-builder 出包入口（2026-11-29）：`pack` / `dist` / `dist:ci` 共用。
 *
 * 为什么不让 package.json 直接调 electron-builder：签名配置得先裁决一次，再决定要不要
 * 追加 `--config.win.publisherName` / `--config.win.azureSignOptions.*`。把这段放在 npm
 * script 里会变成「字符串拼参数 + 环境变量直读」，既不可测也不可读。
 *
 * 本脚本只做四件事：
 *   1. 解析签名配置（非法即抛）；`ATTESTKERN_SIGNING_REQUIRED=1` 且无证书 → **构建前阻断**；
 *   2. 打印签名计划（未签名时明确写出 SmartScreen 后果，不静默）；
 *   3. 拼 electron-builder 参数（目标 dir/nsis + 发布策略 + 签名覆盖）；
 *   4. 以 `stdio: 'inherit'` 前台执行（日志直通，失败即非零退出）。
 *
 * 用法：
 *   node scripts/packArtifacts.mts --mode dir                  # 等价 npm run pack
 *   node scripts/packArtifacts.mts --mode nsis                 # 等价 npm run dist
 *   node scripts/packArtifacts.mts --mode nsis --publish never # 等价 npm run dist:ci
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InstallerArtifacts } from './lib/InstallerArtifacts.mts';
import { SigningConfig } from './lib/SigningConfig.mts';

/** 出包目标：只解包（验证布局）/ NSIS 安装包。 */
type TargetMode = 'dir' | 'nsis';

/** 发布策略：`auto` = electron-builder 默认（打 tag 时 draft），`never` = 只出包不发布。 */
type PublishMode = 'auto' | 'never';

/** 命令行选项。 */
interface PackOptions {
  /** 出包目标。 */
  readonly mode: TargetMode;
  /** 发布策略。 */
  readonly publish: PublishMode;
}

/** 桌面端根（本脚本在 `desktop/scripts`）。 */
const DESKTOP_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const APP_ROOT = dirname(DESKTOP_ROOT);

/** electron-builder CLI 入口（优先单锁根依赖，兼容旧的独立 desktop 安装）。 */
const BUILDER_CLI = [join(APP_ROOT, 'node_modules'), join(DESKTOP_ROOT, 'node_modules')]
  .map((base) => join(base, 'electron-builder', 'out', 'cli', 'cli.js'))
  .find((file) => existsSync(file)) ?? join(APP_ROOT, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js');

/**
 * 解析命令行参数。
 * @param argv `process.argv.slice(2)`。
 * @returns 选项。
 */
function parseArgs(argv: readonly string[]): PackOptions {
  let mode: TargetMode | null = null;
  let publish: PublishMode = 'auto';
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const next = argv[index + 1];
    if (token === '--mode' && (next === 'dir' || next === 'nsis')) {
      mode = next;
      index += 1;
      continue;
    }
    if (token === '--publish' && (next === 'auto' || next === 'never')) {
      publish = next;
      index += 1;
      continue;
    }
    throw new Error(`未知参数：${String(token)}（用法：--mode dir|nsis [--publish auto|never]）`);
  }
  if (mode === null) throw new Error('缺少 --mode dir|nsis');
  return { mode, publish };
}

/**
 * 拼 electron-builder 参数。
 *
 * 目标必须紧跟 `--win`（`--win nsis` / `--win --dir`）：把它放到 `--x64` 之后会被 yargs 当成
 * 位置参数，报 `Unknown argument: nsis`（2026-11-29 实测）。
 * @param options 出包选项。
 * @param overrides 签名覆盖参数。
 * @returns 参数列表。
 */
function builderArgs(options: PackOptions, overrides: readonly string[]): readonly string[] {
  const args: string[] =
    options.mode === 'dir' ? ['--win', '--x64', '--dir'] : ['--win', 'nsis', '--x64'];
  args.push('--config', 'electron-builder.yml', ...overrides);
  // 本机已安装 Electron 时直接复用，避免 electron-builder 再下载一份运行时
  // （README §4.0.1 的离线口径；未安装时保持默认下载行为）。
  const localElectron = [join(APP_ROOT, 'node_modules'), join(DESKTOP_ROOT, 'node_modules')]
    .map((base) => join(base, 'electron', 'dist'))
    .find((dir) => existsSync(join(dir, 'electron.exe'))) ?? join(APP_ROOT, 'node_modules', 'electron', 'dist');
  if (existsSync(join(localElectron, 'electron.exe'))) {
    const electronManifest = JSON.parse(readFileSync(join(localElectron, '..', 'package.json'), 'utf8')) as { version?: unknown };
    if (typeof electronManifest.version !== 'string') throw new Error('Electron package version is missing');
    args.push(`--config.electronDist=${localElectron}`);
    args.push(`--config.electronVersion=${electronManifest.version}`);
  }
  if (options.publish === 'never') args.push('--publish', 'never');
  return args;
}

/**
 * 主流程：裁决签名 → 打印计划 → 执行 electron-builder。
 * @returns 退出码。
 */
function main(): number {
  if (!existsSync(BUILDER_CLI)) {
    process.stderr.write(`⛔ 找不到 electron-builder CLI：${BUILDER_CLI}（先 npm install）\n`);
    return 2;
  }
  const options = parseArgs(process.argv.slice(2));
  let signing: SigningConfig;
  try {
    signing = SigningConfig.fromEnv(process.env);
  } catch (error) {
    process.stderr.write(`⛔ ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  process.stdout.write(`${signing.summary()}\n`);
  const blocked = signing.blockedReason();
  if (blocked !== null) {
    process.stderr.write(`⛔ 构建已阻断：${blocked}\n`);
    return 1;
  }

  const args = builderArgs(
    options,
    // 无证书时显式跳过签名：否则 electron-builder 会为「编辑 exe 资源 + 签名」去下载
    // winCodeSign，在无外网/慢网环境直接超时（README §4.0.1 的实测口径）。
    signing.isSigned() ? signing.electronBuilderOverrides() : ['--config.win.signExecutable=false'],
  );
  process.stdout.write(`[desktop] electron-builder ${args.join(' ')}\n`);
  const result = spawnSync(process.execPath, [BUILDER_CLI, ...args], {
    cwd: DESKTOP_ROOT,
    stdio: 'inherit',
  });
  if (result.error !== undefined) {
    process.stderr.write(`⛔ electron-builder 启动失败：${result.error.message}\n`);
    return 2;
  }
  if (result.status !== 0) return result.status ?? 2;
  // 安装包的 .sha256 旁车清单：下载页/用户核对用（与 npm run installer 同一份实现）。
  if (options.mode === 'nsis') {
    const version = (
      JSON.parse(readFileSync(join(DESKTOP_ROOT, 'package.json'), 'utf8')) as { version: string }
    ).version;
    const setup = InstallerArtifacts.newestInstaller(join(DESKTOP_ROOT, 'release'), {
      product: 'AttestKernel',
      version,
    });
    if (setup === null) {
      process.stderr.write('⛔ electron-builder 成功但没有找到安装包产物\n');
      return 2;
    }
    const digest = InstallerArtifacts.writeSidecar(setup);
    process.stdout.write(`✅ 安装包：${digest.setup}\n   SHA256: ${digest.sha256}\n`);
  }
  return 0;
}

process.exitCode = main();

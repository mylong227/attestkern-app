#!/usr/bin/env node
/**
 * 签名核验门禁（2026-11-29）：产物到底签没签、签得能不能用，以操作系统结论为准。
 *
 * 覆盖四类 PE：应用 exe、侧车 `node.exe`、内核 `attestkern-cli.exe`、NSIS 安装包。
 * 每类都看三件事：
 *
 *   1. `Status === 'Valid'`（未签名 / 哈希不匹配 / 证书链断都在这条上红）；
 *   2. 带 RFC3161 时间戳（没有时间戳的签名在证书到期后直接失效）；
 *   3. 发布者与期望发布者一致（更新通道的比对目标，也是 SmartScreen 认人的依据）。
 *
 * 默认是**报告模式**：alpha 期没有证书，未签名只告警、不判红，免得每次 `pack` 都被
 * 预期内的红卡住。发布流程用 `--require`（或 `npm run signing:check`）把「必须签名」
 * 变成硬门禁；`ATTESTKERN_SIGNING_REQUIRED=1` 则在更早的 `npm run dist` 前就阻断（见
 * `scripts/signPlan.mts`），两道闸的位置不同、目的相同。
 *
 * 用法：
 *   node scripts/verifySignature.mts                      # 报告模式
 *   node scripts/verifySignature.mts --require             # 未签名/无时间戳/发布者不符即红
 *   node scripts/verifySignature.mts --publisher AttestKernel
 *   node scripts/verifySignature.mts --dir release/win-unpacked --installer release/xxx.exe
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SignatureInspector, type SignatureFacts } from './lib/signatureInspector.mts';
import {
  SignatureVerdictPolicy,
  type SignatureKind,
  type SignatureVerdict,
} from './lib/signatureVerdict.mts';

/** 桌面端根（本脚本在 `desktop/scripts`）。 */
const DESKTOP_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * 采样暂存目录候选：系统临时目录优先；受限沙箱里 `os.tmpdir()` 不可写，
 * 回落到仓库根的 `.tmp/`（既有暂存区，已在 .gitignore 内）。
 */
const SCRATCH_DIRS: readonly string[] = Object.freeze([tmpdir(), resolve(DESKTOP_ROOT, '..', '.tmp')]);

/** 产物内必须检查的 PE（相对 `--dir`）；缺失时只跳过、不判红。`product` = 本仓自有产物。 */
const UNPACKED_TARGETS: readonly {
  readonly path: string;
  readonly label: string;
  readonly product: boolean;
}[] = Object.freeze([
  Object.freeze({ path: 'AttestKernel.exe', label: '应用主程序', product: true }),
  // 侧车 Node 是上游发行版（OpenJS 已签），我们只核验它没被替换。
  Object.freeze({ path: join('resources', 'harness', 'node.exe'), label: '侧车 Node 运行时', product: false }),
  // 内核原生 CLI 由本仓随包分发，签名覆盖范围与主程序一致。
  Object.freeze({
    path: join('resources', 'harness', 'node_modules', '@attestkern', 'kernel', 'native', 'win32-x64', 'attestkern-cli.exe'),
    label: '内核原生 CLI',
    product: true,
  }),
]);

/** NSIS 的中间产物（卸载器/提权器），不是发布物，核验时排除。 */
const INSTALLER_EXCLUDED_MARKERS: readonly string[] = Object.freeze(['__uninstaller', 'elevate']);

/** 命令行选项。 */
interface VerifyOptions {
  /** 必须签名（否则判红）。 */
  readonly requireSigned: boolean;
  /** 期望发布者（null = 不比对）。 */
  readonly publisher: string | null;
  /** 解包目录（相对 cwd 或绝对）。 */
  readonly unpackedDir: string;
  /** 显式指定安装包；null = 在解包目录的上级自动查找。 */
  readonly installerPath: string | null;
}

/**
 * 解析命令行参数（手工解析：参数少，且不引第三方依赖）。
 * @param argv `process.argv.slice(2)`。
 * @returns 选项。
 */
function parseArgs(argv: readonly string[]): VerifyOptions {
  let requireSigned = false;
  let publisher: string | null = null;
  let unpackedDir = join('release', 'win-unpacked');
  let installerPath: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--require') {
      requireSigned = true;
      continue;
    }
    const next = argv[index + 1];
    if (token === '--publisher' && next !== undefined) {
      publisher = next;
      index += 1;
      continue;
    }
    if (token === '--dir' && next !== undefined) {
      unpackedDir = next;
      index += 1;
      continue;
    }
    if (token === '--installer' && next !== undefined) {
      installerPath = next;
      index += 1;
      continue;
    }
    if (token !== undefined && token.startsWith('--')) {
      throw new Error(`未知参数：${token}`);
    }
  }
  // 环境变量是契约的一部分：`signing:check` 与 `dist` 在 required 模式下必须自动变成硬门禁，
  // 发布者从 ATTESTKERN_SIGNING_PUBLISHER 取——此前只传 `--require`，成功文案却写“发布者一致”。
  const requiredByEnv = (process.env['ATTESTKERN_SIGNING_REQUIRED'] ?? '').trim() === '1';
  const publisherByEnv = (process.env['ATTESTKERN_SIGNING_PUBLISHER'] ?? '').trim();
  return {
    requireSigned: requireSigned || requiredByEnv,
    publisher: publisher ?? (publisherByEnv === '' ? null : publisherByEnv),
    unpackedDir,
    installerPath,
  };
}

/**
 * 在解包目录的上级（`release/`）里找最新的安装包。
 * @param unpackedDir 解包目录绝对路径。
 * @returns 安装包绝对路径；找不到为 null。
 */
function findInstaller(unpackedDir: string): string | null {
  const releaseDir = resolve(unpackedDir, '..');
  if (!existsSync(releaseDir)) return null;
  const candidates = readdirSync(releaseDir)
    .filter((name) => name.toLowerCase().endsWith('.exe'))
    .filter((name) => !INSTALLER_EXCLUDED_MARKERS.some((marker) => name.toLowerCase().includes(marker)))
    .map((name) => join(releaseDir, name))
    .filter((path) => statSync(path).isFile())
    .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs);
  return candidates[0] ?? null;
}

/**
 * 打印单行事实。
 * @param facts 签名事实。
 * @param label 人可读标签。
 * @param verdict 判定结果。
 */
function printFacts(facts: SignatureFacts, label: string, verdict: SignatureVerdict): void {
  const mark = verdict.ok ? '✅' : '⛔';
  const timestamp = facts.timestamped ? '时间戳=有' : '时间戳=无';
  const signer = facts.subject === null ? '发布者=-' : `发布者=${facts.subject}`;
  process.stdout.write(`  ${mark} ${label} · ${facts.status} · ${signer} · ${timestamp}\n`);
  for (const problem of verdict.problems) process.stdout.write(`      - ${problem}\n`);
}

/**
 * 主流程。
 * @returns 退出码（0 通过/报告，1 判红，2 环境不支持却在要求签名）。
 */
function main(): number {
  const options = parseArgs(process.argv.slice(2));
  const unpackedDir = resolve(options.unpackedDir);
  if (!existsSync(unpackedDir)) {
    throw new Error(`产物目录不存在：${unpackedDir}（先 npm run pack 或 npm run dist）`);
  }
  if (!SignatureInspector.isSupported()) {
    process.stdout.write(
      `签名核验跳过：当前平台 ${process.platform} 没有 Authenticode` +
        `${options.requireSigned ? '（--require 在此平台无法证明，按失败处理）' : ''}\n`,
    );
    return options.requireSigned ? 2 : 0;
  }

  const targets: { readonly file: string; readonly label: string; readonly product: boolean }[] = [];
  for (const target of UNPACKED_TARGETS) {
    const file = join(unpackedDir, target.path);
    if (existsSync(file)) targets.push({ file, label: target.label, product: target.product });
  }
  const installer = options.installerPath === null ? findInstaller(unpackedDir) : resolve(options.installerPath);
  if (installer !== null && existsSync(installer)) {
    targets.push({
      file: installer,
      label: `安装包 ${installer.split(/[\\/]/u).pop() ?? ''}`,
      product: true,
    });
  }
  if (targets.length === 0) {
    throw new Error(`没有可核验的 PE 文件：${unpackedDir}`);
  }

  const facts = SignatureInspector.inspect(
    targets.map((target) => target.file),
    SCRATCH_DIRS,
  );
  process.stdout.write('签名核验（Windows Authenticode）：\n');
  const failures: string[] = [];
  const productKinds = new Set<SignatureKind>();
  let verified = 0;
  for (const [index, item] of facts.entries()) {
    const target = targets[index];
    if (target === undefined) continue;
    if (item.status === 'Missing') {
      process.stdout.write(`  ⚠ ${target.label} · 文件缺失，跳过\n`);
      continue;
    }
    const verdict = SignatureVerdictPolicy.judge(item, {
      requireSigned: options.requireSigned,
      publisher: options.publisher,
    });
    printFacts(item, target.label, verdict);
    for (const problem of verdict.problems) failures.push(`${target.label}：${problem}`);
    if (verdict.ok) verified += 1;
    if (target.product) productKinds.add(verdict.kind);
  }

  if (failures.length === 0) {
    process.stdout.write(
      `✅ 签名核验通过：${String(verified)} 个 PE 文件均有效、带时间戳` +
        `${options.publisher === null ? '（未提供发布者，未做一致性比对）' : '、发布者一致'}\n`,
    );
    return 0;
  }
  // SmartScreen 只看用户双击的那两个 PE（安装包 / 应用 exe），侧车 node.exe 是上游发行版。
  const productUnsigned = productKinds.has('unsigned');
  const productUntrusted = productKinds.has('untrusted');
  process.stderr.write(
    `\n${options.requireSigned ? '⛔' : '⚠'} ${String(failures.length)} 项签名问题（${options.requireSigned ? '发布要求签名' : '报告模式，不判红'}）：\n`,
  );
  for (const failure of failures) process.stderr.write(`  - ${failure}\n`);
  if (productUnsigned) {
    process.stderr.write(
      '  产物未签名 ⇒ Windows 首次运行会弹 SmartScreen「Windows 保护了你的电脑」' +
        '→「更多信息 → 仍要运行」。\n' +
        '  证书路线、采购要求与配置步骤见 docs/RELEASE-SIGNING.md；配置好后整条链路自动签名。\n',
    );
  }
  if (productUntrusted) {
    process.stderr.write(
      '  产物已带签名，但证书链不受信（自签名/测试证书）⇒ 别的机器仍按「未知发布者」处理，' +
        'SmartScreen 照旧拦截。\n' +
        '  这只适合内部/自测；对外发布要 CA 证书或 SignPath Foundation（见 docs/RELEASE-SIGNING.md）。\n',
    );
  }
  return options.requireSigned ? 1 : 0;
}

process.exitCode = main();

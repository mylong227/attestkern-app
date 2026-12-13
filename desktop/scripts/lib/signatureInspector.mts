/**
 * Authenticode 签名事实采集（Windows 侧签名门禁的底座，2026-11-29）。
 *
 * ## 为什么要「采集事实」而不是「相信日志」
 *
 * electron-builder 没配证书时只打一行 `signing is skipped` 就继续出包；有证书时也可能
 * 因时间戳服务器失败、证书过期、发布者不匹配留下「看起来签了、实际不可用」的产物。
 * 唯一可信的判据是操作系统自己的结论：`Get-AuthenticodeSignature` 的 `Status`、
 * `SignerCertificate` 与 `TimeStamperCertificate`。
 *
 * ## 实现约束
 *
 *   · 用 PowerShell 采样（Windows 自带信任链校验，不重造 X.509/PKCS#7）；
 *   · **不捕获子进程 stdout**：本仓受限执行环境禁止带管道的子进程（EPERM），
 *     所以采样脚本把 JSON 落到临时文件，Node 侧用 `stdio: 'ignore'` 启动后读文件；
 *   · 临时目录按候选顺序试（`os.tmpdir()` 在受限沙箱里不可写，工作区 `.tmp/` 才是
 *     真正可写的暂存位），全不可用即失败——不静默跳过核验；
 *   · 纯解析逻辑（`parse`）与采样（`inspect`）同文件：解析是可注入字符串的纯函数，
 *     判据直接覆盖它，不需要 Windows 也不需要真证书。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 单个文件的签名事实（只保留门禁需要的字段）。 */
export interface SignatureFacts {
  /** 被检查文件的绝对路径。 */
  readonly path: string;
  /** `Get-AuthenticodeSignature` 的 Status：`Valid` / `NotSigned` / `HashMismatch` / `Missing` / `InspectError` … */
  readonly status: string;
  /** Status 的人可读说明（未签名时是 PowerShell 的长句）。 */
  readonly statusMessage: string;
  /** 签名类型：`Authenticode` / `Catalog` / `None`。 */
  readonly signatureType: string | null;
  /** 签名证书 Subject（发布者）。 */
  readonly subject: string | null;
  /** 签名证书 Issuer。 */
  readonly issuer: string | null;
  /** 签名证书指纹（SHA-1）。 */
  readonly thumbprint: string | null;
  /** 是否带 RFC3161 时间戳（没有时间戳的签名在证书过期后失效）。 */
  readonly timestamped: boolean;
  /** 证书到期时间（ISO，未签名为 null）。 */
  readonly notAfter: string | null;
}

/** 采样脚本相对本模块的位置（`scripts/lib` → `scripts/inspectAuthenticode.ps1`）。 */
const SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'inspectAuthenticode.ps1');

/** 采样超时：安装包接近 200 MB，Defender 首次扫描会让 `Get-AuthenticodeSignature` 变慢。 */
const INSPECT_TIMEOUT_MS = 180_000;

/** PowerShell 可执行名（pwsh 优先，回落到 Windows 自带的 powershell）。 */
const POWERSHELL_EXECUTABLES: readonly string[] = Object.freeze(['pwsh', 'powershell']);

/**
 * 判断一个未知值是否是普通对象（用于 JSON 收窄，禁 any）。
 * @param value 未知值。
 * @returns 是否是键值对象。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 把 JSON 字段收窄成字符串。
 * @param value 未知值。
 * @returns 字符串；非字符串为 null。
 */
function asText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * Authenticode 事实采集器（纯静态类：无实例状态）。
 */
export class SignatureInspector {
  private constructor() {}

  /**
   * 当前平台是否支持采样（只有 Windows 有 Authenticode）。
   * @returns 是否支持。
   */
  public static isSupported(): boolean {
    return process.platform === 'win32';
  }

  /**
   * 解析采样脚本产出的 JSON（数组或单对象都接受；PS 单元素数组会被 ConvertTo-Json 降级成对象）。
   * @param raw 采样文件内容（可带 UTF-8 BOM）。
   * @returns 事实列表。
   */
  public static parse(raw: string): readonly SignatureFacts[] {
    const cleaned = raw.replace(/^\uFEFF/u, '').trim();
    if (cleaned === '') {
      throw new Error('签名采样输出为空：PowerShell 未写出 JSON（检查 inspectAuthenticode.ps1）');
    }
    const parsed: unknown = JSON.parse(cleaned);
    const rows: readonly unknown[] = Array.isArray(parsed) ? parsed : [parsed];
    return Object.freeze(rows.map((row) => SignatureInspector.toFacts(row)));
  }

  /**
   * 收窄单行 JSON 为事实对象。
   * @param row 未知行。
   * @returns 事实。
   */
  private static toFacts(row: unknown): SignatureFacts {
    if (!isRecord(row)) throw new Error('签名采样输出格式不符：行不是对象');
    const path = asText(row['path']);
    const status = asText(row['status']);
    if (path === null || status === null) {
      throw new Error('签名采样输出格式不符：缺少 path / status');
    }
    return Object.freeze({
      path,
      status,
      statusMessage: asText(row['statusMessage']) ?? '',
      signatureType: asText(row['signatureType']),
      subject: asText(row['subject']),
      issuer: asText(row['issuer']),
      thumbprint: asText(row['thumbprint']),
      timestamped: row['timestamped'] === true,
      notAfter: asText(row['notAfter']),
    });
  }

  /**
   * 采样一组文件的签名事实（不存在的文件记为 `Missing`，由调用方决定是否算失败）。
   * @param paths 待检查文件的绝对路径。
   * @param scratchDirs 暂存目录候选（按顺序尝试；第一个可写的生效）。
   * @returns 事实列表（顺序与入参一致）。
   */
  public static inspect(
    paths: readonly string[],
    scratchDirs: readonly string[] = [tmpdir()],
  ): readonly SignatureFacts[] {
    if (!SignatureInspector.isSupported()) {
      throw new Error('Authenticode 采样只在 Windows 上可用');
    }
    if (paths.length === 0) return Object.freeze([]);
    const workDir = SignatureInspector.createWorkDir(scratchDirs);
    const outFile = join(workDir, 'signatures.json');
    try {
      const exitCode = SignatureInspector.runScript(outFile, paths);
      if (exitCode === null) {
        throw new Error(
          `找不到 PowerShell（尝试过 ${POWERSHELL_EXECUTABLES.join(' / ')}）：无法核验签名`,
        );
      }
      if (exitCode !== 0) {
        throw new Error(`签名采样脚本失败（exit ${String(exitCode)}）：${SCRIPT_PATH}`);
      }
      if (!existsSync(outFile)) {
        throw new Error(`签名采样脚本未产出 ${outFile}`);
      }
      return SignatureInspector.parse(readFileSync(outFile, 'utf8'));
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }

  /**
   * 在候选目录里建一个一次性工作目录（受限沙箱的 `os.tmpdir()` 往往不可写）。
   * @param scratchDirs 暂存目录候选。
   * @returns 可写的工作目录绝对路径。
   */
  private static createWorkDir(scratchDirs: readonly string[]): string {
    const attempted: string[] = [];
    for (const candidate of scratchDirs) {
      try {
        mkdirSync(candidate, { recursive: true });
        return mkdtempSync(join(candidate, 'attestkern-signature-'));
      } catch {
        attempted.push(candidate);
      }
    }
    throw new Error(`签名采样找不到可写暂存目录（已尝试：${attempted.join(' / ')}）`);
  }

  /**
   * 启动 PowerShell 执行采样脚本（输出走文件，不开管道）。
   * @param outFile JSON 落盘路径。
   * @param paths 待检查文件。
   * @returns 退出码；所有解释器都起不来为 null。
   */
  private static runScript(outFile: string, paths: readonly string[]): number | null {
    for (const executable of POWERSHELL_EXECUTABLES) {
      const result = spawnSync(
        executable,
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          SCRIPT_PATH,
          '-Out',
          outFile,
          ...paths,
        ],
        { stdio: 'ignore', timeout: INSPECT_TIMEOUT_MS },
      );
      // ENOENT（解释器不存在）→ 换下一个；起了但失败 → 直接回报退出码。
      if (result.error === undefined) return result.status;
    }
    return null;
  }
}

import { AppText } from '../../i18n/AppText.ts';
// 安全文件服务（#OBS-11）：应用侧的**文案适配层**。
//
// 路径边界 / realpath / 大小上限 / 短读循环的通用实现已下沉到内核
// `WorkspaceSafeFs`（`@attestkern/kernel/runtime`）；本文件只负责：
//  1. 把内核的机读错误码映射成既有 UI 可读文案（`路径越界工作区` / `读取失败: …`）；
//  2. 保持 `SafeFs.safeResolve/safeReadFile/safeStat` 的既有签名，调用点零改动。
//
// 历史缺陷（词法前缀误判 / symlink 逃逸 / 目录读成空文件 / 短读补零）都由内核实现覆盖，
// 应用不再维护第二份路径安全逻辑。
import { WorkspaceSafeFs } from '../../../host/kernel/util.ts';

/**
 * `safeStat` 的结果：成功时给出大小与「是否是普通文件」；失败时带前端可读原因。
 */
export type SafeStatResult =
  | { readonly ok: true; readonly size: number; readonly isFile: boolean }
  | { readonly ok: false; readonly error: string; readonly reason: SafeFailureReason };

/** 安全解析结果：成功给出可读的普通文件绝对路径与大小。 */
export type SafeResolveResult =
  | { readonly ok: true; readonly target: string; readonly size: number }
  | { readonly ok: false; readonly error: string; readonly reason: SafeFailureReason };

/** 机读失败原因：供 HTTP/JSON-RPC 映射稳定应用错误，不再解析本地化文案。 */
type SafeFailureReason =
  | 'workspace_unconfigured'
  | 'missing_path'
  | 'outside_workspace'
  | 'not_found'
  | 'not_file'
  | 'too_large'
  | 'read_failed';

/** 单文件读取硬上限（字节）：64 MiB（与内核缺省一致）。 */
const HARD_READ_CAP = 64 * 1024 * 1024;

/**
 * 把内核机读错误映射为应用既有文案。
 * @param code 内核错误码
 * @param message 内核错误详情（排障用）
 * @returns 前端可读文案
 */
function messageOf(code: string, message: string): { reason: SafeFailureReason; error: string } {
  switch (code) {
    case 'outside_workspace':
      return { reason: 'outside_workspace', error: AppText.t('路径越界工作区') };
    case 'missing':
      return { reason: 'not_found', error: AppText.t('读取失败: ') + message };
    case 'not_file':
      return {
        reason: 'not_file',
        error: AppText.t('读取失败: 不是普通文件（目录或特殊文件）'),
      };
    case 'too_large':
      return {
        reason: 'too_large',
        error: AppText.t('文件过大（超过 64 MiB，拒绝整文件读入内存）'),
      };
    default:
      return { reason: 'read_failed', error: AppText.t('读取失败: ') + message };
  }
}

/**
 * SafeFs —— 工作区只读文件访问的应用门面（实现已下沉内核）。
 */
export class SafeFs {
  /**
   * 安全解析工作区内**普通文件**为绝对路径（不读内容）。
   * @param workspaceRoot 工作区根（空串 → 拒绝）。
   * @param rel 相对路径。
   * @returns 成功给出 target/size；越界 / 非普通文件 / 不存在给出错误描述。
   */
  public static safeResolve(workspaceRoot: string, rel: string): SafeResolveResult {
    if (!workspaceRoot) {
      return { ok: false, error: AppText.t('工作区未配置'), reason: 'workspace_unconfigured' };
    }
    if (typeof rel !== 'string' || rel === '') {
      return { ok: false, error: AppText.t('缺少 path'), reason: 'missing_path' };
    }
    const stat = SafeFs.fsOf(workspaceRoot).stat(rel);
    if (!stat.ok) {
      return { ok: false, ...messageOf(stat.code, stat.message) };
    }
    if (!stat.isFile) {
      return {
        ok: false,
        error: AppText.t('读取失败: 不是普通文件（目录或特殊文件）'),
        reason: 'not_file',
      };
    }
    try {
      return {
        ok: true,
        target: SafeFs.fsOf(workspaceRoot).resolve(rel),
        size: stat.size,
      };
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof Error && error.name === 'PathTraversalError'
            ? AppText.t('路径越界工作区')
            : AppText.t('读取失败: ') + (error instanceof Error ? error.message : String(error)),
        reason: error instanceof Error && error.name === 'PathTraversalError'
          ? 'outside_workspace'
          : 'read_failed',
      };
    }
  }

  /**
   * 安全读工作区内文件。
   * @param workspaceRoot 工作区根（空字符串/undefined → 一律拒绝）
   * @param rel 相对路径（允许 ./、../、绝对路径；绝对路径会被相对化以防绕过）
   * @param maxBytes 单次读取字节上限（缺省 64 MiB）
   * @returns 成功返回 Buffer 与真实大小；越界 / 不存在 / 未配置 / 过大返回错误描述（不抛错）
   */
  public static safeReadFile(
    workspaceRoot: string,
    rel: string,
    maxBytes: number = HARD_READ_CAP,
  ): SafeReadResult {
    if (!workspaceRoot) {
      return { ok: false, error: AppText.t('工作区未配置'), reason: 'workspace_unconfigured' };
    }
    if (typeof rel !== 'string' || rel === '') {
      return { ok: false, error: AppText.t('缺少 path'), reason: 'missing_path' };
    }
    const read = SafeFs.fsOf(workspaceRoot).read(rel, maxBytes);
    if (!read.ok) {
      return { ok: false, ...messageOf(read.code, read.message) };
    }
    return { ok: true, buffer: read.buffer, size: read.size };
  }

  /**
   * 安全探测工作区内的路径（不读内容）。
   * @param workspaceRoot 工作区根（空串 → 拒绝）
   * @param rel 相对路径
   * @returns 成功给出大小与 isFile；越界 / 不存在 / 无权限给出错误描述
   */
  public static safeStat(workspaceRoot: string, rel: string): SafeStatResult {
    if (!workspaceRoot) {
      return { ok: false, error: AppText.t('工作区未配置'), reason: 'workspace_unconfigured' };
    }
    if (typeof rel !== 'string' || rel === '') {
      return { ok: false, error: AppText.t('缺少 path'), reason: 'missing_path' };
    }
    const stat = SafeFs.fsOf(workspaceRoot).stat(rel);
    if (!stat.ok) {
      return { ok: false, ...messageOf(stat.code, stat.message) };
    }
    return { ok: true, size: stat.size, isFile: stat.isFile };
  }

  /**
   * 构造内核读取器（工作区根每次调用给定）。
   * @param workspaceRoot 工作区根
   * @returns 内核安全文件读取器
   */
  private static fsOf(workspaceRoot: string): WorkspaceSafeFs {
    return WorkspaceSafeFs.of(workspaceRoot, { hardReadCap: HARD_READ_CAP });
  }
}

/** 读取结果：成功返回 Buffer；失败返回带 error 描述的对象（前端可读）。 */
export type SafeReadResult =
  | { readonly ok: true; readonly buffer: Buffer; readonly size: number }
  | { readonly error: string; readonly ok: false; readonly reason: SafeFailureReason };

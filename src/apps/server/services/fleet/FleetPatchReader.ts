import { AppText } from '../../../i18n/AppText.ts';
import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { FLEET_PATCH_FAILURE } from '@attestkern/app-contracts';
import type { FleetPatchReadFailureCode } from '@attestkern/app-contracts';

/** patch 预览上限（只读前 512 KB；完整大小仍回报）。 */
const PATCH_MAX_BYTES = 512 * 1024;

/** 内核约定的 patch 目录（工作区相对路径）。 */
const PATCH_DIR = '.attestkern/subagent-patches';

/** patch 读取成功视图。 */
interface FleetPatchView {
  readonly ok: true;
  /** 工作区相对路径（已规范化）。 */
  readonly path: string;
  /** 预览文本（最多 512 KB）。 */
  readonly content: string;
  /** 文件完整字节数（不是预览字节数）。 */
  readonly bytes: number;
  /** 是否因超过上限而截断。 */
  readonly truncated: boolean;
}

/** patch 读取失败。 */
export interface FleetPatchFailure {
  readonly ok: false;
  readonly code: FleetPatchReadFailureCode;
  readonly message: string;
}

/** patch 读取结果。 */
export type FleetPatchResult = FleetPatchView | FleetPatchFailure;

/** 编队补丁读取依赖。 */
export interface FleetPatchReaderDeps {
  /** 当前生效工作区根（支持运行时切换）。 */
  readonly workspaceRoot: () => string;
}

/**
 * 编队补丁读取器（`fleet.patch` RPC 后端）：只读、限目录、限大小。
 *
 * 安全边界：
 * - 只接受 `<workspace>/.attestkern/subagent-patches/` 下的相对路径；
 * - 拒绝绝对路径、`..`、目录；`realpath` 后再次确认仍在 patch 目录内（防符号链接逃逸）；
 * - 只读普通文件，最多读 512 KB；NUL / 非法 UTF-8 不冒充 diff。
 *
 * 该读取器不写工作区、不调用模型、不依赖编队运行态。
 */
export class FleetPatchReader {
  /** 依赖。 */
  private readonly deps: FleetPatchReaderDeps;

  /**
   * @param deps 工作区根取值器
   */
  public constructor(deps: FleetPatchReaderDeps) {
    this.deps = deps;
  }

  /**
   * 读取一条 patch 的预览。
   * @param rawPath 工作区相对路径（通常来自 `fleet.list` 的 `patchPath`）。
   * @returns 预览或判别失败；不抛异常。
   */
  public read(rawPath: string): FleetPatchResult {
    if (rawPath.includes('\u0000')) {
      return FleetPatchReader.fail(FLEET_PATCH_FAILURE.forbidden, AppText.t('补丁路径必须是工作区内的相对路径。'));
    }
    const path = rawPath.replaceAll('\\', '/');
    if (path === '' || isAbsolute(path)) {
      return FleetPatchReader.fail(FLEET_PATCH_FAILURE.forbidden, AppText.t('补丁路径必须是工作区内的相对路径。'));
    }
    if (!path.startsWith(`${PATCH_DIR}/`) || path.split('/').includes('..')) {
      return FleetPatchReader.fail(
        FLEET_PATCH_FAILURE.forbidden,
        `只允许读取 ${PATCH_DIR}/ 下的补丁；收到：${path}。`,
      );
    }
    const root = this.deps.workspaceRoot();
    if (root === '') {
      return FleetPatchReader.fail(FLEET_PATCH_FAILURE.unavailable, AppText.t('工作区未定位，无法读取补丁。'));
    }
    try {
      const realRoot = realpathSync(root);
      const target = resolve(root, path);
      const realTarget = realpathSync(target);
      const rel = relative(realRoot, realTarget).replaceAll('\\', '/');
      if (rel === '' || rel.startsWith('../') || rel === '..' || !rel.startsWith(`${PATCH_DIR}/`)) {
        return FleetPatchReader.fail(FLEET_PATCH_FAILURE.forbidden, AppText.t('补丁真实路径越过了工作区补丁目录。'));
      }
      const stat = statSync(realTarget);
      if (!stat.isFile()) {
        return FleetPatchReader.fail(FLEET_PATCH_FAILURE.forbidden, AppText.t('补丁路径不是普通文件。'));
      }
      const bytes = stat.size;
      const readBytes = Math.min(bytes, PATCH_MAX_BYTES);
      const buf = Buffer.alloc(readBytes);
      const fd = openSync(realTarget, 'r');
      let offset = 0;
      try {
        while (offset < readBytes) {
          const n = readSync(fd, buf, offset, readBytes - offset, offset);
          if (n <= 0) break;
          offset += n;
        }
      } finally {
        closeSync(fd);
      }
      const preview = buf.subarray(0, offset);
      const content = FleetPatchReader.decodePreview(preview, bytes > PATCH_MAX_BYTES);
      if (content === undefined) {
        return FleetPatchReader.fail(FLEET_PATCH_FAILURE.notText, AppText.t('补丁包含非法 UTF-8，无法作为文本预览。'));
      }
      if (content.includes('\u0000')) {
        return FleetPatchReader.fail(FLEET_PATCH_FAILURE.notText, AppText.t('补丁包含 NUL 字节，无法作为文本预览。'));
      }
      return {
        ok: true,
        path,
        content,
        bytes,
        truncated: bytes > PATCH_MAX_BYTES,
      };
    } catch (error) {
      return FleetPatchReader.fail(
        FLEET_PATCH_FAILURE.unavailable,
        `补丁不可读：${error instanceof Error ? error.message : String(error)}。`,
      );
    }
  }

  /**
   * Strict UTF-8 decoding: reject malformed byte sequences rather than silently replacing them.
   * Only a genuinely truncated preview may omit an incomplete trailing UTF-8 sequence; a complete file never can.
   */
  private static decodePreview(preview: Buffer, truncated: boolean): string | undefined {
    let end = preview.length;
    if (truncated && end > 0) {
      let start = end - 1;
      while (start > 0 && end - start < 4 && (preview[start]! & 0xc0) === 0x80) start -= 1;
      if (FleetPatchReader.canCompleteTail(preview, start, end)) end = start;
    }
    try {
      // ignoreBOM preserves a literal U+FEFF at the beginning just as Buffer.toString did.
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(preview.subarray(0, end));
    } catch {
      return undefined;
    }
  }

  /** Whether the trailing bytes are a strict prefix that can still become valid UTF-8 when the file continues. */
  private static canCompleteTail(bytes: Buffer, start: number, end: number): boolean {
    const lead = bytes[start]!;
    const width = lead >= 0xf5 || lead < 0xc2 ? 0 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 0;
    if (width === 0 || end - start >= width) return false;
    for (let index = start + 1; index < end; index += 1) {
      const byte = bytes[index]!;
      if ((byte & 0xc0) !== 0x80) return false;
      if (index === start + 1) {
        if (lead === 0xe0 && byte < 0xa0) return false;
        if (lead === 0xed && byte > 0x9f) return false;
        if (lead === 0xf0 && byte < 0x90) return false;
        if (lead === 0xf4 && byte > 0x8f) return false;
      }
    }
    return true;
  }

  /**
   * 构造失败结果。
   * @param code 错误码。
   * @param message 可读原因。
   * @returns 失败。
   */
  private static fail(code: FleetPatchReadFailureCode, message: string): FleetPatchFailure {
    return { ok: false, code, message };
  }
}

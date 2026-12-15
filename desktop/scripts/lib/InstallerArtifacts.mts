/**
 * 安装包产物定位与摘要清单（发布侧单一真源，2026-11-29）。
 *
 * `npm run installer` 与 `packArtifacts`（pack/dist/dist:ci）都要做同一件事：在 `release/` 里
 * 找到**本次**产出的安装包，写一份 `.sha256` 旁车清单，供下载页/用户核对。第二份实现一旦出现，
 * 两边就会漂移（文件名带版本、`__uninstaller.exe` 是中间产物这类细节最容易各写各的），
 * 所以收在这里。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

/** 校验清单里记录的摘要（`<sha256>  <文件名>`，与 `sha256sum` 同格式）。 */
export interface SidecarDigest {
  /** 安装包绝对路径。 */
  readonly setup: string;
  /** 小写十六进制 SHA-256。 */
  readonly sha256: string;
  /** 旁车清单绝对路径。 */
  readonly sidecar: string;
}

/** 桌面端 `release/` 里的 NSIS 中间产物标记（卸载器/提权器不是发布物）。 */
const NON_PRODUCT_MARKERS: readonly string[] = Object.freeze(['__uninstaller', 'elevate']);

/**
 * 安装包产物工具（纯静态类：无实例状态）。
 */
export class InstallerArtifacts {
  private constructor() {}

  /**
   * 在 `release/` 里找**本次产品/版本**的安装包（按修改时间倒序，排除 NSIS 中间产物）。
   *
   * 只按 mtime 取第一个 `.exe` 会选中 `release/` 里遗留的旧产品/旧版本（仓库里实测同时存在
   * `OmniHarness Setup 0.6.0-alpha.2/3.exe` 与 `AttestKernel ... alpha.5.exe`）；旧包的 mtime
   * 一旦更新，旁车摘要/签名核验/发布 artifact 都会指向错误文件。
   * @param releaseDir `release` 目录绝对路径。
   * @param expected 期望的产品名与版本（缺省不校验，仅用于兼容旧调用）。
   * @returns 安装包绝对路径；没有则 null。
   */
  public static newestInstaller(
    releaseDir: string,
    expected?: { readonly product: string; readonly version: string },
  ): string | null {
    if (!existsSync(releaseDir)) return null;
    const candidates = readdirSync(releaseDir)
      .filter((name) => name.toLowerCase().endsWith('.exe'))
      .filter((name) => !NON_PRODUCT_MARKERS.some((marker) => name.toLowerCase().includes(marker)))
      .filter((name) => {
        if (expected === undefined) return true;
        const normalized = name.toLowerCase();
        return (
          normalized.includes(expected.product.toLowerCase()) &&
          normalized.includes(expected.version.toLowerCase())
        );
      })
      .map((name) => join(releaseDir, name))
      .filter((path) => statSync(path).isFile())
      .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs);
    return candidates[0] ?? null;
  }

  /**
   * 计算安装包 SHA-256 并写旁车清单。
   * @param setup 安装包绝对路径。
   * @returns 摘要与清单路径。
   */
  public static writeSidecar(setup: string): SidecarDigest {
    const sha256 = createHash('sha256').update(readFileSync(setup)).digest('hex');
    const sidecar = `${setup}.sha256`;
    writeFileSync(sidecar, `${sha256}  ${basename(setup)}\n`, 'utf8');
    return Object.freeze({ setup, sha256, sidecar });
  }
}

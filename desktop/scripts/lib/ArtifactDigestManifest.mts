/**
 * W11 发布供应链：制品摘要清单（SHA-256 + 字节数）。
 *
 * 只做“读取文件 → 计算摘要”，不签名、不修改制品；签名真伪始终由既有
 * `SignatureInspector` / `SignatureVerdictPolicy` 判定，本清单只是完整性绑定。
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';

/** 单个制品的摘要条目。 */
export interface ArtifactDigestEntry {
  /** 制品文件标识（basename 或调用方标签，仅作可读标签不用于信任判断）。 */
  readonly file: string;
  /** 绝对/原始路径（用于与本机签名采样事实逐项对齐）。 */
  readonly path: string;
  readonly bytes: number;
  readonly algorithm: 'sha256';
  readonly digest: string;
}

/** 摘要清单输出。 */
export interface ArtifactDigestManifestData {
  readonly schema: 'attestkern.artifact-digests/v1';
  readonly generatedAt: string;
  readonly artifacts: readonly ArtifactDigestEntry[];
}

/** 构造选项。 */
export interface ArtifactDigestManifestOptions {
  readonly generatedAt?: string | undefined;
  /** 自定义路径标签函数（缺省取 basename）；摘要与路径必填。 */
  readonly labelOf?: ((path: string) => string) | undefined;
}

/** 制品摘要清单生成器。 */
export class ArtifactDigestManifest {
  private constructor(private readonly data: ArtifactDigestManifestData) {}

  /**
   * 逐个读取文件并生成摘要清单；缺文件或非普通文件即抛错（fail-closed）。
   * @param paths 制品路径列表（至少一项）。
   * @param options 生成时间/标签覆盖。
   * @returns 不可变清单。
   */
  public static fromFiles(
    paths: readonly string[],
    options: ArtifactDigestManifestOptions = {},
  ): ArtifactDigestManifest {
    if (paths.length === 0) {
      throw new Error('Artifact digest manifest requires at least one artifact');
    }
    const labelOf = options.labelOf ?? ((path: string) => basename(path));
    const seen = new Set<string>();
    const artifacts: ArtifactDigestEntry[] = paths.map((path) => {
      if (seen.has(path)) throw new Error(`Duplicate artifact path in digest manifest: ${path}`);
      seen.add(path);
      return ArtifactDigestManifest.digestOne(path, labelOf(path));
    });
    return new ArtifactDigestManifest(
      Object.freeze({
        schema: 'attestkern.artifact-digests/v1' as const,
        generatedAt: options.generatedAt ?? new Date().toISOString(),
        artifacts: Object.freeze(artifacts),
      }),
    );
  }

  /**
   * 由调用方已计算好的摘要构造（用于测试/上游流水线）。
   * @param artifacts 摘要条目。
   * @param generatedAt ISO 时间。
   */
  public static fromEntries(
    artifacts: readonly ArtifactDigestEntry[],
    generatedAt: string,
  ): ArtifactDigestManifest {
    return new ArtifactDigestManifest(
      Object.freeze({
        schema: 'attestkern.artifact-digests/v1' as const,
        generatedAt,
        artifacts: Object.freeze([...artifacts]),
      }),
    );
  }

  /** 深拷贝纯数据。 */
  public toJSON(): ArtifactDigestManifestData {
    return JSON.parse(JSON.stringify(this.data)) as ArtifactDigestManifestData;
  }

  /** 序列化文本（用于写盘）。 */
  public toJsonText(): string {
    return `${JSON.stringify(this.data, null, 2)}\n`;
  }

  /** 按原始路径查摘要条目。 */
  public entryFor(path: string): ArtifactDigestEntry | undefined {
    return this.data.artifacts.find((entry) => entry.path === path);
  }

  /** 读取并哈希单个文件；失败统一成不含文件内容的错误。 */
  private static digestOne(path: string, label: string): ArtifactDigestEntry {
    try {
      const stats = statSync(path);
      if (!stats.isFile()) throw new Error('not a regular file');
      const content = readFileSync(path);
      return Object.freeze({
        file: label,
        path,
        bytes: content.byteLength,
        algorithm: 'sha256' as const,
        digest: createHash('sha256').update(content).digest('hex'),
      });
    } catch {
      throw new Error(`Cannot hash missing or unreadable artifact: ${path}`);
    }
  }
}

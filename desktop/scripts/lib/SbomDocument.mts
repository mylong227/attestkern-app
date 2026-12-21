/**
 * W11 发布供应链：从根 `package-lock.json`（lockfileVersion 3）生成 SPDX-2.3
 * 形状的最小 SBOM（包清单 + 依赖关系），供发布证据归档与审计。
 *
 * 边界（如实说明）：
 * - 这是“SPDX-like”，只覆盖锁文件能证明的字段（名称、版本、许可证声明、
 *   直接/间接依赖边）；不含文件级哈希或源码扫描结果，不能冒充完整合规证明。
 * - 许可证字段来自锁文件元数据，缺失时写 `NOASSERTION`，不猜许可证。
 * - 输出是纯 JSON 数据，不含时间戳以外的环境信息，便于比较和重放。
 */

/** 锁文件中一个 `packages` 条目（仅读取用到的字段）。 */
type LockPackage = Readonly<Record<string, unknown>>;

/** 锁文件根结构（部分字段）。 */
type LockDocument = Readonly<Record<string, unknown>>;

/** SBOM 生成选项。 */
export interface SbomDocumentOptions {
  /** 文档名（缺省取根包名）。 */
  readonly name?: string | undefined;
  /** 文档版本（缺省取根版本）。 */
  readonly version?: string | undefined;
  /** 生成时间（ISO 字符串；缺省 `new Date().toISOString()`）。 */
  readonly createdAt?: string | undefined;
  /** 文档命名空间 URI 前缀（缺省 `https://attestkern.local/spdx/`）。 */
  readonly namespaceBase?: string | undefined;
}

/** 单个 SPDX 包条目。 */
export interface SbomPackageEntry {
  readonly SPDXID: string;
  readonly name: string;
  readonly versionInfo: string;
  readonly licenseConcluded: string;
  readonly licenseDeclared: string;
  readonly downloadLocation: string;
  readonly filesAnalyzed: boolean;
  readonly externalRefs?: readonly {
    readonly referenceCategory: string;
    readonly referenceType: string;
    readonly referenceLocator: string;
  }[];
}

/** SPDX 关系条目。 */
export interface SbomRelationship {
  readonly spdxElementId: string;
  readonly relationshipType: string;
  readonly relatedSpdxElement: string;
}

/** 生成的 SPDX 文档。 */
export interface SbomDocumentData {
  readonly spdxVersion: string;
  readonly dataLicense: string;
  readonly SPDXID: string;
  readonly name: string;
  readonly documentNamespace: string;
  readonly creationInfo: {
    readonly created: string;
    readonly creators: readonly string[];
  };
  readonly packages: readonly SbomPackageEntry[];
  readonly relationships: readonly SbomRelationship[];
}

/** SPDX 输出器（纯解析 + 序列化，不读写环境）。 */
export class SbomDocument {
  private static readonly spdxVersion = 'SPDX-2.3';
  private static readonly documentId = 'SPDXRef-DOCUMENT';
  private static readonly rootId = 'SPDXRef-Package-root';

  private constructor(private readonly data: SbomDocumentData) {}

  /**
   * 从锁文件 JSON 文本生成 SBOM。
   * @param lockfileText package-lock.json 原文。
   * @param options 名称/版本/时间覆盖。
   * @returns 不可变 SBOM 文档。
   */
  public static fromLockfile(
    lockfileText: string,
    options: SbomDocumentOptions = {},
  ): SbomDocument {
    let parsed: unknown;
    try {
      parsed = JSON.parse(lockfileText);
    } catch {
      throw new Error('SBOM: package-lock.json is not valid JSON');
    }
    if (!SbomDocument.isRecord(parsed)) {
      throw new Error('SBOM: package-lock.json root must be an object');
    }
    const lock = parsed as LockDocument;
    const rawPackages: unknown = lock['packages'];
    if (!SbomDocument.isRecord(rawPackages)) {
      throw new Error('SBOM: package-lock.json must contain a packages object (lockfileVersion 3)');
    }
    const packagesRecord: Record<string, unknown> = rawPackages;
    const rootRaw: unknown = packagesRecord[''];
    const root: LockPackage = SbomDocument.isRecord(rootRaw) ? rootRaw : {};
    const name =
      options.name ??
      SbomDocument.textOf(root['name']) ??
      SbomDocument.textOf(lock['name']) ??
      'unknown';
    const version =
      options.version ??
      SbomDocument.textOf(root['version']) ??
      SbomDocument.textOf(lock['version']) ??
      '0.0.0';
    const createdAt = options.createdAt ?? new Date().toISOString();
    const namespaceBase = options.namespaceBase ?? 'https://attestkern.local/spdx/';

    const entries = Object.entries(packagesRecord).filter(
      (entry): entry is [string, LockPackage] => SbomDocument.isRecord(entry[1]),
    );
    entries.sort(([left], [right]) => left.localeCompare(right));
    const idByPath = new Map<string, string>();
    let packageIndex = 0;
    for (const [path] of entries) {
      if (path === '') {
        idByPath.set(path, SbomDocument.rootId);
      } else {
        idByPath.set(path, `SPDXRef-Package-${packageIndex}`);
        packageIndex += 1;
      }
    }
    const ordered: SbomPackageEntry[] = [];
    for (const [path, entry] of entries) {
      const entryId = idByPath.get(path) ?? 'SPDXRef-Package-unknown';
      ordered.push(SbomDocument.packageEntry(path, entry, name, version, entryId));
    }

    const relationships: SbomRelationship[] = [];
    for (const [path, entry] of entries) {
      const ownerId = idByPath.get(path);
      if (ownerId === undefined) continue;
      const dependencyNames = SbomDocument.dependencyNames(entry);
      for (const dependencyName of dependencyNames) {
        const targetPath = SbomDocument.resolveDependency(entries, path, dependencyName);
        const targetId = targetPath === undefined ? undefined : idByPath.get(targetPath);
        if (targetId === undefined) continue;
        relationships.push({
          spdxElementId: ownerId,
          relationshipType: 'DEPENDS_ON',
          relatedSpdxElement: targetId,
        });
      }
    }
    relationships.unshift({
      spdxElementId: SbomDocument.documentId,
      relationshipType: 'DESCRIBES',
      relatedSpdxElement: SbomDocument.rootId,
    });
    relationships.sort((left, right) =>
      `${left.spdxElementId}|${left.relationshipType}|${left.relatedSpdxElement}`.localeCompare(
        `${right.spdxElementId}|${right.relationshipType}|${right.relatedSpdxElement}`,
      ),
    );
    const encodedName = encodeURIComponent(name);
    const encodedVersion = encodeURIComponent(version);
    const document: SbomDocumentData = {
      spdxVersion: SbomDocument.spdxVersion,
      dataLicense: 'CC0-1.0',
      SPDXID: SbomDocument.documentId,
      name: `${name}@${version}`,
      documentNamespace: `${namespaceBase}${encodedName}/${encodedVersion}/${encodeURIComponent(createdAt)}`,
      creationInfo: {
        created: createdAt,
        creators: ['Tool: attestkern-supply-chain-sbom'],
      },
      packages: ordered,
      relationships,
    };
    return new SbomDocument(document);
  }

  /** 返回深层冻结的纯数据副本。 */
  public toJSON(): SbomDocumentData {
    return JSON.parse(JSON.stringify(this.data)) as SbomDocumentData;
  }

  /** 返回序列化 JSON 字符串（用于写盘或摘要）。 */
  public toJsonText(): string {
    return `${JSON.stringify(this.data, null, 2)}\n`;
  }

  /** 按名称查找包条目（供判据/发布检查使用）。 */
  public findPackage(name: string): SbomPackageEntry | undefined {
    return this.data.packages.find((entry) => entry.name === name);
  }

  /** 当前包数量。 */
  public get packageCount(): number {
    return this.data.packages.length;
  }

  /** 生成单个包的 SPDX 条目；根条目用根名称/版本。 */
  private static packageEntry(
    path: string,
    entry: LockPackage,
    rootName: string,
    rootVersion: string,
    id: string,
  ): SbomPackageEntry {
    if (path === '') {
      return {
        SPDXID: id,
        name: rootName,
        versionInfo: rootVersion,
        licenseConcluded: 'NOASSERTION',
        licenseDeclared: SbomDocument.textOf(entry['license']) ?? 'NOASSERTION',
        downloadLocation: 'NOASSERTION',
        filesAnalyzed: false,
      };
    }
    const packageName =
      SbomDocument.textOf(entry['name']) ?? SbomDocument.nameFromLockPath(path) ?? path;
    const packageVersion = SbomDocument.textOf(entry['version']) ?? 'NOASSERTION';
    const license = SbomDocument.textOf(entry['license']) ?? 'NOASSERTION';
    return {
      SPDXID: id,
      name: packageName,
      versionInfo: packageVersion,
      licenseConcluded: 'NOASSERTION',
      licenseDeclared: license,
      downloadLocation: 'NOASSERTION',
      filesAnalyzed: false,
      externalRefs: [
        {
          referenceCategory: 'PACKAGE-MANAGER',
          referenceType: 'purl',
          referenceLocator: SbomDocument.purl(packageName, packageVersion),
        },
      ],
    };
  }

  private static dependencyNames(entry: LockPackage): readonly string[] {
    const names = new Set<string>();
    for (const field of [
      entry['dependencies'],
      entry['optionalDependencies'],
      entry['peerDependencies'],
    ]) {
      if (!SbomDocument.isRecord(field)) continue;
      for (const key of Object.keys(field)) names.add(key);
    }
    return [...names];
  }

  /**
   * 在扁平化锁文件里解析依赖目标：先找与依赖方同级的嵌套路径，
   * 再逐级向上找祖先作用域的 `node_modules/<name>`，最后回退到任意匹配。
   */
  private static resolveDependency(
    entries: readonly [string, LockPackage][],
    ownerPath: string,
    dependencyName: string,
  ): string | undefined {
    const byPath = new Map(entries.map(([path, entry]) => [path, entry] as const));
    let scope = ownerPath;
    for (;;) {
      const prefix = scope === '' ? '' : `${scope}/`;
      const candidate = `${prefix}node_modules/${dependencyName}`;
      if (byPath.has(candidate)) return candidate;
      if (scope === '') break;
      const index = scope.lastIndexOf('/node_modules/');
      if (index < 0) {
        scope = '';
      } else {
        scope = scope.slice(0, index);
      }
    }
    for (const [path, entry] of entries) {
      if (SbomDocument.textOf(entry['name']) === dependencyName) return path;
      if (SbomDocument.nameFromLockPath(path) === dependencyName) return path;
    }
    return undefined;
  }

  private static nameFromLockPath(path: string): string | undefined {
    const marker = 'node_modules/';
    const index = path.lastIndexOf(marker);
    if (index < 0) return undefined;
    const rest = path.slice(index + marker.length);
    if (rest === '') return undefined;
    if (rest.startsWith('@')) {
      const parts = rest.split('/');
      return parts.length >= 2 ? `${parts[0] ?? ''}/${parts[1] ?? ''}` : rest;
    }
    return rest.split('/')[0];
  }

  private static purl(name: string, version: string): string {
    const encodedName = name.startsWith('@') ? `%40${name.slice(1)}` : encodeURIComponent(name);
    const encodedVersion = version === 'NOASSERTION' ? '' : `@${encodeURIComponent(version)}`;
    return `pkg:npm/${encodedName}${encodedVersion}`;
  }

  private static textOf(value: unknown): string | undefined {
    return typeof value === 'string' && value !== '' ? value : undefined;
  }

  private static isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}

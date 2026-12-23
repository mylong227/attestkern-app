/**
 * 打包载荷一致性校验（构建门禁）。
 *
 * ## 为什么需要（2026-11-14 用户报障：安装版「本地 Harness 未能启动」）
 *
 * `desktop/release/win-unpacked` 是 `electron-builder --dir`（`npm run pack`）的产物，
 * 而只重打安装包的 `npm run installer` 会**原样复用**它。当天源码一侧已经修好
 * 「从 PowerShell 7 终端启动时 DPAPI 凭据解密失败」（见
 * `src/apps/cli/windowsPowerShellModulePath.ts`），但 `release/win-unpacked` 还是 6 天前的
 * 旧 stage：侧车入口里没有那处修复、`vendored kernel` 还是 alpha.15。结果安装包「看起来
 * 是新的」（NSIS 外观改了、图标改了），实际载荷是旧的 ⇒ 安装版启动即失败。
 *
 * 这里的判据只做一件事：**把「将要发布/已经打包的载荷」与「当前工作树刚构建的产物」
 * 逐字节对齐**。任何一处不一致都让构建失败，而不是等到用户装完才发现。
 *
 * ## 载荷清单
 *
 *   · `package.json` / `dist/src/apps/cli/exec.js`：后端根（`ATTESTKERN_BACKEND_ROOT`，缺省=应用根）；
 *   · `web/dist/index.html`：应用根的前端产物；
 *   · `dist/main.cjs` + `dist/icon.*`：`app.asar` 内的桌面壳产物。
 *
 * `stageHarness.mts` 把清单哈希写进 `BUILD_INFO.json`；`verifyPackage.mts` 与
 * `buildInstaller.mts` 用同一份清单复核。纯静态类，无实例状态。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';

const require = createRequire(import.meta.url);

/**
 * 载荷文件清单（源目录 → 载荷内前缀）。
 *
 * 只核对 3 个入口文件是不够的：`npm run installer` 会复用旧 `win-unpacked`，改动落在
 * 其他后端模块 / 前端 chunk / `preload.cjs` 时仍然全绿。这里改为**整树文件级哈希**：
 * 源树里每个文件都必须在载荷里存在且逐字节一致。
 */
const PAYLOAD_TREES: readonly { source: 'backend' | 'web'; sourceDir: string; payloadPrefix: string }[] =
  Object.freeze([
    Object.freeze({ source: 'backend', sourceDir: 'dist', payloadPrefix: 'dist' }),
    // stage 把应用根的 `web/dist` 拷成载荷里的 `web/`（同级布局是 NativeKernel 等路径解析的前提）。
    Object.freeze({ source: 'web', sourceDir: join('web', 'dist'), payloadPrefix: 'web' }),
  ]);

/** 载荷里必须与工作树逐字节一致的顶层文件。 */
const PAYLOAD_TOP_FILES: readonly { source: 'backend' | 'web'; sourcePath: string; payloadPath: string }[] =
  Object.freeze([
    Object.freeze({ source: 'backend', sourcePath: 'package.json', payloadPath: 'package.json' }),
  ]);

/** Electron packaging omits source maps; validate that omission only for files in declared payload trees. */
const PAYLOAD_OMITTED_SOURCE_MAP = /\.map$/u;

/** 桌面壳 `app.asar` 里必须存在、且与 `desktop/dist` 一致的脚本文件后缀。 */
const DESKTOP_SCRIPT_EXTENSIONS = /\.(?:cjs|js|mjs|json)$/u;

/** 桌面壳 `app.asar` 里必须存在的图标资源（任务栏/窗口/托盘）。 */
const DESKTOP_ASSETS: readonly string[] = Object.freeze([
  'dist/icon.ico',
  'dist/icon.png',
  'dist/icon-busy.png',
]);

/** 载荷来源（校验时由调用方给出绝对路径）。 */
export interface PayloadSources {
  /** 后端工作树根。 */
  readonly backendRoot: string;
  /** 前端产物根。 */
  readonly webRoot: string;
}

/**
 * 构建信息（写进 `BUILD_INFO.json`，随安装包一起发布，排障时能直接看出载荷版本）。
 */
export interface BuildInfo {
  /** 产品名。 */
  product: string;
  /** 版本号。 */
  version: string;
  /** 内核依赖钉定形态（读不到为 null）。 */
  kernel: string | null;
  /** 构建时刻（ISO）。 */
  builtAt: string;
  /** git HEAD。 */
  git: { commit: string | null; ref: string | null };
  /** 载荷文件哈希表（载荷内路径 → sha256）。 */
  files: Record<string, string>;
}

/** 校验结果：问题列表 + 读到的构建信息（缺文件时为 null）。 */
export interface PayloadReport {
  /** 问题列表（空即通过）。 */
  problems: string[];
  /** 读到的构建信息（缺文件/不可解析时为 null）。 */
  info: BuildInfo | null;
}

/** `@electron/asar` 的软依赖契约（lazy require，缺失时 fail-closed 上报）。 */
interface AsarLib {
  extractFile: (archive: string, name: string) => Buffer;
  listPackage: (archive: string) => string[];
}

/** 打包载荷一致性校验器。 */
export class PackagedPayloadCheck {
  /** 静态工具类：禁止实例化。 */
  private constructor() {
    throw new Error('PackagedPayloadCheck 只提供静态方法');
  }

  /**
   * 计算文件的 SHA-256。
   * @param file 绝对路径。
   * @returns 十六进制摘要；文件不存在/不可读时为 null。
   */
  public static hashFile(file: string): string | null {
    if (!existsSync(file)) return null;
    try {
      return createHash('sha256').update(readFileSync(file)).digest('hex');
    } catch {
      return null;
    }
  }

  /**
   * 递归列出目录下所有文件（相对路径，POSIX 分隔符）。
   * @param dir 绝对目录
   * @param out 输出数组
   * @returns 相对路径列表
   */
  private static walk(dir: string, base = dir, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        PackagedPayloadCheck.walk(full, base, out);
      } else {
        out.push(relative(base, full).replace(/\\/gu, '/'));
      }
    }
    return out;
  }

  /**
   * 生成「载荷内路径 → 源文件哈希」的完整清单。
   * @param sources 载荷来源根
   * @returns 文件哈希表
   */
  public static treeHashes(sources: PayloadSources): Record<string, string> {
    const files: Record<string, string> = {};
    for (const entry of PAYLOAD_TOP_FILES) {
      if (entry.payloadPath === 'package.json') {
        // stage trims workspace/development scripts from the manifest; the packaged copy is not byte-identical to the repo manifest.
        const sourcePath = join(PackagedPayloadCheck.sourceRoot(sources, entry.source), entry.sourcePath);
        const expected = PackagedPayloadCheck.payloadManifest(PackagedPayloadCheck.readJson(sourcePath));
        files[entry.payloadPath] = createHash('sha256').update(JSON.stringify(expected)).digest('hex');
        continue;
      }
      const sourcePath = join(PackagedPayloadCheck.sourceRoot(sources, entry.source), entry.sourcePath);
      const hash = PackagedPayloadCheck.hashFile(sourcePath);
      if (hash === null) {
        throw new Error(`缺少载荷文件：${entry.sourcePath}（先运行 npm run build / npm run build:web）`);
      }
      files[entry.payloadPath] = hash;
    }
    for (const tree of PAYLOAD_TREES) {
      const dir = join(PackagedPayloadCheck.sourceRoot(sources, tree.source), tree.sourceDir);
      if (!existsSync(dir)) {
        throw new Error(`缺少载荷目录：${tree.sourceDir}（先运行 npm run build / npm run build:web）`);
      }
      for (const rel of PackagedPayloadCheck.walk(dir)) {
        if (PAYLOAD_OMITTED_SOURCE_MAP.test(rel)) continue;
        const hash = PackagedPayloadCheck.hashFile(join(dir, rel));
        if (hash === null) throw new Error(`读取载荷文件失败：${tree.sourceDir}/${rel}`);
        files[tree.payloadPrefix === '' ? rel : `${tree.payloadPrefix}/${rel}`] = hash;
      }
    }
    return files;
  }

  /**
   * 读取 git HEAD（不 spawn git：受限环境/无 git 也能跑）。
   * @param repoRoot 仓库根。
   * @returns 提交与引用；读不到均为 null。
   */
  public static readGitHead(repoRoot: string): { commit: string | null; ref: string | null } {
    const dotGit = join(repoRoot, '.git');
    try {
      const head = readFileSync(join(dotGit, 'HEAD'), 'utf8').trim();
      if (!head.startsWith('ref: ')) return { commit: head, ref: null };
      const ref = head.slice(5);
      const refFile = join(dotGit, ref);
      const commit = existsSync(refFile) ? readFileSync(refFile, 'utf8').trim() : null;
      return { commit, ref };
    } catch {
      return { commit: null, ref: null };
    }
  }

  /**
   * 生成当前工作树的构建信息（供 stage 写入 `BUILD_INFO.json`）。
   * @param sources 载荷来源根。
   * @param now 构建时间（测试可注入固定时钟）。
   * @returns 构建信息。
   */
  public static buildInfo(sources: PayloadSources, now: Date = new Date()): BuildInfo {
    const pkg = PackagedPayloadCheck.readJson(join(sources.backendRoot, 'package.json'));
    const files: Record<string, string> = PackagedPayloadCheck.treeHashes(sources);
    const dependencies = PackagedPayloadCheck.dependenciesOf(pkg);
    return {
      product: 'AttestKernel',
      version: typeof pkg['version'] === 'string' ? pkg['version'] : 'unknown',
      kernel:
        typeof dependencies['@attestkern/kernel'] === 'string'
          ? dependencies['@attestkern/kernel']
          : null,
      builtAt: now.toISOString(),
      git: PackagedPayloadCheck.readGitHead(
        PackagedPayloadCheck.sourceRoot(sources, 'backend'),
      ),
      files,
    };
  }

  /**
   * 校验已打包（或已 stage）的 harness 是否仍是当前工作树的产物。
   * @param payloadDir 载荷内的 harness 目录。
   * @param sources 当前工作树的载荷来源根。
   * @returns 校验结果。
   */
  public static inspectHarness(payloadDir: string, sources: PayloadSources): PayloadReport {
    const problems: string[] = [];
    const infoFile = join(payloadDir, 'BUILD_INFO.json');
    let info: BuildInfo | null = null;
    if (!existsSync(infoFile)) {
      problems.push(
        'harness 缺少 BUILD_INFO.json（不是当前 stage 生成的载荷）——先运行 npm run stage 并重新打包',
      );
    } else {
      try {
        info = PackagedPayloadCheck.normalizeBuildInfo(
          PackagedPayloadCheck.readJson(infoFile),
        );
      } catch (error) {
        problems.push(`harness 的 BUILD_INFO.json 不可解析：${String(error)}`);
      }
    }
    if (info !== null) {
      try {
        const packaged = PackagedPayloadCheck.payloadManifest(PackagedPayloadCheck.readJson(join(payloadDir, 'package.json')));
        const source = PackagedPayloadCheck.payloadManifest(PackagedPayloadCheck.readJson(join(sources.backendRoot, 'package.json')));
        if (JSON.stringify(packaged) !== JSON.stringify(source)) problems.push('harness package.json differs from the canonical runtime manifest');
      } catch (error) {
        problems.push(`harness package.json is unreadable: ${String(error)}`);
      }
    }
    let expectedFiles: Record<string, string>;
    try {
      expectedFiles = PackagedPayloadCheck.treeHashes(sources);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
      return { problems, info };
    }
    for (const [payloadPath, expected] of Object.entries(expectedFiles)) {
      let actual: string | null;
      if (payloadPath === 'package.json') {
        try {
          const manifest = PackagedPayloadCheck.readJson(join(payloadDir, payloadPath));
          actual = createHash('sha256').update(JSON.stringify(PackagedPayloadCheck.payloadManifest(manifest))).digest('hex');
        } catch {
          actual = null;
        }
      } else {
        actual = PackagedPayloadCheck.hashFile(join(payloadDir, payloadPath));
      }
      if (actual === null) {
        problems.push(`载荷缺少 ${payloadPath}`);
      } else if (actual !== expected) {
        problems.push(
          `载荷与当前构建不一致：${payloadPath}（旧包？先运行 npm run stage 再重新打包）`,
        );
      } else if (info !== null && info.files[payloadPath] !== expected) {
        problems.push(`BUILD_INFO.json 记录的 ${payloadPath} 哈希与载荷不符`);
      }
    }
    // 载荷里多出来的文件（旧模块残留）同样可疑：stage 是整目录重建，不应出现。
    const extras = Object.keys(info?.files ?? {}).filter((path) =>
      expectedFiles[path] === undefined && !PAYLOAD_OMITTED_SOURCE_MAP.test(path));
    for (const path of extras) problems.push(`BUILD_INFO.json 记录了当前工作树不存在的 ${path}`);
    return { problems, info };
  }

  /**
   * 校验 `app.asar` 里的桌面壳产物是否与 `desktop/dist` 一致，并确认图标资源已入包。
   * @param asarFile `resources/app.asar` 绝对路径。
   * @param desktopDist `desktop/dist` 目录。
   * @returns 校验结果（桌面壳无 BUILD_INFO，info 恒为 null）。
   */
  public static inspectDesktop(asarFile: string, desktopDist: string): PayloadReport {
    const problems: string[] = [];
    if (!existsSync(asarFile)) {
      return { problems: ['缺少 resources/app.asar'], info: null };
    }
    let asar: AsarLib;
    try {
      asar = require('@electron/asar') as AsarLib;
    } catch (error) {
      return { problems: [`缺少 @electron/asar（先 npm install）：${String(error)}`], info: null };
    }
    // 全量脚本/清单文件：此前只核对 main.cjs，preload.cjs 与其他模块变更会被静默放过。
    let desktopScripts: string[] = [];
    try {
      desktopScripts = PackagedPayloadCheck.walk(desktopDist).filter((rel) =>
        DESKTOP_SCRIPT_EXTENSIONS.test(rel),
      );
    } catch {
      problems.push('desktop/dist 不可读（先运行 npm run build）');
    }
    for (const rel of desktopScripts) {
      const expected = PackagedPayloadCheck.hashFile(join(desktopDist, rel));
      if (expected === null) {
        problems.push(`desktop/dist 缺少 ${rel}（先运行 npm run build）`);
        continue;
      }
      try {
        const packed = asar.extractFile(asarFile, `dist/${rel}`);
        const actual = createHash('sha256').update(packed).digest('hex');
        if (actual !== expected) {
          problems.push(`app.asar 内的 dist/${rel} 不是当前构建（先运行 npm run pack）`);
        }
      } catch {
        problems.push(`app.asar 内缺少 dist/${rel}`);
      }
    }
    let listed: string[] = [];
    try {
      listed = asar.listPackage(asarFile);
    } catch (error) {
      problems.push(`app.asar 不可读：${String(error)}`);
    }
    const entries = new Set(
      listed.map((item) => item.replace(/\\/gu, '/').replace(/^\/+/u, '')),
    );
    for (const asset of DESKTOP_ASSETS) {
      if (entries.size > 0 && !entries.has(asset)) {
        problems.push(`app.asar 内缺少图标资源 ${asset}`);
      }
    }
    return { problems, info: null };
  }

  /**
   * 解析载荷来源对应的根目录。
   * @param sources 来源根。
   * @param source 来源标识。
   * @returns 绝对路径。
   */
  public static sourceRoot(sources: PayloadSources, source: 'backend' | 'web'): string {
    return source === 'web' ? sources.webRoot : sources.backendRoot;
  }

  /** Canonical runtime manifest; the repository copy is trimmed by StagePackageLock before installation. */
  private static payloadManifest(raw: Record<string, unknown>): Record<string, unknown> {
    const manifest = structuredClone(raw);
    delete manifest['workspaces'];
    delete manifest['devDependencies'];
    delete manifest['scripts'];
    delete manifest['allowScripts'];
    return manifest;
  }

  /**
   * 读一份 JSON；坏文件抛错由调用方转成问题项。
   * @param file 绝对路径。
   * @returns 解析结果。
   */
  public static readJson(file: string): Record<string, unknown> {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  }

  /**
   * 从 package.json 取依赖表（dependencies 优先，退 optionalDependencies）。
   * @param pkg package.json 内容。
   * @returns 依赖表。
   */
  public static dependenciesOf(pkg: Record<string, unknown>): Record<string, unknown> {
    const dependencies = pkg['dependencies'];
    if (dependencies !== null && typeof dependencies === 'object') {
      return dependencies as Record<string, unknown>;
    }
    const optional = pkg['optionalDependencies'];
    if (optional !== null && typeof optional === 'object') {
      return optional as Record<string, unknown>;
    }
    return {};
  }

  /**
   * 把未知 JSON 收窄成 BuildInfo（字段缺失按 null/空表处理，避免读坏文件时崩）。
   * @param raw 原始 JSON。
   * @returns 构建信息。
   */
  public static normalizeBuildInfo(raw: Record<string, unknown>): BuildInfo {
    const git = raw['git'];
    const files = raw['files'];
    const gitRecord = (git !== null && typeof git === 'object' ? git : {}) as Record<string, unknown>;
    return {
      product: typeof raw['product'] === 'string' ? raw['product'] : 'AttestKernel',
      version: typeof raw['version'] === 'string' ? raw['version'] : 'unknown',
      kernel: typeof raw['kernel'] === 'string' ? raw['kernel'] : null,
      builtAt: typeof raw['builtAt'] === 'string' ? raw['builtAt'] : '',
      git: {
        commit: typeof gitRecord['commit'] === 'string' ? gitRecord['commit'] : null,
        ref: typeof gitRecord['ref'] === 'string' ? gitRecord['ref'] : null,
      },
      files:
        files !== null && typeof files === 'object'
          ? ({ ...files } as Record<string, string>)
          : {},
    };
  }
}

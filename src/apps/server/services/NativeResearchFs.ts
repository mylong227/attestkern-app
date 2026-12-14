import { readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { NativeKernel } from '../../../host/kernel/platform.ts';

/** 文件树扫描结果（`fs.scan_tree` 面；`root` 以调用方 lexical 形态为准）。 */
export interface ScanTreeResult {
  readonly tree: readonly unknown[];
}

/** 路径搜索命中（`fs.search_paths` 面，SearchHit 形状子集）。 */
export interface SearchPathsHit {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
}

/** 文件遍历结果（`fs.walk_files` 面）。 */
export interface WalkFilesResult {
  readonly files: readonly string[];
  readonly truncated: boolean;
}

/** 遍历选项（缺省与 kernel `WorkspaceFileWalker` 同值）。 */
export interface WalkOptions {
  readonly maxFiles?: number;
  readonly maxDepth?: number;
  readonly includeHidden?: boolean;
  readonly ignoredDirs?: readonly string[];
}

/**
 * 原生调研 fs 客户端（R36 文件调研底座）：把文件树扫描 / 路径搜索 / 文件遍历路由到
 * Rust 内核 in-process（`fs.scan_tree` / `fs.search_paths` / `fs.walk_files`，显式 root
 * 参数，不取内核状态锁）。
 *
 * 契约：内核不可用或调用失败时方法返回 `undefined`——**undefined = 回退 JS 实现**的
 * 信号（与 NativeBackend 的 fail-closed 同构；此处回退是行为保持路径而非放行）。
 * JS 回退与原生路径的逐字节对等由 `tests/fsResearchParity.test.ts` 与内核
 * `tests/unit/workspaceWalkerParity.test.ts` 双侧钉住。
 */
export class NativeResearchFs {
  /** 已加载的原生内核句柄；构造时已通过 available() 探测。 */
  private readonly kernel: NativeKernel;

  /**
   * @param kernel 已就绪的内核客户端（构造注入，统一经 {@link NativeResearchFs.tryCreate} 装配）。
   */
  private constructor(kernel: NativeKernel) {
    this.kernel = kernel;
  }

  /**
   * 尝试创建：原生件缺失/加载失败时返回 undefined（调用方走纯 JS 路径）。
   * @returns 就绪的客户端；不可用时 undefined。
   */
  public static tryCreate(): NativeResearchFs | undefined {
    const kernel = new NativeKernel();
    if (!kernel.available()) {
      return undefined;
    }
    return new NativeResearchFs(kernel);
  }

  /**
   * 文件树扫描（WorkspaceTree.scan 语义：隐藏项 + node_modules 跳过、名字排序、深度上限）。
   * @param root 工作区根（绝对路径）。
   * @param path 树起点（相对或绝对）。
   * @param depth 深度上限。
   * @returns 树节点数组；不可用/失败（含越界）时 undefined（调用方回退 JS 并自行报错）。
   */
  public scanTree(root: string, path: string, depth: number): ScanTreeResult | undefined {
    try {
      const parsed = this.kernel.scanTree(root, path, depth);
      return parsed.ok ? { tree: parsed.tree } : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * 路径搜索（WorkspaceSearchService.searchFiles 语义：BFS、三重上限、基名优先排序）。
   * @param root 工作区根（绝对路径）。
   * @param needle 已小写化的查询词。
   * @param options 上限覆盖（limit / maxDepth / maxVisited，缺省与 app 出厂值一致）。
   * @returns 命中数组；不可用/失败时 undefined。
   */
  public searchPaths(
    root: string,
    needle: string,
    options: { readonly limit?: number; readonly maxDepth?: number; readonly maxVisited?: number } = {},
  ): readonly SearchPathsHit[] | undefined {
    try {
      const parsed = this.kernel.searchPaths(root, needle, options);
      if (!parsed.ok) {
        return undefined;
      }
      return parsed.files.map((file) => ({ id: file.id, label: file.label, hint: file.hint }));
    } catch {
      return undefined;
    }
  }

  /**
   * 文件遍历（WorkspaceFileWalker 语义：LIFO DFS、默认忽略目录、跳过符号链接、截断回报）。
   * @param root 工作区根（绝对路径）。
   * @param options 遍历选项。
   * @returns 遍历结果；不可用/失败时 undefined。
   */
  public walkFiles(root: string, options: WalkOptions = {}): WalkFilesResult | undefined {
    try {
      const parsed = this.kernel.walkFiles(root, options);
      return parsed.ok ? { files: parsed.files, truncated: parsed.truncated } : undefined;
    } catch {
      return undefined;
    }
  }
}

/** JS 遍历回退的缺省上限（与 kernel `WorkspaceFileWalker` 出厂值同值镜像）。 */
const LIST_MAX_FILES = 20000;
const LIST_MAX_DEPTH = 32;
/** 默认忽略的目录名（kernel `WorkspaceFileWalker.DEFAULT_IGNORED_DIRS` 逐字镜像，22 项）。 */
const LIST_IGNORED_DIRS: ReadonlySet<string> = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.next',
  '.nuxt',
  '.cache',
  '.attestkern',
  '.attestkern-worktrees',
  'eval-data',
  'third-party',
]);

/**
 * 工作区文件遍历的 **JS 回退实现**（kernel `WorkspaceFileWalker.list` 的逐字镜像）：
 * LIFO DFS、忽略目录、跳过符号链接、正斜杠相对路径、字典序、maxFiles 截断显式回报。
 *
 * 存在理由（复用优先自证）：内核 `WorkspaceFileWalker` 不在 vendored 内核的 curated
 * 子路径导出面里，app 无法直接复用；本实现同时承担 (a) 内容搜索无原生时的回退、
 * (b) `tests/fsResearchParity.test.ts` 对 `fs.walk_files` 的 JS 参考实现——单一来源，
 * 不与内核实现各自演化（对等测试钉住）。
 */
export class WorkspaceFileLister {
  private readonly root: string;
  private readonly ignored: ReadonlySet<string>;
  private readonly maxFiles: number;
  private readonly maxDepth: number;
  private readonly includeHidden: boolean;

  /**
   * @param root 工作区根（绝对路径）。
   * @param options 遍历选项（缺省取保守默认值）。
   */
  public constructor(root: string, options: WalkOptions = {}) {
    this.root = root;
    this.ignored = new Set([...LIST_IGNORED_DIRS, ...(options.ignoredDirs ?? [])]);
    this.maxFiles = options.maxFiles ?? LIST_MAX_FILES;
    this.maxDepth = options.maxDepth ?? LIST_MAX_DEPTH;
    this.includeHidden = options.includeHidden === true;
  }

  /**
   * 遍历工作区，返回相对 POSIX 路径清单（字典序）与截断标记。
   * @returns 文件清单与是否触达 maxFiles 上限；不可读目录静默跳过，绝不抛错。
   */
  public async list(): Promise<{ readonly files: readonly string[]; readonly truncated: boolean }> {
    const files: string[] = [];
    let truncated = false;
    const stack: { readonly dir: string; readonly depth: number }[] = [{ dir: this.root, depth: 0 }];
    outer: while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) {
        break;
      }
      const entries = await WorkspaceFileLister.readEntries(current.dir);
      for (const entry of entries) {
        if (files.length >= this.maxFiles) {
          truncated = true;
          break outer;
        }
        if (entry.isDirectory) {
          if (current.depth + 1 <= this.maxDepth && !this.ignored.has(entry.name) && this.shouldInclude(entry.name)) {
            stack.push({ dir: join(current.dir, entry.name), depth: current.depth + 1 });
          }
          continue;
        }
        if (entry.isFile && this.shouldInclude(entry.name)) {
          files.push(relative(this.root, join(current.dir, entry.name)).split(sep).join('/'));
        }
      }
    }
    return { files: files.sort(), truncated };
  }

  /**
   * 该名字是否应计入（隐藏项裁决）。
   * @param name 条目名
   * @returns 计入时为 true
   */
  private shouldInclude(name: string): boolean {
    return this.includeHidden || !name.startsWith('.');
  }

  /**
   * 读取目录条目（Dirent 语义：symlink 既非目录也非文件 ⇒ 整体跳过）；不可读返回空。
   * @param dir 目录绝对路径
   * @returns 条目列表（名字 + 类型）
   */
  private static async readEntries(
    dir: string,
  ): Promise<readonly { readonly name: string; readonly isDirectory: boolean; readonly isFile: boolean }[]> {
    try {
      const dirents = await readdir(dir, { withFileTypes: true });
      return dirents.map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDirectory(),
        isFile: entry.isFile(),
      }));
    } catch {
      return [];
    }
  }
}

import { AppText } from '../../i18n/AppText.ts';
import { readdir, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { WorkspaceGuard } from '../../../host/kernel/util.ts';
import { SafeFs } from './SafeFs.ts';
import type { NativeResearchFs } from './NativeResearchFs.ts';
import { AppError } from '../runtime/AppError.ts';

/** 列举深度硬上限：再深对 UI 左栏没有意义，只会放大同步遍历成本。 */
const MAX_LIST_DEPTH = 8;

/** 单次列举的节点预算：防止超大目录（构建产物）长时间占用事件循环。 */
const MAX_LIST_NODES = 5000;

/** 工作区树/文件读取依赖：工作区根以 getter 注入，支持运行时切换工作区后仍取最新根。 */
export interface WorkspaceTreeDeps {
  /** 当前生效工作区根（每次调用实时求值）。 */
  readonly workspaceRoot: () => string;
  /** 原生调研 fs 客户端（R36；缺省 undefined = 纯 JS 路径）。 */
  readonly native?: NativeResearchFs;
}

/**
 * 工作区文件 RPC 服务：树形列举（UI 左栏）与文件内容读取（DiffBlock / 代码视图）。
 *
 * 与 `FsExplorer` 的分工：本类**只服务工作区内部**，路径一律 resolve 后做前缀越界校验
 * （`list`）+ 复用 `safeReadFile` 的越界校验（`readFile`），与 HTTP /files 路由共用同一套
 * 安全逻辑；跨工作区的绝对路径对话框见 `FsExplorer`。
 */
export class WorkspaceTree {
  /** 当前工作区根（getter 注入，支持运行时切换项目）。 */
  private readonly workspaceRoot: () => string;
  /** 原生调研 fs 客户端（缺省 undefined = 纯 JS 路径）。 */
  private readonly native: NativeResearchFs | undefined;

  /**
   * @param deps 工作区根访问器与可选原生客户端
   */
  public constructor(deps: WorkspaceTreeDeps) {
    this.workspaceRoot = deps.workspaceRoot;
    this.native = deps.native;
  }

  /**
   * 列出工作区文件树（供 UI 左栏；防目录穿越）。
   * R36：原生路径优先（`fs.scan_tree`，语义与 JS scan 逐字节对等），不可用时回退本地扫描。
   * @param params `{ path?: string; depth?: number }`，path 缺省为 `.`，depth 缺省 2
   * @returns `{ root: string; tree: unknown[] }`
   */
  public async list(params: Record<string, unknown>): Promise<unknown> {
    const base = resolve(this.workspaceRoot());
    const requested = typeof params['path'] === 'string' ? params['path'] : '.';
    const rawDepth = typeof params['depth'] === 'number' ? params['depth'] : 2;
    const maxDepth = Number.isFinite(rawDepth)
      ? Math.max(0, Math.min(MAX_LIST_DEPTH, Math.floor(rawDepth)))
      : 2;
    // 不能用 `root.startsWith(base)`：`D:\w\app-secrets` 也以 `D:\w\app` 开头。
    // 复用 WorkspaceGuard：分隔符边界 + realpath（symlink/junction 逃逸）双重判定。
    const guard = new WorkspaceGuard(base);
    let root: string;
    try {
      root = guard.resolveSafe(requested);
    } catch {
      throw AppError.forbidden(AppText.t('路径越界工作区'));
    }
    const native = this.native?.scanTree(base, requested, maxDepth);
    if (native !== undefined) {
      return { root, tree: WorkspaceTree.insideOnly(guard, native.tree) };
    }
    return { root, tree: await this.scan(root, maxDepth, 0, { remaining: MAX_LIST_NODES }, guard) };
  }

  /**
   * 只保留仍落在工作区内的原生树节点；被跳过的目录整棵剪枝（连同其越界子项）。
   * 原生扫描不展开真实路径，不能把工作区软链/junction 指向的目录名直接返回给 UI。
   * @param guard 当前工作区根的路径守卫（词法 + realpath）
   * @param nodes 原生扫描返回的节点
   * @returns 已过滤的新节点数组，普通节点形状与内容保持不变
   */
  private static insideOnly(guard: WorkspaceGuard, nodes: readonly unknown[]): unknown[] {
    const out: unknown[] = [];
    for (const raw of nodes) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const node = raw as Record<string, unknown>;
      const path = node['path'];
      if (typeof path !== 'string' || !guard.isInside(path)) continue;
      const children = node['children'];
      out.push(
        Array.isArray(children)
          ? { ...node, children: WorkspaceTree.insideOnly(guard, children) }
          : node,
      );
    }
    return out;
  }

  /**
   * 判断工作区内某个路径当前是否是存在的普通文件（只读、无副作用）。
   *
   * 用途：回合结果卡的 artifact-only 行来自写工具回执；若文件在本轮后续被删除
   * （临时脚本/探针），回执仍会把它算成「新建」。这里给 UI 一个不打开文件就能核对
   * 是否仍存在的最小读接口。
   * @param params `{ path: string }`（工作区相对路径）
   * @returns `{ exists: boolean }`；越界/目录/不存在均为 false（fail-closed）
   */
  public exists(params: Record<string, unknown>): unknown {
    const rel = typeof params['path'] === 'string' ? params['path'] : '';
    if (rel === '') return { exists: false };
    const r = SafeFs.safeStat(this.workspaceRoot(), rel);
    return { exists: r.ok && r.isFile };
  }

  /**
   * 读取工作区内文件内容（供 UI DiffBlock/代码视图；防目录穿越 + 二进制/超长截断）。
   * @param params `{ path?: string; maxBytes?: number }`，maxBytes 缺省 200000
   * @returns `{ path, size, isBinary, truncated, content }`
   */
  public readFile(params: Record<string, unknown>): unknown {
    // #OBS-11：复用 safeReadFile 做工作区越界校验，与 HTTP /files 路由共一套安全逻辑。
    const rel = typeof params['path'] === 'string' ? params['path'] : '';
    const requested = typeof params['maxBytes'] === 'number' ? params['maxBytes'] : 200000;
    // 上限在**读取层**生效：10 MB 日志不再整块读入内存后只截前 200 KB。
    const max = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 200000;
    const r = SafeFs.safeReadFile(this.workspaceRoot(), rel, max);
    if (!r.ok) {
      if (r.reason === 'outside_workspace') throw AppError.forbidden(r.error);
      if (r.reason === 'not_found' || r.reason === 'not_file') throw AppError.notFound(r.error);
      if (r.reason === 'too_large' || r.reason === 'missing_path') {
        throw AppError.validation(r.error);
      }
      if (r.reason === 'workspace_unconfigured') throw AppError.unavailable(r.error);
      throw new AppError({ code: 'internal', message: r.error });
    }
    const buf = r.buffer;
    const isBinary = buf.includes(0);
    const content = isBinary ? '' : buf.toString('utf8').slice(0, max);
    return { path: rel, size: r.size, isBinary, truncated: r.size > max, content };
  }

  /**
   * 递归扫描目录（跳过隐藏项与 node_modules，限定深度）。
   * @param dir 绝对目录
   * @param maxDepth 最大深度
   * @param current 当前深度
   * @returns 树节点数组（`{ name, path, type, children? }`）
   */
  private async scan(
    dir: string,
    maxDepth: number,
    current: number,
    budget: { remaining: number },
    guard: WorkspaceGuard,
  ): Promise<unknown[]> {
    if (current >= maxDepth || budget.remaining <= 0) {
      return [];
    }
    let names: string[] = [];
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }
    const base = resolve(this.workspaceRoot());
    const out: unknown[] = [];
    for (const name of names.sort()) {
      if (budget.remaining <= 0) break;
      if (name.startsWith('.') || name === 'node_modules') {
        continue;
      }
      const full = join(dir, name);
      let isDir = false;
      try {
        isDir = (await stat(full)).isDirectory();
      } catch {
        continue;
      }
      const rel = relative(base, full) || '.';
      // stat 会跟随软链/junction：在进入目录前按真实落点剪枝，越界目标及其文件名不展示。
      if (!guard.isInside(rel)) continue;
      budget.remaining -= 1;
      const entry: Record<string, unknown> = { name, path: rel, type: isDir ? 'dir' : 'file' };
      if (isDir) {
        entry['children'] = await this.scan(full, maxDepth, current + 1, budget, guard);
      }
      out.push(entry);
    }
    return out;
  }
}

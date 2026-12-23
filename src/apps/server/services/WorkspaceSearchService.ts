import { RuntimeConfig } from '../../config/RuntimeConfig.ts';
import { readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { SEARCH_MAX_VISITED } from './AppLimits.ts';
import type { NativeResearchFs } from './NativeResearchFs.ts';
import { SEARCH_HIT_KIND } from '@attestkern/app-contracts';
import type { SearchHitKind } from '@attestkern/app-contracts';
import { WorkspaceGuard } from '../../../host/kernel/util.ts';

/** 搜索命中条目（文件 / 聊天标题 / 对话内容 / 工作区内容）。 */
export interface SearchHit {
  /** 条目类型：chat-text = 会话事件内容命中（2026-11-14 会话全文搜索）；content = 工作区文件内容命中（R36）。 */
  readonly kind: SearchHitKind;
  /** 文件为工作区相对路径；聊天 / chat-text 为会话 id。 */
  readonly id: string;
  /** 展示名（文件取基名，聊天 / chat-text 取会话标签）。 */
  readonly label: string;
  /** 补充信息（文件的目录前缀 / 聊天的更新时间 / chat-text、content 的命中片段），UI 以次要样式显示。 */
  readonly hint: string;
  /** chat-text、content：命中行数（其余类型无此字段）。 */
  readonly matchCount?: number;
}

/** 搜索依赖。 */
export interface WorkspaceSearchDeps {
  /** 当前工作区根（getter 注入，跟随项目切换）。 */
  readonly workspaceRoot: () => string;
  /** 会话清单（`SessionArchive.list` 的 sessions 字段）。 */
  readonly chats: () => Promise<
    readonly {
      readonly sessionId: string;
      readonly label: string;
      readonly workspace?: string;
      readonly updatedAt: string;
    }[]
  >;
  /** 会话内容搜索（SessionContentSearch.searchOf 的转发；truncated = 触达扫描上限）。 */
  readonly content: (query: string, limit: number) => Promise<{
    readonly hits: readonly {
      readonly sessionId: string;
      readonly label: string;
      readonly updatedAt: string;
      readonly matchCount: number;
      readonly snippet: string;
    }[];
    readonly truncated: boolean;
  }>;
  /** 工作区内容搜索（WorkspaceContentSearch.search 的转发，R36；缺省时 contents 组为空）。 */
  readonly contentsScan?: (query: string, limit: number) => Promise<{
    readonly hits: readonly SearchHit[];
    readonly truncated: boolean;
  }>;
  /** 原生调研 fs 客户端（R36；缺省 undefined = 纯 JS 路径）。 */
  readonly native?: NativeResearchFs;
}

/** 搜索上限（防御性：避免一次性把上万条路径推给 UI）。 */
const MAX_HITS = RuntimeConfig.server.searchMaxHits;

/** 遍历深度上限：够覆盖常规项目结构，又不至于在 monorepo 里卡住。 */
const MAX_DEPTH = RuntimeConfig.server.searchMaxDepth;

/** 访问条目数上限（防止超大仓库把一次搜索拖成秒级）。 */
const MAX_VISITED = SEARCH_MAX_VISITED;

/** 遍历时跳过的目录名（VCS / 依赖 / 构建产物 / 本工具自身产物）。 */
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'target',
  'coverage',
  '.next',
  '.venv',
  '__pycache__',
  '.attestkern',
  '.attestkern-worktrees',
]);

/**
 * 工作区搜索服务：一条查询同时搜「文件」与「聊天（历史会话）」。
 *
 * 对应 UI 的「+ → 文件和聊天」入口：用户在输入框里敲一个词，想找的是
 * 「那个文件」或「那次聊过的地方」，二者混排比只搜文件更贴合真实意图。
 *
 * 实现纪律：
 *  - **只读**：仅 `readdir` + `stat`，不打开文件内容、不建索引、不留缓存文件；
 *  - 有界：深度、访问条目数、命中数三重上限，任何一个触顶即停（宁可少给，不可卡住 UI）；
 *  - fail-closed：任何目录不可读（权限、竞态删除）都跳过该分支并继续，绝不整体抛错。
 */
export class WorkspaceSearchService {
  /**
   * @param deps 工作区根与会话清单两个取数器
   */
  public constructor(private readonly deps: WorkspaceSearchDeps) {}

  /**
   * 执行搜索。
   * @param query 查询词（空串返回空结果——空查询在 UI 侧应展示「最近项」而不是全量清单）
   * @param limit 每类命中上限（缺省 {@link MAX_HITS}）
   * @returns `{ files, chats, messages }`：文件按「基名命中优先、路径短优先」排序；messages 为会话内容命中
   */
  public async search(
    query: string,
    limit: number = MAX_HITS,
  ): Promise<{
    files: SearchHit[];
    chats: SearchHit[];
    messages: SearchHit[];
    messagesTruncated: boolean;
    contents: SearchHit[];
    contentsTruncated: boolean;
  }> {
    const needle = query.trim().toLowerCase();
    if (needle === '') {
      return {
        files: [],
        chats: [],
        messages: [],
        messagesTruncated: false,
        contents: [],
        contentsTruncated: false,
      };
    }
    // 三类来源共用同一个有限整数上限：NaN 回落缺省上限，Infinity 钳到配置上界。
    const requested = Number.isNaN(limit) ? MAX_HITS : limit;
    const capped = Math.max(1, Math.min(Math.floor(requested), MAX_HITS));
    const raw = await this.deps.content(needle, capped);
    const messages = raw.hits.map((m) => ({
      kind: SEARCH_HIT_KIND.chatText,
      id: m.sessionId,
      label: m.label,
      hint: m.snippet,
      matchCount: m.matchCount,
    }));
    // R36 内容搜索组：文件内容全文命中（原生遍历优先），缺省协作者时为空组。
    const contentsScan = await this.deps.contentsScan?.(needle, capped);
    return {
      files: this.searchFiles(needle, capped),
      chats: await this.searchChats(needle, capped),
      messages,
      messagesTruncated: raw.truncated,
      contents: contentsScan !== undefined ? [...contentsScan.hits] : [],
      contentsTruncated: contentsScan?.truncated ?? false,
    };
  }

  /**
   * 搜文件：BFS 遍历工作区，命中相对路径包含查询词的文件。
   * R36：原生路径优先（`fs.search_paths`，语义与 JS 逐字节对等），不可用时回退本方法 BFS。
   * @param needle 已小写化的查询词
   * @param limit 返回命中上限
   * @returns 命中排序后的文件条目（基名命中优先、路径短优先，最多 limit 条）
   */
  private searchFiles(needle: string, limit: number): SearchHit[] {
    const root = this.deps.workspaceRoot();
    const guard = new WorkspaceGuard(root);
    const native = this.deps.native?.searchPaths(root, needle, {
      limit,
      maxDepth: MAX_DEPTH,
      maxVisited: MAX_VISITED,
    });
    if (native !== undefined) {
      const hits = native.map((hit) => ({ kind: 'file' as const, id: hit.id, label: hit.label, hint: hit.hint }));
      // Native hits are capped before containment filtering; fall back to guarded traversal if any escape.
      if (hits.every((hit) => guard.isInside(hit.id))) return hits;
    }
    return this.scanFiles(root, guard, needle, limit);
  }

  /**
   * Bounded fallback path search: prune links that leave the workspace before reading them.
   * @param root Workspace root
   * @param guard Workspace boundary guard for lexical and real paths
   * @param needle Lowercased query
   * @param limit Maximum hits
   * @returns In-workspace hits sorted by name rank and path length
   */
  private scanFiles(root: string, guard: WorkspaceGuard, needle: string, limit: number): SearchHit[] {
    const hits: SearchHit[] = [];
    let visited = 0;
    const queue: { readonly dir: string; readonly depth: number }[] = [{ dir: root, depth: 0 }];
    while (queue.length > 0 && hits.length < limit * 4 && visited < MAX_VISITED) {
      const current = queue.shift();
      if (current === undefined) break;
      let entries: string[];
      try {
        entries = readdirSync(current.dir);
      } catch {
        continue;
      }
      for (const name of entries) {
        visited += 1;
        if (visited >= MAX_VISITED) break;
        const absolute = join(current.dir, name);
        let isDir = false;
        try {
          isDir = statSync(absolute).isDirectory();
        } catch {
          continue;
        }
        if (isDir) {
          if (current.depth + 1 <= MAX_DEPTH && !SKIP_DIRS.has(name)) {
            const relativeDir = relative(root, absolute).split(sep).join('/');
            if (guard.isInside(relativeDir)) queue.push({ dir: absolute, depth: current.depth + 1 });
          }
          continue;
        }
        // 路径统一用正斜杠参与匹配与展示：Windows 的原生反斜杠会让「src/ui」这类
        // 用户输入永远匹配不到，也会让命中排序（按路径长度）产生平台差异。
        const relativePath = relative(root, absolute).split(sep).join('/');
        if (relativePath.toLowerCase().includes(needle) && guard.isInside(relativePath)) {
          hits.push({
            kind: 'file',
            id: relativePath,
            label: name,
            hint: relativePath.slice(0, Math.max(0, relativePath.length - name.length - 1)) || '.',
          });
        }
      }
    }
    return hits.sort((a, b) => this.rank(a, b, needle)).slice(0, limit);
  }

  /**
   * 搜聊天：在会话标签里做包含匹配。
   * @param needle 已小写化的查询词
   * @param limit 返回命中上限
   * @returns 标签命中（大小写不敏感）的会话条目，取清单前 limit 条
   */
  private async searchChats(needle: string, limit: number): Promise<SearchHit[]> {
    let sessions: Awaited<ReturnType<WorkspaceSearchDeps['chats']>>;
    try {
      sessions = await this.deps.chats();
    } catch {
      return [];
    }
    return sessions
      .filter((session) => session.label.toLowerCase().includes(needle))
      .slice(0, limit)
      .map((session) => ({
        kind: 'chat' as const,
        id: session.sessionId,
        label: session.label,
        hint: session.updatedAt,
      }));
  }

  /**
   * 命中排序：基名命中优先于路径命中，其次路径短的优先。
   * 前者贴合「我要找的就是这个文件」，后者让「根目录附近的入口文件」浮到上面，
   * 避免 `docs/legacy/2019/...` 这类长路径把真正的入口压下去。
   * @param a 参与比较的左侧命中
   * @param b 参与比较的右侧命中
   * @param needle 已小写化的查询词（用于判断基名是否命中）
   * @returns 负数表示 a 排前，正数表示 b 排前，0 表示并列（按路径长度定序）
   */
  private rank(a: SearchHit, b: SearchHit, needle: string): number {
    const aName = a.label.toLowerCase().includes(needle) ? 0 : 1;
    const bName = b.label.toLowerCase().includes(needle) ? 0 : 1;
    if (aName !== bName) return aName - bName;
    return a.id.length - b.id.length;
  }
}

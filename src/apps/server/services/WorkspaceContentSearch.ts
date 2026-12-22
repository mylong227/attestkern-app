import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  SEARCH_CONTENT_MAX_FILE_BYTES,
  SEARCH_CONTENT_MAX_HITS,
  SEARCH_CONTENT_MAX_MATCHES_PER_FILE,
} from './AppLimits.ts';
import type { SearchHit } from './WorkspaceSearchService.ts';
import { NativeResearchFs, WorkspaceFileLister } from './NativeResearchFs.ts';

/** 二进制嗅探窗口（前 8 KiB 含 NUL 即判非文本；与内核 grepTool.hasNulByte 同口径）。 */
const BINARY_SNIFF_BYTES = 8192;
/** 单条命中片段的最大字符数。 */
const SNIPPET_MAX_CHARS = 120;

/** 内容搜索依赖。 */
export interface WorkspaceContentSearchDeps {
  /** 当前工作区根（getter 注入，跟随项目切换）。 */
  readonly workspaceRoot: () => string;
  /** 原生调研 fs 客户端（缺省 undefined = 纯 JS 路径）。 */
  readonly native?: NativeResearchFs;
}

/**
 * 工作区内容搜索（R36 文件调研底座）：对工作区文件做有界的全文子串检索，
 * 给 UI「文件和聊天」搜索补上「内容命中」组。
 *
 * 实现纪律（与 WorkspaceSearchService 同风格）：
 *  - **只读**：仅 `readFile`，不建索引、不留缓存文件；
 *  - 有界：命中数 / 单文件命中数 / 单文件字节三重上限，触顶即停并显式回报截断；
 *  - 跳过二进制与超大文件（与内核 grep 同判据），不可读静默跳过，绝不整体抛错；
 *  - 文件清单走原生遍历优先（`fs.walk_files`），回退 {@link WorkspaceFileLister}（语义同源）。
 */
export class WorkspaceContentSearch {
  private readonly workspaceRoot: () => string;
  private readonly native: NativeResearchFs | undefined;

  /**
   * @param deps 工作区根访问器与可选原生客户端
   */
  public constructor(deps: WorkspaceContentSearchDeps) {
    this.workspaceRoot = deps.workspaceRoot;
    this.native = deps.native;
  }

  /**
   * 执行内容搜索。
   * @param query 查询词（空串返回空结果）
   * @param limit 命中上限（缺省 {@link SEARCH_CONTENT_MAX_HITS}）
   * @returns 命中（每文件一条：首处片段 + 总数）与截断标记（文件清单或命中触顶）
   */
  public async search(
    query: string,
    limit: number = SEARCH_CONTENT_MAX_HITS,
  ): Promise<{ readonly hits: readonly SearchHit[]; readonly truncated: boolean }> {
    const needle = query.trim().toLowerCase();
    if (needle === '') {
      return { hits: [], truncated: false };
    }
    // 命中上限必须是有限的整数且不超过配置上界；NaN 回落缺省上限，
    // ±Infinity 分别钳到上/下界，避免比较恒假或 slice(0, NaN) 失控。
    const requested = Number.isNaN(limit) ? SEARCH_CONTENT_MAX_HITS : limit;
    const capped = Math.max(1, Math.min(Math.floor(requested), SEARCH_CONTENT_MAX_HITS));
    const root = this.workspaceRoot();
    const walk = this.native?.walkFiles(root) ?? (await new WorkspaceFileLister(root).list());
    const hits: SearchHit[] = [];
    for (const file of walk.files) {
      if (hits.length >= capped) {
        return { hits, truncated: true };
      }
      const matched = await this.matchFile(root, file, needle);
      if (matched === undefined || matched.length === 0) {
        continue;
      }
      const [firstLine, firstText] = matched[0] as readonly [number, string];
      hits.push({
        kind: 'content',
        id: file,
        label: basename(file),
        hint: `${String(firstLine)}: ${firstText.slice(0, SNIPPET_MAX_CHARS)}`,
        matchCount: matched.length,
      });
      if (hits.length >= capped) {
        return { hits, truncated: true };
      }
    }
    return { hits, truncated: walk.truncated };
  }

  /**
   * 读取并匹配单个文件。
   * @param root 工作区根
   * @param file 相对 POSIX 路径（walker 产出）
   * @param needle 已小写化的查询词
   * @returns 命中 `[行号, 原文行]` 列表（按行序，至多单文件上限）；不可读/二进制/超限返回 undefined
   */
  private async matchFile(
    root: string,
    file: string,
    needle: string,
  ): Promise<readonly (readonly [number, string])[] | undefined> {
    const target = join(root, file);
    let buffer: Buffer;
    try {
      // 先 stat 再读：否则数 GB 的构建产物/日志会先被完整读入内存，再被“2 MiB 上限”拒绝。
      const info = await stat(target);
      if (!info.isFile() || info.size > SEARCH_CONTENT_MAX_FILE_BYTES) {
        return undefined;
      }
      buffer = await readFile(target);
    } catch {
      return undefined;
    }
    if (buffer.length > SEARCH_CONTENT_MAX_FILE_BYTES) {
      return undefined;
    }
    if (buffer.subarray(0, Math.min(buffer.length, BINARY_SNIFF_BYTES)).includes(0)) {
      return undefined;
    }
    const lines = buffer.toString('utf8').split('\n');
    const matched: [number, string][] = [];
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? '';
      if (line.toLowerCase().includes(needle)) {
        matched.push([index + 1, line.trim()]);
        if (matched.length >= SEARCH_CONTENT_MAX_MATCHES_PER_FILE) {
          break;
        }
      }
    }
    return matched;
  }
}

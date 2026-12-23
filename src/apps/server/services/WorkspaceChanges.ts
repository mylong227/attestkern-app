import { RuntimeConfig } from '../../config/RuntimeConfig.ts';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SessionEvent } from '../../../host/kernel/contracts.ts';
import { AsyncChildProcess } from '../../../host/kernel/util.ts';
import { GIT } from './GitCommand.ts';
import { RepoPathGuard } from './RepoPathGuard.ts';
import { RequestContext } from '../runtime/RequestContext.ts';
import { WorkspaceGuard } from '../../../host/kernel/util.ts';

/**
 * 未跟踪文件预览/统计上限（2 MiB）。
 *
 * 2026-10-25：`changes.list` 的未跟踪文件原先**无上限**整读（`readFileSync` + split/map），
 * 一个 100 MB 的构建产物就能让主线程卡住数百毫秒。超过上限时：patch 返回显式占位文本、
 * 行数记 0（列表仍显示文件，只是不预览内容）。
 */
const MAX_UNTRACKED_BYTES = RuntimeConfig.server.untrackedMaxBytes;

/** 单文件变更统计。 */
interface ChangeStat {
  readonly path: string;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
}

/** 工作区变更服务依赖（窄接口注入，便于独立单测）。 */
export interface WorkspaceChangesDeps {
  /** 当前生效工作区根。 */
  readonly workspaceRoot: () => string;
  /** 已知线程 id 集合（非 git 回退时遍历）。 */
  readonly threadIds: () => Iterable<string>;
  /** 回放某线程的全部事件（非 git 回退时读 turn_diff）。 */
  readonly events: (threadId: string) => Promise<readonly SessionEvent[]>;
}

/**
 * 工作区变更清单服务（git 式）：工作区是 git 仓库时用 `git status --porcelain` +
 * `git diff --numstat HEAD` 产出真实变更清单，并支持单文件 patch（`params.path`）；
 * 非 git 工作区回退聚合已知线程 `turn_diff` 事件里的 per 文件增删行数。
 *
 * 三段实现（`list` / `gitChanges` / `sessionChanges`）在本类内闭环，不触达 Agent 状态。
 */
export class WorkspaceChanges {
  /** 当前生效工作区根（git 命令的 cwd）。 */
  private readonly workspaceRoot: () => string;
  /** 已知线程 id 集合（非 git 回退时遍历）。 */
  private readonly threadIds: () => Iterable<string>;
  /** 回放某线程的全部事件（非 git 回退时读 turn_diff）。 */
  private readonly events: (threadId: string) => Promise<readonly SessionEvent[]>;

  /**
   * @param deps 工作区根 + 线程枚举 + 事件回放
   */
  public constructor(deps: WorkspaceChangesDeps) {
    this.workspaceRoot = deps.workspaceRoot;
    this.threadIds = deps.threadIds;
    this.events = deps.events;
  }

  /**
   * 工作区变更记录 RPC：git 仓库优先，否则回退会话 turn_diff 聚合。
   * @param params `{ path?: string }`，传入时返回该文件 patch
   * @returns git 或 session 来源的变更清单 / 单文件 patch
   */
  public async list(params: Record<string, unknown>): Promise<unknown> {
    const ws = this.workspaceRoot();
    const fileParam = typeof params['path'] === 'string' ? params['path'] : undefined;
    const git = await this.gitChanges(ws, fileParam);
    if (git !== null) return git;
    return this.sessionChanges(ws, fileParam);
  }

  /**
   * git 仓库变更：返回 null 表示不是 git 仓库（或 git 不可用）。
   * @param ws 工作区根目录。
   * @param fileParam 单文件路径（传入时返回该文件 patch）。
   * @returns git 来源的变更清单 / 单文件 patch；非 git 工作区返回 null。
   */
  private async gitChanges(ws: string, fileParam: string | undefined): Promise<unknown | null> {
    if (!(await WorkspaceChanges.isGitWorkTree(ws))) return null;
    return fileParam !== undefined ? this.gitFilePatch(ws, fileParam) : this.gitFileList(ws);
  }

  /**
   * 单文件 patch：已跟踪用 `git diff HEAD`；未跟踪（??）直接读文件构造全 + patch。
   * @param ws 工作区根目录。
   * @param fileParam 目标文件相对路径。
   * @returns `{ source:'git', patch }` — patch 文本（空串表示无差异）。
   */
  private async gitFilePatch(ws: string, fileParam: string): Promise<unknown> {
    // 与 DiffReview / DiffCommentStore 复用同一路径守卫：拒绝空串、绝对/盘符路径、
    // `..` 穿越与控制字符。git 自身 pathspec 虽已挡越界，但 fileParam 会拼进下方
    // 补丁头文本（`+++ ${path}`），显式守卫同时挡住换行注入补丁头这一层。
    const guard = new RepoPathGuard(() => ws);
    const boundary = new WorkspaceGuard(ws);
    let path: string;
    try {
      path = guard.resolve(fileParam);
    } catch {
      return { source: 'git', patch: '' };
    }
    const status = await AsyncChildProcess.spawnSyncAsync(
      'git',
      [GIT.status, '--porcelain', '--', path],
      {
        cwd: ws,
        env: RequestContext.inheritedEnv(),
        encoding: 'utf8',
      },
    );
    if (status.stdout.startsWith('??')) {
      const target = resolve(ws, path);
      if (!boundary.isInside(path)) return { source: 'git', patch: '' };
      let size = 0;
      try {
        size = statSync(target).size;
      } catch {
        size = 0;
      }
      if (size > MAX_UNTRACKED_BYTES) {
        return {
          source: 'git',
          patch: `--- /dev/null\n+++ ${path}\n+[文件过大（${String(size)} 字节），已跳过预览]`,
        };
      }
      let content = '';
      try {
        content = readFileSync(target, 'utf8');
      } catch {
        content = '';
      }
      const body = content
        .split('\n')
        .map((l) => '+' + l)
        .join('\n');
      return { source: 'git', patch: `--- /dev/null\n+++ ${path}\n${body}` };
    }
    const diff = await AsyncChildProcess.spawnSyncAsync('git', [GIT.diff, 'HEAD', '--', path], {
      cwd: ws,
      env: RequestContext.inheritedEnv(),
      encoding: 'utf8',
    });
    return { source: 'git', patch: diff.status === 0 ? diff.stdout : '' };
  }

  /**
   * 整仓变更清单：branch + per 文件增删行数。
   * @param ws 工作区根目录。
   * @returns `{ source:'git', branch, files }` — 分支名与变更文件数组。
   */
  private async gitFileList(ws: string): Promise<unknown> {
    const branch = await WorkspaceChanges.gitLine(ws, [GIT.revParse, '--abbrev-ref', 'HEAD']);
    const status = await AsyncChildProcess.spawnSyncAsync(
      'git',
      [GIT.status, '--porcelain', '-z', '-uall'],
      {
        cwd: ws,
        env: RequestContext.inheritedEnv(),
        encoding: 'utf8',
      },
    );
    if (status.status !== 0) return { source: 'git', branch, files: [] };
    const numstat = await AsyncChildProcess.spawnSyncAsync('git', [GIT.diff, '--numstat', '-z', 'HEAD'], {
      cwd: ws,
      env: RequestContext.inheritedEnv(),
      encoding: 'utf8',
    });
    const stats = WorkspaceChanges.parseNumstat(numstat.stdout ?? '');
    const boundary = new WorkspaceGuard(ws);
    const files: ChangeStat[] = WorkspaceChanges.parseStatus(status.stdout)
      .map((entry) => WorkspaceChanges.toChangeStat(entry.status, entry.path, stats, ws, boundary));
    return { source: 'git', branch, files };
  }

  /**
   * 非 git 工作区回退：聚合已知线程 turn_diff 事件，按 unified diff 的 `diff --git`
   * 分段解析出 per 文件增删行数；`fileParam` 传入时返回该文件的原始 patch 拼接。
   * @param ws 工作区根目录（当前未参与计算，保留参数以稳定签名）。
   * @param fileParam 单文件路径（可选）。
   * @returns session 来源的变更清单或单文件 patch。
   */
  private async sessionChanges(ws: string, fileParam: string | undefined): Promise<unknown> {
    void ws;
    const sections = new Map<string, string[]>();
    const stats = new Map<string, { additions: number; deletions: number }>();
    for (const threadId of this.threadIds()) {
      let events: readonly SessionEvent[] = [];
      try {
        events = await this.events(threadId);
      } catch {
        continue;
      }
      for (const ev of events) {
        if (ev.type !== 'turn_diff') continue;
        const diff = (ev.payload as { diff?: unknown } | undefined)?.diff;
        if (typeof diff !== 'string') continue;
        WorkspaceChanges.collectTurnDiff(diff, sections, stats);
      }
    }
    if (fileParam !== undefined) {
      return { source: 'session', patch: (sections.get(fileParam) ?? []).join('\n') };
    }
    return {
      source: 'session',
      files: [...stats.entries()].map(([path, s]) => ({
        path,
        status: 'M',
        additions: s.additions,
        deletions: s.deletions,
      })),
    };
  }

  /**
   * 工作区是否为 git 工作树。
   * @param ws 工作区根目录
   * @returns 是否为 git 工作树
   */
  private static async isGitWorkTree(ws: string): Promise<boolean> {
    const inside = await AsyncChildProcess.spawnSyncAsync(
      'git',
      [GIT.revParse, '--is-inside-work-tree'],
      {
        cwd: ws,
        env: RequestContext.inheritedEnv(),
        encoding: 'utf8',
      },
    );
    return inside.status === 0 && inside.stdout.trim() === 'true';
  }

  /**
   * 运行 git 子命令并返回去除首尾空白的 stdout。
   * @param cwd 命令工作目录
   * @param args git 参数
   * @returns 去除首尾空白的 stdout
   */
  private static async gitLine(cwd: string, args: readonly string[]): Promise<string> {
    const r = await AsyncChildProcess.spawnSyncAsync('git', [...args], {
      cwd,
      env: RequestContext.inheritedEnv(),
      encoding: 'utf8',
    });
    return r.stdout.trim();
  }

  /**
   * 解析 `git diff --numstat -z` 输出为 path → 增删行数。
   * @param out numstat 原始 NUL 分隔输出
   * @returns path → 增删行数 映射
   */
  private static parseNumstat(out: string): Map<string, { additions: number; deletions: number }> {
    const stats = new Map<string, { additions: number; deletions: number }>();
    const fields = out.split('\0');
    for (let index = 0; index < fields.length; ) {
      const record = fields[index++] ?? '';
      if (record === '') continue;
      const [add, del, ...rest] = record.split('\t');
      let path = rest.join('\t');
      if (path === '') {
        index += 1;
        path = fields[index++] ?? '';
      }
      if (path === '' || add === undefined || del === undefined) continue;
      stats.set(path, {
        additions: add === '-' ? 0 : Number(add),
        deletions: del === '-' ? 0 : Number(del),
      });
    }
    return stats;
  }

  /**
   * 解析 `git status --porcelain -z` 输出；重命名/复制记录的目标路径在前，原路径占下一个字段。
   * @param out 原始 NUL 分隔输出
   * @returns 保留状态和目标路径的条目
   */
  private static parseStatus(out: string): readonly { readonly status: string; readonly path: string }[] {
    const entries: { readonly status: string; readonly path: string }[] = [];
    const fields = out.split('\0');
    for (let index = 0; index < fields.length; index += 1) {
      const line = fields[index] ?? '';
      if (line === '') continue;
      const status = line.slice(0, 2).trim() || 'M';
      entries.push({ status, path: line.slice(3) });
      if (line[0] === 'R' || line[0] === 'C' || line[1] === 'R' || line[1] === 'C') index += 1;
    }
    return entries;
  }

  /**
   * 把一条 porcelain 记录转为 ChangeStat（补齐 numstat 缺失的增删行数）。
   * @param status 两位状态的去空白形式
   * @param path 目标文件的原始路径
   * @param stats path → 增删行数 映射
   * @param ws 工作区根（读未跟踪文件行数用）
   * @returns 单文件变更统计
   */
  private static toChangeStat(
    status: string,
    path: string,
    stats: Map<string, { additions: number; deletions: number }>,
    ws: string,
    boundary: WorkspaceGuard,
  ): ChangeStat {
    const known = stats.get(path);
    if (known !== undefined) {
      return { path, status, additions: known.additions, deletions: known.deletions };
    }
    if (status === 'A' || status === '??') {
      // 新增文件：numstat 不含未跟踪，按行数记 +
      return {
        path, status,
        additions: boundary.isInside(path) ? WorkspaceChanges.countLines(ws, path) : 0,
        deletions: 0,
      };
    }
    return { path, status, additions: 0, deletions: 0 };
  }

  /**
   * 读取文件行数（读不到/超过预览上限回退 0）。
   *
   * 大文件不整读：超过 {@link MAX_UNTRACKED_BYTES} 时列表仍显示该文件，但行数记 0
   * （比让主线程为一个构建产物卡住数百毫秒更可接受；UI 只把它当统计参考）。
   * @param ws 工作区根
   * @param path 相对路径
   * @returns 文件行数；读不到/过大回退 0
   */
  private static countLines(ws: string, path: string): number {
    const target = resolve(ws, path);
    try {
      if (statSync(target).size > MAX_UNTRACKED_BYTES) return 0;
      const content = readFileSync(target, 'utf8');
      if (content === '') return 0;
      return content.split('\n').length - (content.endsWith('\n') ? 1 : 0);
    } catch {
      return 0;
    }
  }

  /**
   * 把单段 unified diff 按文件切分累加进 sections / stats。
   * @param diff 单段 unified diff 文本
   * @param sections path → 分段文本列表（原地累加）
   * @param stats path → 增删行数（原地累加）
   * @returns 无返回值（sections / stats 原地累加）
   */
  private static collectTurnDiff(
    diff: string,
    sections: Map<string, string[]>,
    stats: Map<string, { additions: number; deletions: number }>,
  ): void {
    let path = '';
    let oldPath = '';
    let inHunk = false;
    let body: string[] = [];
    let add = 0;
    let del = 0;
    const flush = (): void => {
      if (path === '') return;
      const prev = stats.get(path) ?? { additions: 0, deletions: 0 };
      stats.set(path, { additions: prev.additions + add, deletions: prev.deletions + del });
      const list = sections.get(path) ?? [];
      list.push(body.join('\n'));
      sections.set(path, list);
      path = '';
      body = [];
      add = 0;
      del = 0;
    };
    for (const line of diff.split('\n')) {
      if (line.startsWith('diff --git')) {
        flush();
        oldPath = '';
        inHunk = false;
      } else if (!inHunk && line.startsWith('--- ')) {
        // 下一文件的旧路径头；不能把旧 hunk 里以 "--- " 开头的删除行当头部。
        flush();
        oldPath = WorkspaceChanges.turnDiffHeaderPath(line.slice(4), 'a/');
      } else if (!inHunk && line.startsWith('+++ ')) {
        const nextPath = WorkspaceChanges.turnDiffHeaderPath(line.slice(4), 'b/');
        // 删除文件的 +++ 是 /dev/null，真实路径在对应的 --- 头。
        path = nextPath === '/dev/null' ? (oldPath === '/dev/null' ? '' : oldPath) : nextPath;
        body.push(line);
      } else if (line.startsWith('@@')) {
        inHunk = path !== '';
        if (inHunk) body.push(line);
      } else if (path !== '') {
        body.push(line);
        if (inHunk && line.startsWith('+')) add += 1;
        else if (inHunk && line.startsWith('-')) del += 1;
      }
    }
    flush();
  }

  /**
   * 解析统一 diff 的 `---` / `+++` 路径头，只移除 git 前缀与包围空白。
   * @param raw 去掉 `--- `/`+++ ` 后的原始头
   * @param prefix 旧路径 a/ 或新路径 b/
   * @returns 文件路径；空头为空串
   */
  private static turnDiffHeaderPath(raw: string, prefix: 'a/' | 'b/'): string {
    const value = raw.trim();
    return value.startsWith(prefix) ? value.slice(prefix.length) : value;
  }
}

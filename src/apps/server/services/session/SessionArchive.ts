import {
  appendFileSync,
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SessionSummarySidecar } from '../../../../host/kernel/util.ts';
import type { Metrics } from '../Metrics.ts';
import type { LocalDay } from '../../../../host/kernel/util.ts';
import { SessionSidecars } from './SessionSidecars.ts';
import { SessionRanking } from './SessionRanking.ts';
import { SessionArchiveLayout } from '../../../../host/kernel/util.ts';
import { log } from '../../../../host/kernel/util.ts';
import { SessionFileScanner } from './SessionFileScanner.ts';
import { SessionScanCache } from './SessionScanCache.ts';
import { SessionTokenUsage } from './SessionTokenUsage.ts';
import { WorkspaceIdentity } from '../../../../host/kernel/util.ts';
import { SessionSummaryBuilder, type SessionSummary } from '../../../../host/kernel/util.ts';
import type { SessionEvent } from '../../../../host/kernel/contracts.ts';
import { SESSION_FAILURE } from '@attestkern/app-contracts';

/** 会话存档默认子目录（相对工作区）。 */
const DEFAULT_SESSIONS_DIR = '.attestkern/sessions';

/** 单模型 token 统计。 */
interface ModelStat {
  readonly calls: number;
  readonly prompt: number;
  readonly completion: number;
  readonly total: number;
}

/** 会话列表条目。 */
interface SessionInfo {
  readonly sessionId: string;
  readonly workspace?: string | undefined;
  /** 创建会话时的模型名（老存档没有；有 model 事件时回填）。 */
  readonly model?: string | undefined;
  /** 是否 mock/演示会话（`session_meta.model === 'mock'` 或旧存档启发式）。 */
  readonly mock: boolean;
  /** 有效时长（ms，已剔除用户离开的空闲间隔）。 */
  readonly activeMs: number;
  /** 被剔除的空闲间隔个数。 */
  readonly idleGaps: number;
  readonly label: string;
  readonly turns: number;
  readonly updatedAt: string;
  readonly mtimeMs: number;
  /** 是否已归档（侧车 `sessions.archived.json`；归档会话在 UI 里折叠到「已归档」组）。 */
  readonly archived: boolean;
  /** 是否已置顶（侧车 `sessions.pinned.json`；列表里浮到「置顶」组，跨设备共享）。 */
  readonly pinned: boolean;
}

/** 会话存档读取依赖。 */
export interface SessionArchiveDeps {
  /** 当前生效工作区根（fallback 存储目录的相对基准）。 */
  readonly workspaceRoot: () => string;
  /** StoragePort.location：物理存档目录（sqlite 等非文件后端时为非 jsonl 目录）；切换工作区后实时求值。 */
  readonly storageLocation: () => string | undefined;
  /** 配置文件里的 storageDir 覆盖（usage 的 fallback 用）。 */
  readonly configuredStorageDir: () => string | undefined;
  /** 进程内指标（磁盘无历史时回退）。 */
  readonly metrics?: Metrics | undefined;
  /** 尚未落盘的运行中会话：读取实际持有该会话的 Agent 内存事件。 */
  readonly liveSessions?: () => Promise<ReadonlyMap<string, readonly SessionEvent[]>>;
}

/**
 * 会话存档读取服务：按 `.jsonl` 存档聚合 token 用量（usage.stats）与列出会话（sessions.list）。
 *
 * 只读，不写入任何存档；磁盘无数据时 usage 回退进程内 `Metrics` 快照（诚实标注 source，
 * 不混算，避免重启后双计）。会话列表提取 `session_meta` 工作区标记与首条用户消息作标签，
 * 供 UI 按项目收纳。
 */
export class SessionArchive {
  /** 当前生效工作区根（fallback 存储目录的相对基准）。 */
  private readonly workspaceRoot: () => string;
  /** StoragePort 存档位置（实时求值，切换工作区后跟随）。 */
  private readonly storageLocation: () => string | undefined;
  /** 配置文件里的 storageDir 覆盖（usage 的 fallback 用）。 */
  private readonly configuredStorageDir: () => string | undefined;
  /** 进程内指标（磁盘无历史时回退）。 */
  private readonly metrics: Metrics | undefined;
  private readonly liveSessions: NonNullable<SessionArchiveDeps['liveSessions']>;
  /** 侧车存储（自定义标题 / 归档名单 / 置顶名单 / 用户指定顺序）：细节见 {@link SessionSidecars}。 */
  private readonly sidecars: SessionSidecars;
  /** 本进程是否已做过遗留临时文件清扫（只做一次）。 */
  private sweptTempFiles = false;

  /**
   * @param deps 工作区根、存储位置、storageDir 覆盖与进程内指标
   */
  public constructor(deps: SessionArchiveDeps) {
    this.workspaceRoot = deps.workspaceRoot;
    this.storageLocation = deps.storageLocation;
    this.configuredStorageDir = deps.configuredStorageDir;
    this.metrics = deps.metrics;
    this.liveSessions = deps.liveSessions ?? (() => Promise.resolve(new Map()));
    // 闭包**惰性**取目录：切换工作区后侧车路径自动跟随（与列表 / 用量同一口径）。
    this.sidecars = new SessionSidecars(() => this.storageLocation());
  }

  /** 逐文件解析 + 有界缓存（list 摘要与 usage 统计共用；实现见 {@link SessionScanCache}）。 */
  private readonly scan = new SessionScanCache();

  /**
   * Token 消耗统计 RPC：扫描会话存储目录（每会话一个 .jsonl）聚合 type='model' 事件，
   * 按模型与会话分组返回调用次数 / prompt / completion / total。磁盘无数据时回退
   * 进程内 metrics（诚实标注来源）。
   * @returns `{ source:'disk'|'live'; dir; byModel; total; sessions }`
   */
  public async usage(): Promise<unknown> {
    const dir = this.usageDir();
    const byModel = new Map<string, ModelStat>();
    const sessions: { sessionId: string; calls: number; total: number }[] = [];

    // 目录读取与逐文件解析全部走异步 IO（2026-10-18）：指标面板刷新时不再按住事件循环。
    let names: string[] = [];
    try {
      if ((await stat(dir)).isDirectory()) names = await readdir(dir);
    } catch {
      names = [];
    }
    const scannedAll = await Promise.all(
      names.filter((n) => n.endsWith('.jsonl')).map((name) => this.scan.readUsage(join(dir, name))),
    );
    for (const [i, name] of names.filter((n) => n.endsWith('.jsonl')).entries()) {
      const scanned = scannedAll[i] ?? { calls: 0, total: 0, byModel: new Map() };
      // 逐文件结果并入总表：缓存命中时这里只做 Map 合并，不再碰磁盘。
      for (const [model, stat] of scanned.byModel) {
        const prev = byModel.get(model);
        const prior = SessionTokenUsage.fromParts(prev?.prompt ?? 0, prev?.completion ?? 0) ?? SessionTokenUsage.ZERO;
        const incoming = SessionTokenUsage.fromParts(stat.prompt, stat.completion);
        // Reject a contribution that would overflow its model; its calls still count, its tokens do not.
        const nextModel = incoming === undefined ? undefined : prior.plus(incoming);
        const calls = (prev?.calls ?? 0) + stat.calls;
        if (incoming !== undefined && nextModel !== undefined) {
          byModel.set(model, { calls, prompt: nextModel.prompt, completion: nextModel.completion, total: nextModel.total });
        } else {
          byModel.set(model, { calls, prompt: prior.prompt, completion: prior.completion, total: prior.total });
        }
      }
      if (scanned.calls > 0) {
        sessions.push({
          sessionId: name.replace(/\.jsonl$/, ''),
          calls: scanned.calls,
          total: scanned.total,
        });
      }
    }

    if (sessions.length > 0) {
      sessions.sort((a, b) => b.total - a.total);
      return {
        source: 'disk',
        dir,
        byModel: Object.fromEntries(byModel),
        total: SessionArchive.sumStats(byModel.values()),
        sessions,
      };
    }

    // 回退：磁盘无历史（新装/存储为 memory），用进程内累计（重启清零）。
    const live = this.metrics?.snapshot().tokens ?? {};
    return {
      source: 'live',
      dir,
      byModel: live,
      total: SessionArchive.sumStats(Object.values(live)),
      sessions: [],
    };
  }

  /**
   * 会话列表 RPC：扫描 StoragePort 实际位置下全部会话存档，提取工作区标记
   * （session_meta 事件）与首条用户消息（作标签），供 UI 按项目收纳、切换项目查看对应会话。
   * 无标记的历史会话 workspace 为 undefined，UI 归入「更早会话」组。
   *
   * **排序（v2，跨客户端成立）**：见 {@link SessionRanking} —— 新会话（上次排序之后出现的）置顶、
   * 用户显式排过的按名次、升级前的历史会话垫后；另一个客户端新建的会话因此不会被丢到列表底部。
   * @param includeArchived 是否连归档会话一起读（缺省 true，保持既有调用方行为；UI 的「已归档」组
   *   按需请求，日常列表可传 false 从而**跳过归档文件的逐个扫描**）
   * @param workspace 工作区作用域（**宽松入参**：RPC 参数是 `unknown`，此处自行窄化）：
   *   **缺省 / 空串 = 当前工作区**（`deps.workspaceRoot()`）；传 `'*'` 表示不过滤
   *   （跨项目视图 / `sessionExists` / `search.all` 等要看全量的调用方）。
   *
   *   **为什么需要它**（2026-10-06 第六十二轮真机 UI 跑测实测）：存储目录是**全局**的
   *   （`~/.attestkern/sessions`），于是新建一个工作区打开 Web UI，侧栏会把**其它项目**的上千条
   *   会话全列在当前项目节点下（实测：全新工作区里显示 1181 条，含其它项目的真实对话标题）——
   *   既有误导性（看起来像本项目的历史），也让每次刷新白搬上千行。
   *   归属标记取自 `session_meta.payload.workspace`；**无标记的历史会话（undefined）一律保留**：
   *   它们无法归因，隐藏等于让用户永远够不到自己的旧数据。
   * @param includeMock 是否列出 mock/演示会话（缺省 **false**：本机 152 个会话里 144 个是 mock，
   *   默认列出会让真实会话被淹没；调试/回放时显式传 true）。
   * @returns `{ dir: string|undefined; sessions: SessionInfo[] }`
   */
  public async list(
    includeArchived = true,
    workspace?: unknown,
    includeMock = false,
  ): Promise<unknown> {
    const requested = typeof workspace === 'string' ? workspace : undefined;
    const scope = requested === '*' ? undefined : (requested ?? '') || this.workspaceRoot();
    const dir = this.storageLocation();
    // 每次进程生命周期内做一次**遗留临时文件清扫**（跨分区复制被打断留下的 `<dest>.<pid>.tmp`；
    // 按文件年龄判定，正在搬运的刚创建、不会被误删）。放在这里是因为它扫的就是本目录，
    // 且低频：一次 readdir + 最多几次 stat。见 {@link SessionArchiveLayout.sweepTempFiles}。
    if (dir !== undefined && !this.sweptTempFiles) {
      this.sweptTempFiles = true;
      const removed = SessionArchiveLayout.sweepTempFiles(dir);
      if (removed > 0) log.warn('session.temp_files.swept', { dir, removed });
    }
    const sessions: SessionInfo[] = [];
    const titles = this.sidecars.readTitles();
    const archivedSet = new Set(this.sidecars.readArchived());
    const pinnedSet = new Set(this.sidecars.readPinned());
    // 工作区过滤：有明确归属且**不指向同一个项目** ⇒ 该会话属于别的项目，不进本项目的列表。
    // 比较走 `WorkspaceIdentity`（归一拼写）：本机实测同一项目曾以 `D:\x` / `D:/x` / 跑测子目录
    // 三种拼写存在，字面量相等会把它们判成不同项目（用户报「没有按所属项目归类」）。
    // 无归属标记（undefined）的历史会话一律保留（见 list 的 JSDoc）。

    // 并发解析（异步 IO 并行），结果按原目录序落表（Promise.all 保序）。
    // 目录可能在 stat 与 readdir 之间被删（测试/外部清理）：投成空列表，不抛未处理拒绝。
    const mainNames: string[] = dir === undefined ? [] : await SessionArchive.sessionFileNames(dir);
    const mainRows = await Promise.all(
      mainNames.map((name) => {
        const id = name.replace(/\.jsonl$/, '');
        return this.buildSession(join(dir!, name), id, archivedSet.has(id), scope, titles, pinnedSet);
      }),
    );
    for (const row of mainRows) {
      if (row !== undefined && (includeMock || !row.mock)) sessions.push(row);
    }
    // 首次模型调用结束前，存储可能只有锁文件；不能让已在运行的新任务从侧栏消失。
    const storedIds = new Set(mainNames.map((name) => name.replace(/\.jsonl$/, '')));
    for (const [id, events] of await this.liveSessions()) {
      if (storedIds.has(id) || events.length === 0) continue;
      // 已在归档目录的会话仍由下方归档扫描负责，不能补成第二条未归档记录。
      if (dir !== undefined && existsSync(SessionArchiveLayout.archivedFileOf(dir, id))) continue;
      const parsed = SessionSummaryBuilder.fromEvents(events);
      const row = this.sessionInfo(id, parsed, Date.parse(parsed.updatedAt) || 0, false, scope, titles, pinnedSet);
      if (row !== undefined && (includeMock || !row.mock)) sessions.push(row);
    }
    // 归档会话现在住在 `archive/` 子目录里：日常列表（includeArchived=false）**整个目录都不扫**，
    // 连事件流都不解析；「已归档」组按需请求时才读。
    if (includeArchived && dir !== undefined) {
      const archDir = SessionArchiveLayout.archiveDirOf(dir);
      const archNames: string[] = await SessionArchive.sessionFileNames(archDir);
      const archRows = await Promise.all(
        archNames.map((name) => {
          const id = name.replace(/\.jsonl$/, '');
          return this.buildSession(join(archDir, name), id, true, scope, titles, pinnedSet);
        }),
      );
      for (const row of archRows) {
        if (row !== undefined && (includeMock || !row.mock)) sessions.push(row);
      }
    }
    const doc = this.sidecars.readOrderDoc();
    const keyed = sessions.map((s) => ({
      s,
      key: SessionRanking.sortKey(
        Object.prototype.hasOwnProperty.call(doc.rank, s.sessionId) ? doc.rank[s.sessionId] : undefined,
        s.mtimeMs,
        doc.at,
      ),
    }));
    keyed.sort((a, b) => SessionRanking.compare(a.key, b.key));
    return { dir, sessions: keyed.map((k) => k.s) };
  }

  /**
   * 解析单个会话文件并按工作区作用域过滤（`list` 的内层步骤，异步）。
   * @param file 会话存档绝对路径
   * @param id 会话 id
   * @param archived 是否位于归档目录
   * @param scope 工作区作用域；undefined 表示不过滤
   * @param titles 自定义标题表（侧车）
   * @returns 列表条目；文件不可读或不属于该作用域时为 undefined
   */
  private async buildSession(
    file: string,
    id: string,
    archived: boolean,
    scope: string | undefined,
    titles: Readonly<Record<string, string>>,
    pinned: ReadonlySet<string>,
  ): Promise<SessionInfo | undefined> {
    const scanned = await this.scanSessionFile(file);
    if (scanned === undefined) return undefined;
    return this.sessionInfo(id, scanned.parsed, scanned.mtimeMs, archived, scope, titles, pinned);
  }

  /** 磁盘与运行中历史复用同一套作用域、标题和置顶规则。 */
  private sessionInfo(
    id: string,
    parsed: SessionSummary,
    mtimeMs: number,
    archived: boolean,
    scope: string | undefined,
    titles: Readonly<Record<string, string>>,
    pinned: ReadonlySet<string>,
  ): SessionInfo | undefined {
    // 工作区过滤：有明确归属且**不指向同一个项目** ⇒ 该会话属于别的项目，不进本项目的列表。
    // 比较走 `WorkspaceIdentity`（归一拼写）：本机实测同一项目曾以 `D:\x` / `D:/x` / 跑测子目录
    // 三种拼写存在，字面量相等会把它们判成不同项目（用户报「没有按所属项目归类」）。
    // 无归属标记（undefined）的历史会话一律保留（见 list 的 JSDoc）。
    if (
      scope !== undefined &&
      parsed.workspace !== undefined &&
      !WorkspaceIdentity.same(parsed.workspace, scope)
    ) {
      return undefined;
    }
    const t = Object.prototype.hasOwnProperty.call(titles, id) ? titles[id] : undefined;
    return {
      sessionId: id,
      ...parsed,
      label: t !== undefined && t !== '' ? t : parsed.label,
      // mtime 由缓存命中/解析时顺带返回：不再第二次 stat。
      mtimeMs,
      archived,
      pinned: pinned.has(id),
    };
  }

  /**
   * 归档 / 取消归档会话：**挪动文件**（主目录 ⇄ `archive/`，见 {@link SessionArchiveLayout}）并同步侧车
   * 名单。挪动用 `rename`，同分区原子 —— 任何时刻文件要么在主目录要么在归档目录，不存在中间态。
   * @param sessionId 会话 id
   * @param archived true 归档、false 恢复
   * @returns `{ ok }`；id 非法或存档不存在时 `{ ok:false, error }`
   */
  public setArchived(sessionId: string, archived: boolean): { ok: boolean; error?: string } {
    const dir = this.storageLocation();
    if (dir === undefined || this.resolveSessionFile(sessionId) === undefined) {
      return { ok: false, error: SESSION_FAILURE.notFound };
    }
    const move = archived
      ? SessionArchiveLayout.archive(dir, sessionId)
      : SessionArchiveLayout.restore(dir, sessionId);
    if (move === 'missing') return { ok: false, error: SESSION_FAILURE.notFound };
    // 旁路摘要跟着存档一起挪：否则归档会话在主目录留一份孤儿、归档目录又要重新解析。
    const sideBefore = SessionSummarySidecar.sessionSummaryPath(
      archived
        ? SessionArchiveLayout.mainFileOf(dir, sessionId)
        : SessionArchiveLayout.archivedFileOf(dir, sessionId),
    );
    const sideAfter = SessionSummarySidecar.sessionSummaryPath(
      archived
        ? SessionArchiveLayout.archivedFileOf(dir, sessionId)
        : SessionArchiveLayout.mainFileOf(dir, sessionId),
    );
    if (existsSync(sideBefore)) {
      try {
        renameSync(sideBefore, sideAfter);
      } catch {
        // 旁路是优化：挪不动就留给下一次解析重建，不影响归档语义。
      }
    }
    const list = this.sidecars.readArchived();
    const next = archived
      ? [...new Set([...list, sessionId])]
      : list.filter((id) => id !== sessionId);
    this.sidecars.writeArchived(next);
    return { ok: true };
  }

  /**
   * 置顶 / 取消置顶（2026-11-06 实用性打磨）：登记进置顶侧车（`sessions.pinned.json`）。
   *
   * 为什么置顶值得进侧车而不留在浏览器 localStorage：置顶的语义是「跟会话走」——
   * 存档目录随工作区/同步盘共享时，换设备打开同一项目应看到同一批置顶。与归档同
   * fail-open 口径：侧车损坏最坏后果是置顶回到零，会话本体不受影响。
   * @param sessionId 会话 id
   * @param pinned true 置顶、false 取消
   * @returns `{ ok }`；id 形态非法时 `{ ok:false, error }`（与 reorder 同一校验口径）
   */
  public setPinned(sessionId: string, pinned: boolean): { ok: boolean; error?: string } {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return { ok: false, error: 'bad_session_id' };
    const list = this.sidecars.readPinned();
    const next = pinned
      ? [...new Set([...list, sessionId])]
      : list.filter((id) => id !== sessionId);
    this.sidecars.writePinned(next);
    return { ok: true };
  }

  /**
   * 保存**用户指定顺序**（左栏拖拽排序的结果）：只登记传入的 id，其余会话仍按 mtime 倒序。
   * @param ids 有序会话 id 列表（未登记的会话排在其后）
   * @returns `{ ok }`；id 形态非法时 `{ ok:false, error }`
   */
  public reorder(ids: readonly string[]): { ok: boolean; error?: string } {
    const clean = ids.filter((id) => /^[A-Za-z0-9_-]{1,128}$/.test(id));
    if (clean.length !== ids.length) return { ok: false, error: 'bad_session_id' };
    const prev = this.sidecars.readOrderDoc();
    // 稠密名次 + 推进 `at`：此后新出现的会话会被判为「新会话」而置顶（跨客户端也成立）。
    this.sidecars.writeOrderDoc(SessionRanking.densify(clean, prev, Date.now()));
    return { ok: true };
  }

  /**
   * 校验会话 id 形态（仅字母数字下划线连字符，防路径穿越），并确保对应存档文件存在。
   * @param sessionId 待校验的会话 id
   * @returns 合法且存在时返回存档绝对路径，否则 undefined。
   */
  private resolveSessionFile(sessionId: string): string | undefined {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return undefined;
    const dir = this.storageLocation();
    if (dir === undefined) return undefined;
    // 主目录优先，其次归档目录（归档会话仍可改名 / 删除 / 分叉 / 恢复）。
    return SessionArchiveLayout.find(dir, sessionId);
  }

  /**
   * 重命名会话：把自定义标题写入侧车 `sessions.meta.json`（空标题等价清除）。
   * 不改写事件流，列表读取时优先于首条用户消息作标签。
   * @param sessionId 会话 id
   * @param title 新标题（trim 后；空串清除自定义标题）
   * @returns `{ ok }`；id 非法或存档不存在时 `{ ok:false, error }`
   */
  public rename(sessionId: string, title: string): { ok: boolean; error?: string } {
    if (this.resolveSessionFile(sessionId) === undefined) {
      return { ok: false, error: SESSION_FAILURE.notFound };
    }
    const map = this.sidecars.readTitles();
    const t = title.trim();
    if (t === '') delete map[sessionId];
    else
      Object.defineProperty(map, sessionId, {
        value: t.slice(0, 200),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    this.sidecars.writeTitles(map);
    return { ok: true };
  }

  /**
   * 删除会话：移除存档 .jsonl 与侧车标题条目；运行中的会话拒绝删除（防竞态截断活动流）。
   * @param sessionId 会话 id
   * @returns `{ ok }`；id 非法、存档缺失或会话运行中时 `{ ok:false, error }`
   */
  public delete(sessionId: string): { ok: boolean; error?: string } {
    const file = this.resolveSessionFile(sessionId);
    if (file === undefined) return { ok: false, error: SESSION_FAILURE.notFound };
    if (this.isRunning(sessionId)) return { ok: false, error: SESSION_FAILURE.running };
    rmSync(file, { force: true });
    // 删除旁路摘要：它只是缓存，但留着会变成孤儿文件（小，但会随删除累积）。
    rmSync(SessionSummarySidecar.sessionSummaryPath(file), { force: true });
    const map = this.sidecars.readTitles();
    if (map[sessionId] !== undefined) {
      delete map[sessionId];
      this.sidecars.writeTitles(map);
    }
    return { ok: true };
  }

  /**
   * 分叉会话：复制存档 .jsonl 为新 id，并追加 `session_meta.forkedFrom` 事件，
   * 使新会话在列表中继承原内容（标签仍取首条用户消息）。
   * @param sessionId 源会话 id
   * @returns `{ ok, newSessionId }`；失败时 `{ ok:false, error }`
   */
  public fork(sessionId: string): { ok: boolean; newSessionId?: string; error?: string } {
    const file = this.resolveSessionFile(sessionId);
    if (file === undefined) return { ok: false, error: SESSION_FAILURE.notFound };
    const newId = randomUUID().replace(/-/g, '');
    const dest = join(this.storageLocation() as string, `${newId}.jsonl`);
    copyFileSync(file, dest);
    const meta = JSON.stringify({
      type: 'session_meta',
      timestamp: new Date().toISOString(),
      payload: { forkedFrom: sessionId },
    });
    appendFileSync(dest, '\n' + meta, 'utf8');
    return { ok: true, newSessionId: newId };
  }

  /**
   * 判断某会话是否正在运行（由外部运行态派生；默认 false，子类/宿主可覆盖）。
   * 基类无运行态感知，由 `AppServer` 通过 {@link setRunningChecker} 注入真实判定。
   * @param _sessionId 会话 id（基类忽略）
   * @returns 是否运行中。
   */
  private runningChecker: (sessionId: string) => boolean = () => false;

  /**
   * 注入运行态判定（宿主在构造后调用，避免循环依赖）。
   * @param checker `(sessionId) => boolean` 真实运行态判定
   * @returns 无返回值。
   */
  public setRunningChecker(checker: (sessionId: string) => boolean): void {
    this.runningChecker = checker;
  }

  /**
   * 委托运行态判定。
   * @param sessionId 会话 id
   * @returns 是否运行中。
   */
  private isRunning(sessionId: string): boolean {
    return this.runningChecker(sessionId);
  }

  /**
   * 按「本地自然日」聚合 token 用量（配额面板用）。
   *
   * 与 {@link SessionArchive.usage} 的差别：usage 聚合全量历史并按模型分组，
   * 本方法只看**某一天**，因为「今日余额」的语义边界是本地日历日（重置点 23:59），
   * 不是滚动 24 小时——用滚动窗口会让余额在深夜悄悄回升，用户无法预期。
   *
   * 时间戳按事件自带的 ISO 串解析后转本地时区取日期：直接截字符串前 10 位会按 UTC 归日，
   * 东八区用户在 08:00 前的用量会被记到前一天。归属判定统一走 {@link LocalDay}。
   *
   * @param day 目标本地自然日（由调用方按同一时区构造）
   * @returns `{ byModel, total }`：各模型当日 token 数（prompt + completion）与总和
   */
  public dailyUsage(day: LocalDay): { byModel: Record<string, number>; total: number } {
    const dir = this.usageDir();
    const byModel = new Map<string, number>();
    let total = 0;
    if (existsSync(dir)) {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith('.jsonl')) continue;
        const perFile = this.dailyForFile(join(dir, name), day);
        for (const [model, tokens] of Object.entries(perFile)) {
          const nextModel = SessionTokenUsage.add(byModel.get(model) ?? 0, tokens);
          const nextTotal = SessionTokenUsage.add(total, tokens);
          if (nextModel === undefined || nextTotal === undefined) continue;
          byModel.set(model, nextModel);
          total = nextTotal;
        }
      }
    }
    return { byModel: Object.fromEntries(byModel), total };
  }

  /**
   * 单文件当日用量（带 `(mtime,size,dayKey)` 缓存）。
   *
   * 为什么需要：`dailyUsage` 原先每次调用都 `readFileSync` 全部会话——一个 6 MB 的截图会话
   * 会被反复整读。按文件戳缓存后，稳态只剩一次 `statSync`；追加事件/跨日会自动失效。
   *
   * @param file 存档文件路径。
   * @param day 目标本地自然日。
   * @returns 模型 → 当日 token 数。
   */
  private dailyForFile(file: string, day: LocalDay): Readonly<Record<string, number>> {
    let stamp;
    try {
      stamp = statSync(file);
    } catch {
      return {};
    }
    const hit = this.dailyCache.get(file);
    if (
      hit !== undefined &&
      hit.mtimeMs === stamp.mtimeMs &&
      hit.size === stamp.size &&
      hit.dayKey === day.key
    ) {
      return hit.byModel;
    }
    const scanned = new Map<string, number>();
    this.scanDayFile(file, day, scanned);
    const byModel = Object.fromEntries(scanned);
    if (this.dailyCache.size >= 4096) this.dailyCache.clear();
    this.dailyCache.set(file, {
      mtimeMs: stamp.mtimeMs,
      size: stamp.size,
      dayKey: day.key,
      byModel,
    });
    return byModel;
  }

  /** 按日用量缓存：文件 → 文件戳 + 日期键 → 当日 byModel（有界）。 */
  private readonly dailyCache = new Map<
    string,
    { mtimeMs: number; size: number; dayKey: string; byModel: Readonly<Record<string, number>> }
  >();

  /**
   * 扫描单个存档中属于该自然日的 model 事件，累加 token 到 byModel。
   * @param file 存档文件路径。
   * @param day 目标本地自然日。
   * @param byModel 模型 → token 累计表（原地累加）。
   * @returns 无返回值（文件不可读静默跳过）。
   */
  private scanDayFile(file: string, day: LocalDay, byModel: Map<string, number>): void {
    let lines: string[] = [];
    try {
      lines = readFileSync(file, 'utf8').split('\n');
    } catch {
      return;
    }
    let dayTotal = 0;
    for (const line of lines) {
      const ev = SessionFileScanner.parseLine(line);
      if (ev?.type !== 'model') continue;
      if (!day.contains(ev.timestamp)) continue;
      const measured = SessionTokenUsage.fromUsage(ev.payload?.['usage']);
      if (measured === undefined || measured.total === 0) continue;
      const model = ev.payload?.['model'];
      const key = typeof model === 'string' && model !== '' ? model : 'unknown';
      const nextModel = SessionTokenUsage.add(byModel.get(key) ?? 0, measured.total);
      const nextDay = SessionTokenUsage.add(dayTotal, measured.total);
      if (nextModel === undefined || nextDay === undefined) continue;
      byModel.set(key, nextModel);
      dayTotal = nextDay;
    }
  }

  /**
   * usage 的扫描目录：StoragePort.location 优先，否则按工作区 + storageDir 推断。
   * @returns 存档目录路径。
   */
  private usageDir(): string {
    return (
      this.storageLocation() ??
      resolve(this.workspaceRoot(), this.configuredStorageDir() ?? DEFAULT_SESSIONS_DIR)
    );
  }

  /**
   * 解析单个会话存档的摘要（工作区 / 标题 / 轮数 / 更新时间）。
   *
   * 解析与 `(mtimeMs,size)` 缓存都在 {@link SessionScanCache} 里：`list()` 每次刷新都要扫全部
   * 会话文件，本机 134 个会话实测 47.5 ms / 次；命中缓存后只剩 stat（约 5 ms）。
   * @param file 会话存档绝对路径
   * @returns 摘要 + 文件 mtime；文件不可读时 undefined
   */
  private async scanSessionFile(file: string): Promise<
    | {
        parsed: Omit<SessionInfo, 'sessionId' | 'mtimeMs' | 'archived' | 'pinned'>;
        mtimeMs: number;
      }
    | undefined
  > {
    const hit = await this.scan.readSummary(file);
    if (hit === undefined) return undefined;
    return { parsed: hit.value, mtimeMs: hit.mtimeMs };
  }

  /**
   * 枚举目录下的**真实会话**文件（排除检查点快照等合成 id）。
   *
   * 检查点快照（合成 id `checkpoint:<sid>:<label>` / 索引 `checkpoint_index:<sid>`）**不是会话**：
   * 它们的事件拷贝自源会话（含同一份 session_meta），会通过工作区过滤混进列表——
   * 2026-10-31 实测本机 519 个 .jsonl 里 31 个是 checkpoint。检查点有自己的
   * `checkpoint.list` RPC 读索引侧车，不经会话列表。
   * @param directory 存档目录（主目录或 archive/ 子目录）。
   * @returns `.jsonl` 文件名（目录不可读/被删时回空——list 的既有口径）。
   */
  private static async sessionFileNames(directory: string): Promise<string[]> {
    try {
      const names = await readdir(directory);
      return names.filter(
        (name) =>
          name.endsWith('.jsonl') && !SessionArchive.isSyntheticId(name.replace(/\.jsonl$/, '')),
      );
    } catch {
      return [];
    }
  }

  /**
   * 该 id 是否为**合成 id**（检查点快照 / 检查点索引，非真实会话）。
   *
   * 文件名侧的合成 id 已被 `SessionFileCodec` 做 `encodeURIComponent` 转义
   * （Windows 不允许 `:`）⇒ 判定前先解码：POSIX 上是字面 `checkpoint:`，Windows 上是
   * `checkpoint%3A`。本方法同时供 CLI `session list` / 导出使用（同一份判定，防漂移）。
   * @param fileBase 文件基名（不含 `.jsonl`，可能是编码后的形态）。
   * @returns 合成 id 为 true。
   */
  public static isSyntheticId(fileBase: string): boolean {
    let decoded = fileBase;
    if (fileBase.includes('%')) {
      try {
        decoded = decodeURIComponent(fileBase);
      } catch {
        return false;
      }
    }
    return decoded.startsWith('checkpoint:') || decoded.startsWith('checkpoint_index:');
  }

  /**
   * 汇总一组模型统计。
   * @param values 模型统计迭代
   * @returns 汇总后的总统计（calls/prompt/completion/total）
   */
  private static sumStats(values: Iterable<ModelStat>): ModelStat {
    const total: { calls: number; prompt: number; completion: number; total: number } = {
      calls: 0,
      prompt: 0,
      completion: 0,
      total: 0,
    };
    for (const m of values) {
      total.calls += m.calls;
      const current = SessionTokenUsage.fromParts(total.prompt, total.completion) ?? SessionTokenUsage.ZERO;
      const incoming = SessionTokenUsage.fromParts(m.prompt, m.completion);
      const next = incoming === undefined ? undefined : current.plus(incoming);
      if (next === undefined) continue;
      total.prompt = next.prompt;
      total.completion = next.completion;
      total.total = next.total;
    }
    return total;
  }
}

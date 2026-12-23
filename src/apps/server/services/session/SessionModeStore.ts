import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { JsonObjectFile } from '../../../../host/kernel/util.ts';
import { AppError } from '../../runtime/AppError.ts';
import type { WorkspaceMetadataStore } from '../../storage/WorkspaceMetadataStore.ts';
import { AtomicJsonFile } from '../../storage/AtomicJsonFile.ts';

/**
 * 会话级模式（UI「+」菜单里的三个开关）。
 *
 * - `goal`：持续追求的目标文本（每个回合都作为前置指令复述，直到清空）；
 * - `planMode`：计划模式（先出方案、只读工具放行，写类工具被审批层拒绝）；
 * - `sketchMode`：绘图模式（先画草图再动手，产物经 `sketch_write` 落文件）。
 */
export interface SessionModes {
  /** 目标（空串 = 未设置）。 */
  readonly goal: string;
  /** 是否处于计划模式。 */
  readonly planMode: boolean;
  /** 是否处于绘图模式。 */
  readonly sketchMode: boolean;
}

/** 未设置任何模式的初始态。 */
const EMPTY_SESSION_MODES: SessionModes = { goal: '', planMode: false, sketchMode: false };

/** 落盘目录（相对工作区，与 `.attestkern/sessions` 同约定）。 */
const MODE_DIR = '.attestkern';

/** 落盘文件名。 */
const MODE_FILE = 'session-modes.json';

/**
 * 会话模式存储：按会话 id 持久化 `{ goal, planMode, sketchMode }`。
 *
 * 为什么按会话而不是全局：模式是**任务级**意图。把「这张图先画个草图」设成全局开关，
 * 下一个任务（改 bug）会莫名其妙地被迫先画图；反之把「目标」设成全局，切换项目后
 * 旧目标会继续背在身上。故一律以会话为界，且落盘（关页面/重启服务后仍在）。
 *
 * 容错：文件缺失/损坏 → 视为无模式；写入失败 → 抛错上抛（用户明确点了开关必须可见）。
 * 清理：会话被删除时对应条目不会自动消失，但单条 < 200 字节且键为会话 id，
 * 量级可忽略；`clear()` 提供显式清理入口。
 */
export class SessionModeStore {
  /**
   * @param workspaceRoot 当前生效工作区根（getter 注入，切换项目后自动指向新工作区）
   */
  public constructor(
    private readonly workspaceRoot: () => string,
    private readonly metadata?: WorkspaceMetadataStore,
  ) {}

  /**
   * 读某会话的模式。
   * @param sessionId 会话 id（空串返回空模式：无会话即无模式）
   * @returns 会话模式（字段必定有值）
   */
  public get(sessionId: string): SessionModes {
    if (sessionId === '') return EMPTY_SESSION_MODES;
    const entry = this.readSessionEntry(sessionId);
    if (entry === null || typeof entry !== 'object') return EMPTY_SESSION_MODES;
    const raw = entry as Record<string, unknown>;
    return {
      goal: typeof raw['goal'] === 'string' ? raw['goal'] : '',
      planMode: raw['planMode'] === true,
      sketchMode: raw['sketchMode'] === true,
    };
  }

  /**
   * 局部更新某会话的模式。
   *
   * 传空串 / false 即为「清除该项」，不需要单独的 delete 语义——UI 上的开关本来就是
   * 三态（未设 / 开 / 关），用一次写入表达最直接。
   *
   * @param sessionId 会话 id（空串直接返回空模式，不落盘）
   * @param patch 待更新字段（未提供的字段保持原值）
   * @returns 更新后的会话模式
   */
  public set(sessionId: string, patch: Partial<SessionModes>): SessionModes {
    if (sessionId === '') return EMPTY_SESSION_MODES;
    const current = this.get(sessionId);
    const next: SessionModes = {
      goal: patch.goal !== undefined ? patch.goal.trim() : current.goal,
      planMode: patch.planMode !== undefined ? patch.planMode : current.planMode,
      sketchMode: patch.sketchMode !== undefined ? patch.sketchMode : current.sketchMode,
    };
    // 全空即删除条目：不给空壳条目留下无限增长的机会。
    this.writeSession(sessionId, next.goal === '' && !next.planMode && !next.sketchMode ? undefined : next);
    return next;
  }

  /**
   * 清除某会话的全部模式。
   * @param sessionId 会话 id
   * @returns 固定为 `EMPTY_SESSION_MODES`
   */
  public clear(sessionId: string): SessionModes {
    if (sessionId === '') return EMPTY_SESSION_MODES;
    if (this.readSessionEntry(sessionId) !== undefined) this.writeSession(sessionId, undefined);
    return EMPTY_SESSION_MODES;
  }

  /**
   * 设置文件绝对路径。
   * @returns `<workspaceRoot>/.attestkern/session-modes.json`
   */
  public filePath(): string {
    return join(this.workspaceRoot(), MODE_DIR, MODE_FILE);
  }

  /**
   * 读全量映射；文件缺失/损坏返回空对象。
   * @returns 会话 id → 模式对象的映射（形状非法或解析失败时为空对象，视为无模式）
   */
  private readAll(): Record<string, unknown> {
    return JsonObjectFile.readRecord(this.filePath());
  }

  /** 每次只读写一个会话条目，避免大工作区下模式写入随会话总数放大为整文件重写。 */
  private readSessionEntry(sessionId: string): unknown {
    if (this.metadata !== undefined) {
      this.importLegacy(this.metadata);
      try {
        // undefined 表示“键已删除/不存在”；保留 null 作为合法旧 JSON 值。
        return this.metadata.read<unknown>(this.workspaceRoot(), 'session-mode', sessionId);
      } catch (error) {
        if (!this.metadata.isReadOnly) throw error;
      }
    }
    // 键来自请求（会话/线程 ID）；只读自有数据，不能把 Object.prototype 成员当作已存模式。
    const all = this.readAll();
    return Object.prototype.hasOwnProperty.call(all, sessionId) ? all[sessionId] : undefined;
  }

  /** 旧 session-modes.json 首次按工作区导入；旧文件只读，SQLite 是之后的唯一写入方。 */
  private importLegacy(metadata: WorkspaceMetadataStore): void {
    if (metadata.isReadOnly) return;
    const root = this.workspaceRoot();
    const source = '.attestkern/session-modes.json';
    if (metadata.legacyImportDigest(root, source) !== undefined) return;
    let bytes: Buffer;
    try {
      bytes = readFileSync(this.filePath());
    } catch {
      return;
    }
    const all = JsonObjectFile.readRecord(this.filePath());
    metadata.importLegacyValues(
      root,
      source,
      createHash('sha256').update(bytes).digest('hex'),
      'session-mode',
      Object.entries(all),
    );
  }

  private writeSession(sessionId: string, value: SessionModes | undefined): void {
    if (this.metadata !== undefined) {
      if (this.metadata.isReadOnly) throw AppError.unavailable('存储为只读模式，不能修改会话模式');
      this.importLegacy(this.metadata);
      if (value === undefined) this.metadata.remove(this.workspaceRoot(), 'session-mode', sessionId);
      else this.metadata.write(this.workspaceRoot(), 'session-mode', sessionId, value);
      return;
    }
    const all = this.readAll();
    if (value === undefined) delete all[sessionId];
    else
      Object.defineProperty(all, sessionId, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    this.writeLegacyProjection(all);
  }

  /** 无 StorageKit 的独立使用（CLI/单测）仍写原 JSON：临时文件+fsync+原子替换。 */
  private writeLegacyProjection(all: Record<string, unknown>): void {
    AtomicJsonFile.write(this.filePath(), all);
  }
}

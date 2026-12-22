import { AppText } from '../../i18n/AppText.ts';
import { AppError } from '../runtime/AppError.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Id } from '../../../host/kernel/util.ts';
import type { RepoPathGuard } from './RepoPathGuard.ts';
import { DIFF_SIDE } from '@attestkern/app-contracts';
import { createHash } from 'node:crypto';
import type { DiffSide } from '@attestkern/app-contracts';
import type { WorkspaceMetadataStore } from '../storage/WorkspaceMetadataStore.ts';
import { AtomicJsonFile } from '../storage/AtomicJsonFile.ts';

/** diff 行内评论记录（锚定 文件 + 行号 + 侧别），持久化在工作区 .attestkern/diff-comments.json。 */
export interface DiffCommentRecord {
  id: string;
  path: string;
  side: DiffSide;
  line: number;
  text: string;
  ts: string;
}

/** DiffCommentStore 构造选项。 */
export interface DiffCommentStoreOptions {
  /** 当前工作区根 getter（兼容运行时切换工作区）。 */
  readonly workspaceRoot: () => string;
  /** 仓库内相对路径守卫。 */
  readonly guard: RepoPathGuard;
  /** 应用 StorageKit 元数据适配器；缺省保留旧 JSON 原子适配（单测兼容）。 */
  readonly metadata?: WorkspaceMetadataStore | undefined;
}

/**
 * 行内 diff 评论持久化：工作区级 JSON 文件（`.attestkern/diff-comments.json`），
 * 与 `.attestkern-checkpoints` 同一约定——藏在 `.attestkern/` 下，不污染用户仓库。
 *
 * 读取失败 fail-open 到空态（不阻断 UI）；写入前对每条记录做结构校验，
 * 拒绝损坏行，避免半截数据污染列表。
 */
export class DiffCommentStore {
  /**
   * @param options 工作区根 getter 与路径守卫。
   */
  public constructor(private readonly options: DiffCommentStoreOptions) {}

  /**
   * 列出全部行内评论。
   * @returns `{ comments: DiffCommentRecord[] }`。
   */
  public list(): unknown {
    const metadata = this.options.metadata;
    if (metadata !== undefined) {
      this.importLegacy(metadata);
      const rows = metadata.kit().all<{
        id: string; path: string; side: string; line: number; text: string; ts: string;
      }>(
        `SELECT id,path,side,line,text,ts FROM diff_comments WHERE workspace_id=? ORDER BY ts, id`,
        metadata.workspaceId(this.options.workspaceRoot()),
      );
      return {
        comments: rows.map((row) => this.validateRecord(row)).filter((row): row is DiffCommentRecord => row !== undefined),
      };
    }
    return { comments: this.load() };
  }

  /**
   * 新增一条行内评论。
   * @param params RPC 参数，需非空 `path` 与非空 `text`，以及非负整数 `line`；可选 `side`（old/new）。
   * @returns `{ ok: true, comment }`。
   * @throws path/text 非法、line 非非负整数，或路径越出仓库范围时。
   */
  public add(params: Record<string, unknown>): unknown {
    const rawPath = params['path'];
    const text = params['text'];
    const line = params['line'];
    if (typeof rawPath !== 'string' || typeof text !== 'string' || text.trim() === '') {
      throw AppError.validation(AppText.t('changes.comments.add 需要非空 path 与 text'));
    }
    if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 0) {
      throw AppError.validation(AppText.t('changes.comments.add 需要非负整数 line'));
    }
    const side: DiffSide = params['side'] === DIFF_SIDE.old ? DIFF_SIDE.old : DIFF_SIDE.new;
    const rel = this.options.guard.resolve(rawPath);
    const comment: DiffCommentRecord = {
      id: Id.id('cmt'),
      path: rel,
      side,
      line,
      text: text.trim(),
      ts: new Date().toISOString(),
    };
    const metadata = this.options.metadata;
    if (metadata !== undefined) {
      metadata.kit().transaction(() => {
        this.importLegacy(metadata);
        const workspaceId = metadata.ensureWorkspace(this.options.workspaceRoot());
        metadata.kit().run(
          `INSERT INTO diff_comments(workspace_id,id,path,side,line,text,ts) VALUES(?,?,?,?,?,?,?)`,
          workspaceId, comment.id, comment.path, comment.side, comment.line, comment.text, comment.ts,
        );
      });
      return { ok: true, comment };
    }
    const list = this.load();
    list.push(comment);
    this.save(list);
    return { ok: true, comment };
  }

  /**
   * 删除一条行内评论。
   * @param params RPC 参数，需 `id`。
   * @returns `{ ok: true }`。
   * @throws id 缺失或未找到对应评论时。
   */
  public remove(params: Record<string, unknown>): unknown {
    const idParam = params['id'];
    if (typeof idParam !== 'string') throw AppError.validation(AppText.t('changes.comments.delete 需要 id'));
    const metadata = this.options.metadata;
    if (metadata !== undefined) {
      metadata.kit().transaction(() => {
        const workspaceId = metadata.workspaceId(this.options.workspaceRoot());
        const existing = metadata.kit().get<{ id: string }>(
          'SELECT id FROM diff_comments WHERE workspace_id=? AND id=?', workspaceId, idParam,
        );
        if (existing === undefined) throw new AppError({ code: 'not_found', message: AppText.t('未找到评论: ') + idParam });
        metadata.kit().run('DELETE FROM diff_comments WHERE workspace_id=? AND id=?', workspaceId, idParam);
      });
      return { ok: true };
    }
    const list = this.load();
    const next = list.filter((c) => c.id !== idParam);
    if (next.length === list.length) {
      throw new AppError({ code: 'not_found', message: AppText.t('未找到评论: ') + idParam });
    }
    this.save(next);
    return { ok: true };
  }

  /**
   * 评论持久化文件路径（工作区级）。
   * @returns `.attestkern/diff-comments.json` 的绝对路径。
   */
  private file(): string {
    return join(this.options.workspaceRoot(), '.attestkern', 'diff-comments.json');
  }

  /**
   * 读取全部行内评论。
   * @returns 结构合法的评论数组；文件缺失/损坏时返回空数组（fail-open）。
   */
  private load(): DiffCommentRecord[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file(), 'utf8'));
      if (!Array.isArray(parsed)) return [];
      return parsed.map((item) => this.validateRecord(item)).filter((item): item is DiffCommentRecord => item !== undefined);
    } catch {
      return [];
    }
  }

  /**
   * Accept only records that the public write path could have produced:
   * non-blank identity/text, a valid side/timestamp, a non-negative safe line
   * and a path inside the workspace. Both JSON and SQLite reads share this.
   */
  private validateRecord(value: unknown): DiffCommentRecord | undefined {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const row = value as Record<string, unknown>;
    const id = row['id'], path = row['path'], side = row['side'], line = row['line'], text = row['text'], ts = row['ts'];
    if (typeof id !== 'string' || id.trim() === '' || id.includes('\0')) return undefined;
    if (typeof path !== 'string' || typeof text !== 'string' || text.trim() === '') return undefined;
    if (side !== DIFF_SIDE.old && side !== DIFF_SIDE.new) return undefined;
    if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 0) return undefined;
    if (typeof ts !== 'string' || ts.trim() === '' || !Number.isFinite(Date.parse(ts))) return undefined;
    try {
      // Reuse the write-path guard for validation, but preserve the stored path spelling.
      this.options.guard.resolve(path);
      return { id, path, side, line, text, ts };
    } catch {
      return undefined;
    }
  }

  /**
   * 覆盖写入全部行内评论（自动创建 `.attestkern/` 目录）。
   * @param list 待写入的评论列表。
   * @returns 无返回值。
   */
  private save(list: readonly DiffCommentRecord[]): void {
    AtomicJsonFile.write(this.file(), list);
  }

  /** 首次采用 SQLite 时迁移旧评论并记录字节摘要；旧文件保留，之后不再写回。 */
  private importLegacy(metadata: WorkspaceMetadataStore): void {
    if (metadata.isReadOnly) return;
    const root = this.options.workspaceRoot();
    const source = '.attestkern/diff-comments.json';
    if (metadata.legacyImportDigest(root, source) !== undefined) return;
    let bytes: Buffer;
    try {
      bytes = readFileSync(this.file());
    } catch {
      return;
    }
    const digest = createHash('sha256').update(bytes).digest('hex');
    metadata.kit().transaction(() => {
      if (metadata.legacyImportDigest(root, source) !== undefined) return;
      const workspaceId = metadata.ensureWorkspace(root);
      const comments = this.load();
      for (const comment of comments) {
        metadata.kit().run(
          'INSERT OR IGNORE INTO diff_comments(workspace_id,id,path,side,line,text,ts) VALUES(?,?,?,?,?,?,?)',
          workspaceId, comment.id, comment.path, comment.side, comment.line, comment.text, comment.ts,
        );
      }
      metadata.kit().run(
        'INSERT INTO legacy_imports(workspace_id,source,digest,imported_at) VALUES(?,?,?,?)',
        workspaceId, source, digest, new Date().toISOString(),
      );
    });
  }
}

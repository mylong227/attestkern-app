import type { StorageKit } from './StorageKit.ts';
import { StorageLayout } from './StorageLayout.ts';
import { AppText } from '../../i18n/AppText.ts';
import { AppError } from '../runtime/AppError.ts';

/** 小型领域状态事务适配：所有读写绑定同一工作区主键，值只能是可 JSON 序列化对象。 */
export class WorkspaceMetadataStore {
  public constructor(
    private readonly storage: StorageKit,
    private readonly readOnly = false,
  ) {}

  public get isReadOnly(): boolean { return this.readOnly; }

  public workspaceId(workspaceRoot: string): string {
    return StorageLayout.workspaceIdOf(workspaceRoot);
  }

  public kit(): StorageKit {
    return this.storage;
  }

  /** 确保工作区行存在；同一主键只插入一次。 */
  public ensureWorkspace(workspaceRoot: string): string {
    const id = this.workspaceId(workspaceRoot);
    const now = new Date().toISOString();
    this.storage.run(
      `INSERT INTO workspaces(id,root,identity,current_epoch,created_at,updated_at)
       VALUES(?,?,?,0,?,?) ON CONFLICT(id) DO UPDATE SET root=excluded.root, updated_at=excluded.updated_at`,
      id,
      StorageLayout.identityOf(workspaceRoot),
      StorageLayout.identityOf(workspaceRoot),
      now,
      now,
    );
    return id;
  }

  public read<T>(workspaceRoot: string, namespace: string, key: string): T | undefined {
    const id = this.workspaceId(workspaceRoot);
    const row = this.storage.get<{ value_json: string }>(
      'SELECT value_json FROM workspace_kv WHERE workspace_id=? AND namespace=? AND key=?',
      id,
      namespace,
      key,
    );
    if (row === undefined) return undefined;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      throw AppError.internal(AppText.t('工作区状态记录损坏，已保留原数据'), 'none');
    }
  }

  public write(workspaceRoot: string, namespace: string, key: string, value: unknown): void {
    if (this.readOnly) throw AppError.unavailable('Storage metadata is read-only in this runtime');
    this.storage.transaction(() => {
      const id = this.ensureWorkspace(workspaceRoot);
      const json = JSON.stringify(value);
      const now = new Date().toISOString();
      this.storage.run(
        `INSERT INTO workspace_kv(workspace_id,namespace,key,value_json,version,updated_at)
         VALUES(?,?,?,?,1,?)
         ON CONFLICT(workspace_id,namespace,key)
         DO UPDATE SET value_json=excluded.value_json, version=version+1, updated_at=excluded.updated_at`,
        id,
        namespace,
        key,
        json,
        now,
      );
    });
  }

  /** 删除一个小状态键；不存在幂等。 */
  public remove(workspaceRoot: string, namespace: string, key: string): void {
    if (this.readOnly) throw AppError.unavailable('Storage metadata is read-only in this runtime');
    this.storage.transaction(() => {
      const id = this.workspaceId(workspaceRoot);
      this.storage.run(
        'DELETE FROM workspace_kv WHERE workspace_id=? AND namespace=? AND key=?',
        id,
        namespace,
        key,
      );
    });
  }

  public recordLegacyImport(workspaceRoot: string, source: string, digest: string): boolean {
    return this.storage.transaction(() => {
      const id = this.ensureWorkspace(workspaceRoot);
      const existing = this.storage.get<{ digest: string }>(
        'SELECT digest FROM legacy_imports WHERE workspace_id=? AND source=?',
        id,
        source,
      );
      if (existing !== undefined) return existing.digest === digest;
      this.storage.run(
        'INSERT INTO legacy_imports(workspace_id,source,digest,imported_at) VALUES(?,?,?,?)',
        id,
        source,
        digest,
        new Date().toISOString(),
      );
      return true;
    });
  }

  public legacyImportDigest(workspaceRoot: string, source: string): string | undefined {
    const id = this.workspaceId(workspaceRoot);
    return this.storage.get<{ digest: string }>(
      'SELECT digest FROM legacy_imports WHERE workspace_id=? AND source=?',
      id,
      source,
    )?.digest;
  }

  /**
   * 首次导入旧 JSON 的状态值：摘要证据与所有值同事务落库；已有 SQLite 值绝不覆盖。
   * 只允许 owner 路径写入；只读实例由调用方保留旧文件读取能力且不伪造导入证据。
   */
  public importLegacyValues(
    workspaceRoot: string,
    source: string,
    digest: string,
    namespace: string,
    entries: readonly (readonly [string, unknown])[],
  ): void {
    if (this.readOnly) throw AppError.unavailable('Storage metadata is read-only in this runtime');
    this.storage.transaction(() => {
      const id = this.ensureWorkspace(workspaceRoot);
      if (this.legacyImportDigest(workspaceRoot, source) !== undefined) return;
      const now = new Date().toISOString();
      for (const [key, value] of entries) {
        this.storage.run(
          `INSERT INTO workspace_kv(workspace_id,namespace,key,value_json,version,updated_at)
           VALUES(?,?,?,?,1,?) ON CONFLICT(workspace_id,namespace,key) DO NOTHING`,
          id, namespace, key, JSON.stringify(value), now,
        );
      }
      this.storage.run(
        'INSERT INTO legacy_imports(workspace_id,source,digest,imported_at) VALUES(?,?,?,?)',
        id, source, digest, now,
      );
    });
  }
}

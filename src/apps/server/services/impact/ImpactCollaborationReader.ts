import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { ImpactCollaborationView } from '@attestkern/app-contracts';
import { CollaborationStateValidator } from '../collaboration/CollaborationStateValidator.ts';
import { CollaborationOrganizations } from '../collaboration/CollaborationOrganizations.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../DigestAlgorithm.ts';

/**
 * 只读协作依赖视图读取器。
 *
 * 直接以 `readOnly` 打开已有的 `collaboration.sqlite` 读取快照并做结构校验：
 * 不创建文件、不获取写锁、不触发 `recover()`、不刷新 PR 或网络。
 * 文件不存在或不可读时返回 undefined（分析可继续，另由告警说明）。
 */
export class ImpactCollaborationReader {
  public static read(dbPath: string, repoRoot: string): ImpactCollaborationView | undefined {
    if (!existsSync(dbPath)) return undefined;
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const row = db.prepare('SELECT document FROM collaboration WHERE id=1').get();
      const document = row === undefined ? undefined : (row as Record<string, unknown>)['document'];
      if (typeof document !== 'string' || document === '') return undefined;
      const state = CollaborationStateValidator.validate(JSON.parse(document) as unknown);
      const projectId = createHash(DIGEST_ALGORITHM.sha256)
        .update(process.platform === 'win32' ? repoRoot.toLowerCase() : repoRoot)
        .digest(DIGEST_ENCODING.hex)
        .slice(0, 24);
      const organization = CollaborationOrganizations.resolve(state, projectId);
      return {
        projectId,
        organizationId: organization.id,
        repositories: state.repositories
          .filter((item) => item.projectId === projectId && item.organizationId === organization.id)
          .map((item) => ({ id: item.id, name: item.name, path: item.path, active: item.active })),
        orders: state.orders
          .filter((item) => item.projectId === projectId && item.organizationId === organization.id)
          .map((item) => ({
            id: item.id,
            status: item.status,
            tasks: item.tasks.map((task) => ({
              id: task.id,
              repositoryId: task.repositoryId,
              title: task.title,
              contract: task.contract,
              status: task.status,
              dependencies: task.dependencies.map((edge) => ({ taskId: edge.taskId, kind: edge.kind })),
            })),
          })),
      };
    } catch {
      return undefined;
    } finally {
      try {
        db?.close();
      } catch {
        /* 只读关闭失败不覆盖分析结果 */
      }
    }
  }
}

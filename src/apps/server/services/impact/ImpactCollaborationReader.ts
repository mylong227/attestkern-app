import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CollaborationStateValidator } from '../collaboration/CollaborationStateValidator.ts';
import { CollaborationOrganizations } from '../collaboration/CollaborationOrganizations.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../DigestAlgorithm.ts';
import type { ImpactCollaborationRead } from './ImpactCollaborationRead.ts';

/**
 * 只读协作依赖视图读取器。
 *
 * 通过把 `collaboration.sqlite`（及其 WAL）复制到临时目录后只读打开快照，
 * 不在源目录创建 `-wal/-shm`、不获取写锁、不触发 `recover()`、不刷新 PR 或网络。
 * 文件不存在返回 `missing`；读取/校验失败返回 `corrupt`（分析继续并另报告警）。
 */
export class ImpactCollaborationReader {
  public static read(dbPath: string, repoRoot: string): ImpactCollaborationRead {
    if (!existsSync(dbPath)) return { kind: 'missing' };
    let tempDirectory: string | undefined;
    let db: DatabaseSync | undefined;
    try {
      tempDirectory = mkdtempSync(join(tmpdir(), 'attestkern-impact-collab-'));
      const copy = join(tempDirectory, 'collaboration.sqlite');
      copyFileSync(dbPath, copy);
      const wal = dbPath + '-wal';
      if (existsSync(wal)) copyFileSync(wal, copy + '-wal');
      db = new DatabaseSync(copy, { readOnly: true });
      const row = db.prepare('SELECT document FROM collaboration WHERE id=1').get();
      const document = row === undefined ? undefined : (row as Record<string, unknown>)['document'];
      if (typeof document !== 'string' || document === '') return { kind: 'corrupt' };
      const state = CollaborationStateValidator.validate(JSON.parse(document) as unknown);
      const projectId = createHash(DIGEST_ALGORITHM.sha256)
        .update(process.platform === 'win32' ? repoRoot.toLowerCase() : repoRoot)
        .digest(DIGEST_ENCODING.hex)
        .slice(0, 24);
      const organization = CollaborationOrganizations.resolve(state, projectId);
      return {
        kind: 'ok',
        view: {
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
        },
      };
    } catch {
      return { kind: 'corrupt' };
    } finally {
      try {
        db?.close();
      } catch {
        /* 只读关闭失败不覆盖分析结果 */
      }
      if (tempDirectory !== undefined) {
        try {
          rmSync(tempDirectory, { recursive: true, force: true });
        } catch {
          /* 临时副本清理失败不影响只读分析 */
        }
      }
    }
  }
}

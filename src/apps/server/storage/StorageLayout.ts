import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AttestHome, WorkspaceIdentity } from '../../../host/kernel/util.ts';
import { AppError } from '../runtime/AppError.ts';

/** 应用自有存储布局：机器级元数据与内容寻址对象统一在 ATTESTKERN_HOME/storage。 */
export class StorageLayout {
  public readonly home: string;
  public readonly root: string;
  public readonly database: string;
  public readonly blobs: string;
  public readonly backups: string;

  public constructor(home = AttestHome.dir()) {
    this.home = resolve(home);
    this.root = join(this.home, 'storage');
    this.database = join(this.root, 'state.sqlite');
    this.blobs = join(this.root, 'blobs');
    this.backups = join(this.root, 'backups');
  }

  /** 规范工作区身份：真实路径优先；Windows 仅在该身份键上折叠盘符与大小写。 */
  public static identityOf(root: string): string {
    const normalized = WorkspaceIdentity.normalize(root);
    if (normalized === '') throw AppError.validation('工作区路径不能为空');
    let physical = normalized;
    try {
      if (existsSync(normalized)) physical = WorkspaceIdentity.normalize(realpathSync.native(normalized));
    } catch {
      physical = normalized;
    }
    return /^[A-Za-z]:/u.test(physical)
      ? physical[0]!.toUpperCase() + physical.slice(1).toLowerCase()
      : physical;
  }

  /** 稳定的工作区主键（身份哈希，隐藏原路径）。 */
  public static workspaceIdOf(root: string): string {
    return createHash('sha256').update(StorageLayout.identityOf(root)).digest('hex').slice(0, 32);
  }

  public ensureDirectories(): void {
    mkdirSync(this.root, { recursive: true });
    mkdirSync(this.blobs, { recursive: true });
    mkdirSync(this.backups, { recursive: true });
  }
}

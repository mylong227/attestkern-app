import { AppText } from '../../i18n/AppText.ts';

/** 工作区已被另一进程管理；继承 Error 以便现有传输层返回可读失败。 */
export class WorkspaceOwnershipConflict extends Error {
  public readonly code = 'workspace_owned';
  public readonly root: string;

  /** @param root 目标工作区。 */
  public constructor(root: string) {
    super(AppText.t('工作区已由另一进程管理：{root}', { root }));
    this.name = 'WorkspaceOwnershipConflict';
    this.root = root;
  }
}

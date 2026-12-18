import { AppText } from '../../../i18n/AppText.ts';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import { DeliveryGit } from './DeliveryGit.ts';
import { GIT } from '../GitCommand.ts';
import { AppError } from '../../runtime/AppError.ts';

/** Owns durable worktrees and validates both path and repository before any cleanup. */
export class TaskWorkspaceManager {
  public constructor(private readonly git: DeliveryGit, private readonly directory: string) {}

  public path(orderId: string, taskId: string, version = 1): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(orderId) || !/^[a-zA-Z0-9_-]+$/.test(taskId) || !Number.isSafeInteger(version) || version < 1) throw AppError.validation(AppText.t('非法任务标识'));
    return resolve(this.directory, orderId, 'v' + version, 'workspaces', taskId);
  }

  public async validate(order: DeliveryOrder, taskId: string, workspace: string, branch: string, version = order.planVersion): Promise<void> {
    if (!this.same(workspace, this.path(order.id, taskId, version)) || branch !== this.branch(order.id, taskId, version)) throw AppError.conflict(AppText.t('工作树归属已变化'));
    const offset = relative(this.canon(this.directory), this.canon(workspace));
    if (offset.startsWith('..') || isAbsolute(offset)) throw AppError.forbidden(AppText.t('工作树超出管理目录'));
    // TEMP 含 8.3 短名时（如 CODEXD~1/RUNNER~1），git 输出长名而 JS realpath 保留输入形式；
    // 比较前必须统一经 native realpath 解析到最终长路径，否则合法工作树被误判。
    if (!this.same(await this.git.root(workspace), this.canon(workspace))) throw AppError.conflict(AppText.t('任务目录不是独立工作树'));
    const common = await this.git.run(workspace, [GIT.revParse, '--git-common-dir']);
    const expected = await this.git.run(order.repo, [GIT.revParse, '--git-common-dir']);
    if (!this.same(this.canon(resolve(workspace, common)), this.canon(resolve(order.repo, expected))) || await this.git.run(workspace, [GIT.symbolicRef, '--short', 'HEAD']) !== branch) throw AppError.conflict(AppText.t('工作树仓库或分支已被更换'));
  }

  public async ensure(order: DeliveryOrder, taskId: string, signal?: AbortSignal): Promise<{ workspace: string; branch: string }> {
    const workspace = this.path(order.id, taskId, order.planVersion);
    const branch = this.branch(order.id, taskId, order.planVersion);
    return this.git.serialized(async () => {
      signal?.throwIfAborted();
      if (!existsSync(workspace)) {
        mkdirSync(dirname(workspace), { recursive: true });
        await this.git.run(order.repo, [GIT.worktree, 'add', '-b', branch, workspace, order.base], signal);
      }
      await this.validate(order, taskId, workspace, branch);
      return { workspace, branch };
    });
  }

  public async discard(order: DeliveryOrder): Promise<void> {
    await this.git.serialized(async () => {
      for (const plan of [...order.plans, { version: order.planVersion, tasks: order.tasks }]) {
        for (const id of [...plan.tasks.map((task) => task.id), 'candidate']) {
          const workspace = this.path(order.id, id, plan.version);
          if (!existsSync(workspace)) continue;
          await this.validate(order, id, workspace, this.branch(order.id, id, plan.version), plan.version);
          await this.git.run(order.repo, [GIT.worktree, 'remove', '--force', '--', workspace]);
        }
      }
    });
  }

  private branch(orderId: string, taskId: string, version: number): string { return 'attestkern-delivery/' + orderId + '/v' + version + '/' + taskId; }
  /** 短路径名（CODEXD~1）解析为最终长路径；其余平台退化为 realpath。 */
  private canon(path: string): string {
    try { return realpathSync.native(path); } catch { return realpathSync(path); }
  }
  private same(left: string, right: string): boolean {
    const normalize = (path: string): string => { const value = resolve(path).replaceAll('\\', '/'); return process.platform === 'win32' ? value.toLowerCase() : value; };
    return normalize(left) === normalize(right);
  }
}

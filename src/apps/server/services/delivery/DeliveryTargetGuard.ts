import { AppText } from '../../../i18n/AppText.ts';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import { DeliveryGit } from './DeliveryGit.ts';
import { GIT } from '../GitCommand.ts';
import { AppError } from '../../runtime/AppError.ts';

/** Pins the integration target independently from the user's current branch. */
export class DeliveryTargetGuard {
  public constructor(private readonly git: DeliveryGit) {}

  public async capture(repo: string, expectedRef?: string): Promise<{ ref: string; commit: string }> {
    if (expectedRef !== undefined && !expectedRef.startsWith('refs/heads/')) throw AppError.validation('Expected a local target branch');
    const ref = expectedRef ?? await this.git.run(repo, [GIT.symbolicRef, 'HEAD']);
    await this.git.run(repo, ['check-ref-format', ref]);
    const commit = await this.git.run(repo, [GIT.revParse, '--verify', ref]);
    return { ref, commit };
  }

  public async assertCurrent(order: DeliveryOrder, signal?: AbortSignal): Promise<void> {
    const target = order.target ?? { ref: 'HEAD', commit: order.base };
    if (await this.git.run(order.repo, [GIT.revParse, '--verify', target.ref], signal) !== target.commit) {
      throw AppError.conflict(AppText.t('目标分支已变化，请更新基准并重新执行任务后再集成或验收'));
    }
  }
}

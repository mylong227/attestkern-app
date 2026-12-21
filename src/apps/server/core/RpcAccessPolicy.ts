import { RPC } from '@attestkern/app-contracts';
import { AppText } from '../../i18n/AppText.ts';
import type { RuntimeRole, WorkspaceOwnership } from '../runtime/WorkspaceOwnership.ts';
import { AppError } from '../runtime/AppError.ts';

/**
 * read-only 实例允许的查询 RPC。
 *
 * 默认拒绝未知方法与插件自定义方法：新增查询若要在只读实例暴露，必须在这里有意识地
 * 声明，不能因漏写 deny 分支而悄悄获得写权限。
 */
export const READ_ONLY_RPC_METHODS: ReadonlySet<string> = new Set([
  RPC.agents.list,
  RPC.approval.pending,
  RPC.approval.tiers,
  RPC.attach.read,
  RPC.audit.query,
  RPC.automations.list,
  RPC.changes.list,
  RPC.changes.comments.list,
  RPC.checkpoint.list,
  RPC.config.get,
  RPC.context.studio,
  RPC.context.usage,
  RPC.daemon.status,
  RPC.decision.detail,
  RPC.decision.session,
  RPC.delivery.conversation,
  RPC.delivery.criteria,
  RPC.delivery.get,
  RPC.delivery.inspect,
  RPC.delivery.list,
  RPC.delivery.log,
  RPC.delivery.report,
  RPC.doctor.report,
  RPC.fleet.list,
  RPC.fs.browse,
  RPC.fs.exists,
  RPC.fs.list,
  RPC.fs.read,
  RPC.governance.history,
  RPC.graph.get,
  RPC.graph.list,
  RPC.graph.status,
  RPC.impact.get,
  RPC.impact.list,
  RPC.kernel.health,
  RPC.memory.facts,
  RPC.memory.list,
  RPC.memory.search,
  RPC.model.adapters,
  RPC.model.catalog,
  RPC.model.pricing,
  RPC.model.probe,
  RPC.modes.get,
  RPC.plugins.list,
  RPC.plugins.search,
  RPC.profile.active,
  RPC.profile.list,
  RPC.proof.turns,
  RPC.question.pending,
  RPC.quota.get,
  RPC.rpc.list,
  RPC.search.all,
  RPC.sessions.list,
  RPC.skills.diff,
  RPC.skills.get,
  RPC.skills.list,
  RPC.threads.get,
  RPC.operations.get,
  RPC.operations.list,
  RPC.operations.events,
  RPC.collaboration.budget.estimate,
  RPC.collaboration.order.inspect,
  RPC.collaboration.pr.sync,
  RPC.collaboration.snapshot,
  RPC.trace.read,
  RPC.usage.stats,
  RPC.vault.list,
  RPC.workspace.list,
]);

/**
 * 在 RPC 分发前执行运行角色裁决：owner 校验工作区所有权，read-only 只放行查询白名单。
 * @param role 当前实例角色。
 * @param ownership owner 实例持有的工作区租约。
 * @param method 待调用 RPC 名。
 */
export function assertRpcAccess(
  role: RuntimeRole,
  ownership: Pick<WorkspaceOwnership, 'assertHeld'>,
  method: string,
): void {
  if (role === 'owner') {
    ownership.assertHeld();
    return;
  }
  if (!READ_ONLY_RPC_METHODS.has(method)) {
    throw AppError.forbidden(
      AppText.t('当前实例为只读模式，不能执行变更操作：{method}', { method }),
    );
  }
}

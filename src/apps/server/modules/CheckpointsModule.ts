import { RPC } from '@attestkern/app-contracts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { CheckpointsModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';

/**
 * 会话检查点 / 回滚模块：`checkpoint.list` / `checkpoint.create` / `checkpoint.rollback`
 * （对话 + 代码；委托 {@link SessionCheckpoints}）。
 *
 * P2-7（2026-12-14）：域模块统一 class 形态。
 */
export class CheckpointsModule implements ServerModule {
  public readonly name = 'checkpoints';
  public constructor(private readonly s: CheckpointsModuleDependencies) {}

  public register(ctx: ServerModuleContext): void {
    const s = this.s;
    ctx.rpc(RPC.checkpoint.list, (params) => s.checkpoints.list(params));
    ctx.rpc(RPC.checkpoint.create, (params) => s.checkpoints.create(params));
    ctx.rpc(RPC.checkpoint.rollback, (params) => s.checkpoints.rollback(params));
  }
}

/** 便捷注册入口（与 `new CheckpointsModule()` 等价）。 */
export function checkpointsModule(): ServerModule {
  return checkpointsModuleFor(unresolvedModuleDependencies<'checkpoints'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function checkpointsModuleFor(deps: CheckpointsModuleDependencies): ServerModule {
  return new CheckpointsModule(deps);
}

import { RPC } from '@attestkern/app-contracts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { SurfaceModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';
import { stringOf } from './RpcParams.ts';

/**
 * 工作台界面模块（2026-11-20 批次三清仓后）：只剩**跨切查询**三件——权限档位表
 * （）、子代理清单（）与全局搜索（）。
 * 原先混装的按域方法已归位：context.usage→contextStudio、quota.→observability、
 * modes.→threads、sessions.setWorkspace→sessions（parity owner 判据同步）。
 *
 * 本模块只做参数校验后转发；领域逻辑在协作者里（各自可单测）。
 */
export class SurfaceModule implements ServerModule {
  public readonly name = 'surface';
  public constructor(private readonly s: SurfaceModuleDependencies) {}

  public register(ctx: ServerModuleContext): void {
    const s = this.s;
    ctx.rpc(RPC.approval.tiers, async () => ({ tiers: s.approvalTiers.all() }));
    ctx.rpc(RPC.agents.list, async () => s.agents.list());
    ctx.rpc(RPC.search.all, async (params) => {
      const query = stringOf(params['query']);
      const limit = typeof params['limit'] === 'number' ? (params['limit'] as number) : undefined;
      return s.search.search(query, limit);
    });
  }
}

/** 便捷注册入口（与 `new SurfaceModule()` 等价）。 */
export function surfaceModule(): ServerModule {
  return surfaceModuleFor(unresolvedModuleDependencies<'surface'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function surfaceModuleFor(deps: SurfaceModuleDependencies): ServerModule {
  return new SurfaceModule(deps);
}

import { RPC } from '@attestkern/app-contracts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';

/**
 * 影响分析模块：`impact.analyze` / `impact.get` / `impact.list` / `impact.dismiss`。
 *
 * 只做方法注册与入参透传；项目根解析、只读 Git、依赖分析、不可变报告与豁免全部
 * 委托 shared services 的 `impact` 门面（`ImpactService`）。
 */
export class ImpactModule implements ServerModule {
  public readonly name = 'impact';

  public register(ctx: ServerModuleContext): void {
    const s = ctx.services;
    ctx.rpc(RPC.impact.analyze, async (params) => s.impact.analyze(params));
    ctx.rpc(RPC.impact.get, async (params) => s.impact.get(params));
    ctx.rpc(RPC.impact.list, async (params) => s.impact.list(params));
    ctx.rpc(RPC.impact.dismiss, async (params) => s.impact.dismiss(params));
  }
}

/** 便捷注册入口（与 `new ImpactModule()` 等价）。 */
export function impactModule(): ServerModule {
  return new ImpactModule();
}

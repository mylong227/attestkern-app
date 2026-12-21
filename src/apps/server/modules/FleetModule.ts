import { RPC } from '@attestkern/app-contracts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { FleetModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';
import { stringOf } from './RpcParams.ts';

/**
 * 编队模块（2026-11-20 批次三从 control.ts 按域拆出）：编队快照读 + 补丁读写 + 取消。
 *
 * **写（全部要求显式确认）**：`fleet.cancel`（只 abort 单条子调用）、`fleet.applyPatch`
 * （git apply 主工作区）。入参校验在模块层（服务层保持纯数据）；会话 id 一律原样透传给
 * 服务，由服务 fail-soft 返回空快照，**绝不抛 JSON-RPC 错误打断面板**。
 */
export class FleetModule implements ServerModule {
  public readonly name = 'fleet';
  public constructor(private readonly s: FleetModuleDependencies) {}

  public register(ctx: ServerModuleContext): void {
    const s = this.s;
    ctx.rpc(RPC.fleet.list, async (params) => {
      const threadId = stringOf(params['threadId']);
      const traceExists = async (sessionId: string): Promise<boolean> =>
        s.sessionTraceExists(sessionId);
      return s.fleet.snapshotOf(threadId, traceExists);
    });
    ctx.rpc(RPC.fleet.patch, async (params) => {
      const path = stringOf(params['path']);
      return s.fleetPatch.read(path);
    });
    ctx.rpc(RPC.fleet.applyPatch, async (params) => {
      const path = stringOf(params['path']);
      return s.fleetPatchApplier.apply(path, params['confirm'] === true);
    });
    ctx.rpc(RPC.fleet.cancel, async (params) => {
      return s.fleetControl.cancel(stringOf(params['callId']));
    });
  }
}

/** 便捷注册入口（与 `new FleetModule()` 等价）。 */
export function fleetModule(): ServerModule {
  return fleetModuleFor(unresolvedModuleDependencies<'fleet'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function fleetModuleFor(deps: FleetModuleDependencies): ServerModule {
  return new FleetModule(deps);
}

import { RPC } from '@attestkern/app-contracts';
import { AppText } from '../../i18n/AppText.ts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { ThreadsModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';
import { stringOf } from './RpcParams.ts';
import { AppError } from '../runtime/AppError.ts';

/**
 * 线程与回合模块：`threads.*`（创建/续跑/分叉/读取/回退）与 `turns.*`（运行/steering/插话/中断）。
 * 编排逻辑在 {@link TurnOrchestration}（自动化模块共享同一事实源），本模块只做方法注册。
 */
export class ThreadsModule implements ServerModule {
  public readonly name = 'threads';
  public constructor(private readonly s: ThreadsModuleDependencies) {}

  public register(ctx: ServerModuleContext): void {
    const s = this.s;
    ctx.rpc(RPC.threads.create, (params) => s.turns.createThread(params));
    ctx.rpc(RPC.threads.continue, (params) => s.turns.continueThread(params));
    ctx.rpc(RPC.threads.fork, (params) => s.turns.forkThread(params));
    ctx.rpc(RPC.threads.get, (params) => s.turns.getThread(params));
    ctx.rpc(RPC.threads.rewind, (params) => s.turns.rewindThread(params));
    ctx.rpc(RPC.turns.run, (params) => s.turns.runTurn(params));
    // A8 steering；2026-10-31 插话分流：相关并入当前回合，无关则取消当前回合、客户端转新任务。
    ctx.rpc(RPC.turns.steer, (params) => s.turns.steerTurn(params));
    ctx.rpc(RPC.turns.interject, (params) => s.turns.interjectTurn(params));
    ctx.rpc(RPC.turns.abort, async (params) => s.turns.abortTurns(params));
    // 每线程界面模式（2026-11-20 批次三从 surface.ts 按域归位）：goal/planMode/sketchMode
    // 都挂在 threadId 上，与线程域同源。
    ctx.rpc(RPC.modes.get, async (params) => s.modes.get(stringOf(params['threadId'])));
    ctx.rpc(RPC.modes.set, async (params) => {
      const threadId = stringOf(params['threadId']);
      if (threadId === '') throw AppError.validation(AppText.t('modes.set 需要 threadId'));
      const patch: { goal?: string; planMode?: boolean; sketchMode?: boolean } = {};
      const goal = params['goal'];
      if (typeof goal === 'string') patch.goal = goal;
      const planMode = params['planMode'];
      if (typeof planMode === 'boolean') patch.planMode = planMode;
      const sketchMode = params['sketchMode'];
      if (typeof sketchMode === 'boolean') patch.sketchMode = sketchMode;
      return s.modes.set(threadId, patch);
    });
  }
}

/** 便捷注册入口（与 `new ThreadsModule()` 等价）。 */
export function threadsModule(): ServerModule {
  return threadsModuleFor(unresolvedModuleDependencies<'threads'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function threadsModuleFor(deps: ThreadsModuleDependencies): ServerModule {
  return new ThreadsModule(deps);
}

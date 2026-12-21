import { COMPACTION_FAILURE, RPC } from '@attestkern/app-contracts';
import { AppText } from '../../i18n/AppText.ts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { ContextStudioModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';
import { stringOf, tagsOf } from './RpcParams.ts';

/**
 * 上下文工作室模块（2026-11-20 批次三从 control.ts/surface.ts 按域归位）：
 * 快照读 + 工作区便签 + 压缩写回 + 容量读数（`context.usage` 同属上下文域）。
 *
 * **写（全部要求显式确认）**：`context.handoff.add/clear`（工作区便签）、`context.compact`
 * （写回压缩游标）。入参校验在模块层；会话 id 原样透传给服务，由服务 fail-soft 返回
 * 空快照，**绝不抛 JSON-RPC 错误打断面板**。
 */
export class ContextStudioModule implements ServerModule {
  public readonly name = 'contextStudio';
  public constructor(private readonly s: ContextStudioModuleDependencies) {}

  public register(ctx: ServerModuleContext): void {
    const s = this.s;
    ctx.rpc(RPC.context.usage, async (params) =>
      s.contextUsage.usage(s.usageThreadId(stringOf(params['threadId']))),
    );
    ctx.rpc(RPC.context.studio, async (params) => {
      const threadId = stringOf(params['threadId']);
      return s.contextStudio.snapshotOf(threadId);
    });
    ctx.rpc(RPC.context.handoff.add, async (params) => {
      const text = stringOf(params['text']);
      const tags = tagsOf(params['tags']);
      return s.contextStudio.appendHandoff(text, tags) ?? null;
    });
    ctx.rpc(RPC.context.handoff.clear, async () => {
      return { ok: s.contextStudio.clearHandoff() };
    });
    ctx.rpc(RPC.context.compact, async (params) => {
      if (params['confirm'] !== true) {
        return {
          ok: false,
          code: COMPACTION_FAILURE.confirmRequired,
          message: AppText.t('手动压缩会改写历史游标；必须显式确认。'),
        };
      }
      return s.contextCompaction.compactOf(stringOf(params['threadId']));
    });
  }
}

/** 便捷注册入口（与 `new ContextStudioModule()` 等价）。 */
export function contextStudioModule(): ServerModule {
  return contextStudioModuleFor(unresolvedModuleDependencies<'contextStudio'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function contextStudioModuleFor(deps: ContextStudioModuleDependencies): ServerModule {
  return new ContextStudioModule(deps);
}

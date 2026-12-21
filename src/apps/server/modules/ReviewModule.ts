import { RPC } from '@attestkern/app-contracts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { ReviewModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';

/**
 * 内联 diff 审查模块：hunk/file 级 stage 与 revert（`changes.stageFile` / `changes.revertFile` /
 * `changes.stageHunk` / `changes.revertHunk`）+ 行级评论（`changes.comments.*`）。
 * 委托 {@link DiffReview} / {@link DiffCommentStore}。
 */
export class ReviewModule implements ServerModule {
  public readonly name = 'review';
  public constructor(private readonly s: ReviewModuleDependencies) {}

  public register(ctx: ServerModuleContext): void {
    const s = this.s;
    ctx.rpc(RPC.changes.stageFile, (params) => Promise.resolve(s.diffReview.stageFile(params)));
    ctx.rpc(RPC.changes.revertFile, (params) => Promise.resolve(s.diffReview.revertFile(params)));
    ctx.rpc(RPC.changes.stageHunk, (params) => Promise.resolve(s.diffReview.stageHunk(params)));
    ctx.rpc(RPC.changes.revertHunk, (params) => Promise.resolve(s.diffReview.revertHunk(params)));
    ctx.rpc(RPC.changes.comments.list, () => Promise.resolve(s.diffComments.list()));
    ctx.rpc(RPC.changes.comments.add, (params) => Promise.resolve(s.diffComments.add(params)));
    ctx.rpc(RPC.changes.comments.delete, (params) => Promise.resolve(s.diffComments.remove(params)));
  }
}

/** 便捷注册入口（与 `new ReviewModule()` 等价）。 */
export function reviewModule(): ServerModule {
  return reviewModuleFor(unresolvedModuleDependencies<'review'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function reviewModuleFor(deps: ReviewModuleDependencies): ServerModule {
  return new ReviewModule(deps);
}

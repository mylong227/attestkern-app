import { RPC } from '@attestkern/app-contracts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { WorkspaceModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';

/**
 * 工作区与文件模块：`workspace.*`（列表/添加/切换/移除）、`fs.*`（树/读/浏览/建目录）、
 * `attach.read` 与 `changes.list`。
 *
 * fs.* / attach.read 自 2026-10-18 起是**异步 IO**（不再 `*Sync` 堵事件循环）：
 * handler 直接返回 Promise。
 */
export class WorkspaceModule implements ServerModule {
  public readonly name = 'workspace';
  public constructor(private readonly s: WorkspaceModuleDependencies) {}

  public register(ctx: ServerModuleContext): void {
    const s = this.s;
    ctx.rpc(RPC.workspace.list, () => Promise.resolve(s.configStore.workspaces()));
    ctx.rpc(RPC.workspace.add, (params) =>
      Promise.resolve(s.configStore.addWorkspace(params['path'])),
    );
    ctx.rpc(RPC.workspace.switch, (params) =>
      Promise.resolve(s.switchWorkspace(params['path'])),
    );
    ctx.rpc(RPC.workspace.remove, (params) =>
      Promise.resolve(s.removeWorkspace(params['path'])),
    );
    ctx.rpc(RPC.fs.list, (params) => Promise.resolve(s.workspaceTree.list(params)));
    ctx.rpc(RPC.fs.read, (params) => Promise.resolve(s.workspaceTree.readFile(params)));
    ctx.rpc(RPC.fs.exists, (params) => Promise.resolve(s.workspaceTree.exists(params)));
    ctx.rpc(RPC.changes.list, (params) => Promise.resolve(s.workspaceChanges.list(params)));
    ctx.rpc(RPC.fs.browse, (params) => s.fsExplorer.browse(params));
    ctx.rpc(RPC.fs.mkdir, (params) => s.fsExplorer.mkdir(params));
    ctx.rpc(RPC.attach.read, (params) => s.fsExplorer.readAttachments(params));
  }
}

/** 便捷注册入口（与 `new WorkspaceModule()` 等价）。 */
export function workspaceModule(): ServerModule {
  return workspaceModuleFor(unresolvedModuleDependencies<'workspace'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function workspaceModuleFor(deps: WorkspaceModuleDependencies): ServerModule {
  return new WorkspaceModule(deps);
}

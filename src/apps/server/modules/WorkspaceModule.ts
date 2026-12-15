import { RPC } from '@attestkern/app-contracts';
import type { ServerModule, ServerModuleContext } from '../core/serverModule.ts';

/**
 * 工作区与文件模块：`workspace.*`（列表/添加/切换/移除）、`fs.*`（树/读/浏览/建目录）、
 * `attach.read` 与 `changes.list`。
 *
 * fs.* / attach.read 自 2026-10-18 起是**异步 IO**（不再 `*Sync` 堵事件循环）：
 * handler 直接返回 Promise。
 */
export class WorkspaceModule implements ServerModule {
  public readonly name = 'workspace';

  public register(ctx: ServerModuleContext): void {
    const s = ctx.services;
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
  return new WorkspaceModule();
}


import type { ServerServices } from './ServerServices.ts';
import type { ModuleDependencyViews } from './ModuleDependencies.ts';

type SettingsViews = Pick<ModuleDependencyViews, 'plugins' | 'workspace'>;

/** Extension/workspace dependency adapters (configuration and file surfaces). */
export function createSettingsModuleViews(services: ServerServices): SettingsViews {
  const s = services;
  return {
    plugins: {
      // 插件栈在模块注册之后才由 ensure() 初始化；这里必须是实时读取，不能在注册期
      // 把当时为 undefined 的 manager/pluginsDir 固化进模块闭包，否则首次加载永远跳过。
      get registry() { return s.options.registry; },
      plugins: {
        ensure: () => s.plugins.ensure(),
        reloadInstalled: (onError) => s.plugins.reloadInstalled(onError),
        applyProfile: (profile) => s.plugins.applyProfile(profile),
        remove: (name) => s.plugins.remove(name),
      },
      get pluginManager() { return s.pluginManager; },
      get pluginsDir() { return s.pluginsDir; },
      get displayConfig() { return s.displayConfig; },
      awaitPlugins: () => s.awaitPlugins(),
    },
    workspace: {
      configStore: {
        workspaces: () => s.configStore.workspaces(),
        addWorkspace: (raw) => s.configStore.addWorkspace(raw),
      },
      workspaceTree: {
        list: (p) => s.workspaceTree.list(p),
        readFile: (p) => s.workspaceTree.readFile(p),
        exists: (p) => s.workspaceTree.exists(p),
      },
      workspaceChanges: { list: (p) => s.workspaceChanges.list(p) },
      fsExplorer: {
        browse: (p) => s.fsExplorer.browse(p),
        mkdir: (p) => s.fsExplorer.mkdir(p),
        readAttachments: (p) => s.fsExplorer.readAttachments(p),
      },
      switchWorkspace: (raw) => s.switchWorkspace(raw),
      removeWorkspace: (raw) => s.removeWorkspace(raw),
    },
  };
}

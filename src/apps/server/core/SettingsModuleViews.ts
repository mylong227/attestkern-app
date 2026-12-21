import type { ServerServices } from './ServerServices.ts';
import type { ModuleDependencyViews } from './ModuleDependencies.ts';

type SettingsViews = Pick<ModuleDependencyViews, 'plugins' | 'workspace'>;

/** Extension/workspace dependency adapters (configuration and file surfaces). */
export function createSettingsModuleViews(services: ServerServices): SettingsViews {
  const s = services;
  return {
    plugins: {
      registry: s.options.registry,
      plugins: {
        ensure: () => s.plugins.ensure(),
        reloadInstalled: (onError) => s.plugins.reloadInstalled(onError),
        applyProfile: (profile) => s.plugins.applyProfile(profile),
      },
      pluginManager: s.pluginManager,
      pluginsDir: s.pluginsDir,
      displayConfig: s.displayConfig,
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

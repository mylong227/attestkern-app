import type { ServerServices } from './ServerServices.ts';
import type { ModuleDependencyViews } from './ModuleDependencies.ts';

type KnowledgeViews = Pick<ModuleDependencyViews,
  'governance' | 'introspect' | 'memory' | 'observability' | 'review' | 'skills' | 'surface' | 'vault'
>;

/** Governance/observability/extension dependency adapters. */
export function createKnowledgeModuleViews(services: ServerServices): KnowledgeViews {
  const s = services;
  return {
    governance: {
      options: { entitlements: s.options.entitlements },
      configStore: { workspace: () => s.configStore.workspace() },
    },
    introspect: {
      get rpcOwners() {
        return s.rpcOwners;
      },
      plugins: { pluginRpcMethods: () => s.plugins.pluginRpcMethods() },
    },
    memory: { options: { config: s.options.config } },
    observability: {
      quota: { status: () => s.quota.status(), update: (patch) => s.quota.update(patch) },
      options: { doctorReport: s.options.doctorReport, audit: s.options.audit },
      trace: {
        load: (id) => s.trace.load(id),
        read: (request) => s.trace.read(request),
      },
      kernelHealth: { report: () => s.kernelHealth.report() },
    },
    review: {
      diffReview: {
        stageFile: (p) => s.diffReview.stageFile(p),
        revertFile: (p) => s.diffReview.revertFile(p),
        stageHunk: (p) => s.diffReview.stageHunk(p),
        revertHunk: (p) => s.diffReview.revertHunk(p),
      },
      diffComments: {
        list: () => s.diffComments.list(),
        add: (p) => s.diffComments.add(p),
        remove: (p) => s.diffComments.remove(p),
      },
    },
    skills: {
      options: { config: s.options.config },
      configStore: {
        fileConfig: () => s.configStore.fileConfig(),
        update: (p) => s.configStore.update(p),
      },
    },
    surface: {
      approvalTiers: { all: () => s.approvalTiers.all() },
      agents: { list: () => s.agents.list() },
      search: { search: (query, limit) => s.search.search(query, limit) },
    },
    vault: { options: { vault: s.options.vault } },
  };
}

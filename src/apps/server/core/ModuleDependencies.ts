import type { ServerServices } from './ServerServices.ts';

/**
 * W7 module dependency views. Each view exposes only the collaborators used by
 * that domain; factories close over the view, never over ServerServices.
 * Picks point at the concrete facade to keep declarations aligned during the
 * migration without exposing unrelated collaborators to the module.
 */
export interface ThreadsModuleDependencies {
  readonly turns: Pick<
    ServerServices['turns'],
    'createThread' | 'continueThread' | 'forkThread' | 'getThread' | 'rewindThread'
    | 'runTurn' | 'steerTurn' | 'interjectTurn' | 'abortTurns'
  >;
  readonly modes: Pick<ServerServices['modes'], 'get' | 'set'>;
}

export interface ConfigModuleDependencies {
  readonly configStore: Pick<ServerServices['configStore'], 'get' | 'update'>;
  readonly modelCatalog: Pick<ServerServices['modelCatalog'], 'catalog' | 'probe'>;
  readonly sessionArchive: Pick<ServerServices['sessionArchive'], 'usage'>;
}

export interface SessionsModuleDependencies {
  readonly sessionArchive: Pick<
    ServerServices['sessionArchive'],
    'list' | 'rename' | 'delete' | 'fork' | 'setArchived' | 'setPinned' | 'reorder'
  >;
  readonly runtimeState: Pick<
    ServerServices,
    'isSessionRunning' | 'acquireSession' | 'guardSession' | 'releaseSession' | 'assignSessionWorkspace'
  >;
  readonly requireDirectory: ServerServices['requireDirectory'];
}

export interface AutomationsModuleDependencies {
  readonly store: ServerServices['options']['automations'];
  readonly turns: Pick<ServerServices['turns'], 'createThread'>;
}

export interface CheckpointsModuleDependencies {
  readonly checkpoints: Pick<ServerServices['checkpoints'], 'list' | 'create' | 'rollback'>;
}

export interface ContextStudioModuleDependencies {
  readonly contextUsage: Pick<ServerServices['contextUsage'], 'usage'>;
  readonly contextStudio: Pick<ServerServices['contextStudio'], 'snapshotOf' | 'appendHandoff' | 'clearHandoff'>;
  readonly contextCompaction: Pick<ServerServices['contextCompaction'], 'compactOf'>;
  readonly usageThreadId: ServerServices['usageThreadId'];
}

export interface DecisionModuleDependencies {
  readonly decision: Pick<ServerServices['decision'], 'sessionOf' | 'detailOf' | 'exportOf'>;
  readonly decisionSettings: Pick<ServerServices['decisionSettings'], 'configure'>;
}

export interface DeliveryModuleDependencies {
  readonly delivery: Pick<ServerServices['delivery'], 'collaboration' | 'project'>;
}

export interface CollaborationModuleDependencies {
  readonly delivery: Pick<ServerServices['delivery'], 'collaboration'>;
}

export interface FleetModuleDependencies {
  readonly fleet: Pick<ServerServices['fleet'], 'snapshotOf'>;
  readonly fleetPatch: Pick<ServerServices['fleetPatch'], 'read'>;
  readonly fleetPatchApplier: Pick<ServerServices['fleetPatchApplier'], 'apply'>;
  readonly fleetControl: Pick<ServerServices['fleetControl'], 'cancel'>;
  readonly sessionTraceExists: ServerServices['sessionTraceExists'];
}

export interface GovernanceModuleDependencies {
  readonly options: Pick<ServerServices['options'], 'entitlements'>;
  readonly configStore: Pick<ServerServices['configStore'], 'workspace'>;
}

export interface GraphsModuleDependencies {
  readonly runtime: Pick<ServerServices['runtime'], 'graphStore' | 'graphPorts'>;
  readonly graphRuns: ServerServices['graphRuns'];
}

export interface ImpactModuleDependencies {
  readonly impact: Pick<ServerServices['impact'], 'analyze' | 'get' | 'list' | 'dismiss'>;
}

export interface IntrospectModuleDependencies {
  readonly rpcOwners: ServerServices['rpcOwners'];
  readonly plugins: Pick<ServerServices['plugins'], 'pluginRpcMethods'>;
}

export interface MemoryModuleDependencies {
  readonly options: Pick<ServerServices['options'], 'config'>;
}

export interface ObservabilityModuleDependencies {
  readonly quota: Pick<ServerServices['quota'], 'status' | 'update'>;
  readonly options: Pick<ServerServices['options'], 'doctorReport' | 'audit'>;
  readonly trace: Pick<ServerServices['trace'], 'load' | 'read'>;
  readonly kernelHealth: Pick<ServerServices['kernelHealth'], 'report'>;
}

export interface OperationsModuleDependencies {
  readonly operations: Pick<ServerServices['operations'], 'start' | 'get' | 'list' | 'cancel' | 'retry' | 'events'>;
}

export interface PluginsModuleDependencies {
  readonly registry: ServerServices['options']['registry'];
  readonly plugins: Pick<ServerServices['plugins'], 'ensure' | 'reloadInstalled' | 'applyProfile' | 'remove'>;
  readonly pluginManager: ServerServices['pluginManager'];
  readonly pluginsDir: ServerServices['pluginsDir'];
  readonly displayConfig: ServerServices['displayConfig'];
  readonly awaitPlugins: ServerServices['awaitPlugins'];
}

export interface ProofModuleDependencies {
  readonly proof: Pick<ServerServices['proof'], 'turnsOf' | 'buildOf' | 'exportOf'>;
  readonly proofVerifier: Pick<ServerServices['proofVerifier'], 'verifyOf'>;
}

export interface ReviewModuleDependencies {
  readonly diffReview: Pick<ServerServices['diffReview'], 'stageFile' | 'revertFile' | 'stageHunk' | 'revertHunk'>;
  readonly diffComments: Pick<ServerServices['diffComments'], 'list' | 'add' | 'remove'>;
}

export interface SkillsModuleDependencies {
  readonly options: Pick<ServerServices['options'], 'config'>;
  readonly configStore: Pick<ServerServices['configStore'], 'fileConfig' | 'update'>;
}

export interface SurfaceModuleDependencies {
  readonly approvalTiers: Pick<ServerServices['approvalTiers'], 'all'>;
  readonly agents: Pick<ServerServices['agents'], 'list'>;
  readonly search: Pick<ServerServices['search'], 'search'>;
}

export interface UplinkModuleDependencies {
  readonly events: Pick<
    ServerServices['events'],
    'respondApproval' | 'respondQuestion' | 'pendingApprovalRequests' | 'pendingQuestionsSnapshot'
  >;
}

export interface VaultModuleDependencies {
  readonly options: Pick<ServerServices['options'], 'vault'>;
}

export interface WorkspaceModuleDependencies {
  readonly configStore: Pick<ServerServices['configStore'], 'workspaces' | 'addWorkspace'>;
  readonly workspaceTree: Pick<ServerServices['workspaceTree'], 'list' | 'readFile' | 'exists'>;
  readonly workspaceChanges: Pick<ServerServices['workspaceChanges'], 'list'>;
  readonly fsExplorer: Pick<ServerServices['fsExplorer'], 'browse' | 'mkdir' | 'readAttachments'>;
  readonly switchWorkspace: ServerServices['switchWorkspace'];
  readonly removeWorkspace: ServerServices['removeWorkspace'];
}

/** Type-level dependency matrix; keys also document the explicit view members. */
export interface ModuleDependencyViews {
  readonly automations: AutomationsModuleDependencies;
  readonly checkpoints: CheckpointsModuleDependencies;
  readonly collaboration: CollaborationModuleDependencies;
  readonly config: ConfigModuleDependencies;
  readonly contextStudio: ContextStudioModuleDependencies;
  readonly decision: DecisionModuleDependencies;
  readonly delivery: DeliveryModuleDependencies;
  readonly fleet: FleetModuleDependencies;
  readonly governance: GovernanceModuleDependencies;
  readonly graphs: GraphsModuleDependencies;
  readonly impact: ImpactModuleDependencies;
  readonly introspect: IntrospectModuleDependencies;
  readonly memory: MemoryModuleDependencies;
  readonly observability: ObservabilityModuleDependencies;
  readonly operations: OperationsModuleDependencies;
  readonly plugins: PluginsModuleDependencies;
  readonly proof: ProofModuleDependencies;
  readonly review: ReviewModuleDependencies;
  readonly sessions: SessionsModuleDependencies;
  readonly skills: SkillsModuleDependencies;
  readonly surface: SurfaceModuleDependencies;
  readonly threads: ThreadsModuleDependencies;
  readonly uplink: UplinkModuleDependencies;
  readonly vault: VaultModuleDependencies;
  readonly workspace: WorkspaceModuleDependencies;
}

type ModuleName = keyof ModuleDependencyViews;
type ModuleDependencyDescriptor<Name extends ModuleName> = {
  readonly module: Name;
  readonly capabilities: readonly (keyof ModuleDependencyViews[Name])[];
};

function descriptor<Name extends ModuleName>(
  module: Name,
  capabilities: readonly (keyof ModuleDependencyViews[Name])[],
): ModuleDependencyDescriptor<Name> {
  return Object.freeze({ module, capabilities: Object.freeze([...capabilities]) });
}

/** Machine-readable W7 dependency matrix, consumed by composition-root audits and tests. */
export const MODULE_DEPENDENCIES: { readonly [Name in ModuleName]: ModuleDependencyDescriptor<Name> } = {
  automations: descriptor('automations', ['store', 'turns']),
  checkpoints: descriptor('checkpoints', ['checkpoints']),
  collaboration: descriptor('collaboration', ['delivery']),
  config: descriptor('config', ['configStore', 'modelCatalog', 'sessionArchive']),
  contextStudio: descriptor('contextStudio', ['contextUsage', 'contextStudio', 'contextCompaction', 'usageThreadId']),
  decision: descriptor('decision', ['decision', 'decisionSettings']),
  delivery: descriptor('delivery', ['delivery']),
  fleet: descriptor('fleet', ['fleet', 'fleetPatch', 'fleetPatchApplier', 'fleetControl', 'sessionTraceExists']),
  governance: descriptor('governance', ['options', 'configStore']),
  graphs: descriptor('graphs', ['runtime', 'graphRuns']),
  impact: descriptor('impact', ['impact']),
  introspect: descriptor('introspect', ['rpcOwners', 'plugins']),
  memory: descriptor('memory', ['options']),
  observability: descriptor('observability', ['quota', 'options', 'trace', 'kernelHealth']),
  operations: descriptor('operations', ['operations']),
  plugins: descriptor('plugins', ['registry', 'plugins', 'pluginManager', 'pluginsDir', 'displayConfig', 'awaitPlugins']),
  proof: descriptor('proof', ['proof', 'proofVerifier']),
  review: descriptor('review', ['diffReview', 'diffComments']),
  sessions: descriptor('sessions', ['sessionArchive', 'runtimeState', 'requireDirectory']),
  skills: descriptor('skills', ['options', 'configStore']),
  surface: descriptor('surface', ['approvalTiers', 'agents', 'search']),
  threads: descriptor('threads', ['turns', 'modes']),
  uplink: descriptor('uplink', ['events']),
  vault: descriptor('vault', ['options']),
  workspace: descriptor('workspace', ['configStore', 'workspaceTree', 'workspaceChanges', 'fsExplorer', 'switchWorkspace', 'removeWorkspace']),
};

/**
 * Metadata-only placeholders used by legacy convenience constructors and
 * parity/generation snapshots. They are never supplied by AppServer; real
 * runtime assembly always uses ModuleViews with concrete narrow adapters.
 */
export function unresolvedModuleDependencies<Name extends ModuleName>(): ModuleDependencyViews[Name] {
  const placeholder: unknown = new Proxy(function placeholder() {}, {
    get: (_target, property) => property === 'then' ? undefined : placeholder,
    apply: () => placeholder,
    construct: () => placeholder as object,
  });
  return placeholder as ModuleDependencyViews[Name];
}

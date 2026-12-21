import type { ServerServices } from './ServerServices.ts';
import type { ModuleDependencyViews } from './ModuleDependencies.ts';

type CoreViews = Pick<ModuleDependencyViews,
  'automations' | 'checkpoints' | 'collaboration' | 'config' | 'contextStudio' | 'decision' | 'delivery'
  | 'fleet' | 'graphs' | 'impact' | 'operations' | 'proof' | 'sessions' | 'threads' | 'uplink'
>;

/** Session/workbench dependency adapters; method arrows preserve service receivers. */
export function createCoreModuleViews(services: ServerServices): CoreViews {
  const s = services;
  return {
    automations: { store: s.options.automations, turns: { createThread: (p) => s.turns.createThread(p) } },
    checkpoints: {
      checkpoints: {
        list: (p) => s.checkpoints.list(p), create: (p) => s.checkpoints.create(p),
        rollback: (p) => s.checkpoints.rollback(p),
      },
    },
    collaboration: { delivery: { collaboration: (repo) => s.delivery.collaboration(repo) } },
    config: {
      configStore: { get: () => s.configStore.get(), update: (p) => s.configStore.update(p) },
      modelCatalog: { catalog: () => s.modelCatalog.catalog(), probe: (p) => s.modelCatalog.probe(p) },
      sessionArchive: { usage: () => s.sessionArchive.usage() },
    },
    contextStudio: {
      contextUsage: { usage: (id) => s.contextUsage.usage(id) },
      contextStudio: {
        snapshotOf: (id) => s.contextStudio.snapshotOf(id),
        appendHandoff: (text, tags) => s.contextStudio.appendHandoff(text, tags),
        clearHandoff: () => s.contextStudio.clearHandoff(),
      },
      contextCompaction: { compactOf: (id) => s.contextCompaction.compactOf(id) },
      usageThreadId: (id) => s.usageThreadId(id),
    },
    decision: {
      decision: {
        sessionOf: (id) => s.decision.sessionOf(id),
        detailOf: (id, recordId) => s.decision.detailOf(id, recordId),
        exportOf: (id) => s.decision.exportOf(id),
      },
      decisionSettings: {
        configure: (enabled, principal) => s.decisionSettings.configure(enabled, principal),
      },
    },
    delivery: {
      delivery: {
        collaboration: (repo) => s.delivery.collaboration(repo),
        project: (repo) => s.delivery.project(repo),
      },
    },
    fleet: {
      fleet: { snapshotOf: (id, exists) => s.fleet.snapshotOf(id, exists) },
      fleetPatch: { read: (path) => s.fleetPatch.read(path) },
      fleetPatchApplier: { apply: (path, confirm) => s.fleetPatchApplier.apply(path, confirm) },
      fleetControl: { cancel: (callId) => s.fleetControl.cancel(callId) },
      sessionTraceExists: (id) => s.sessionTraceExists(id),
    },
    graphs: {
      runtime: {
        graphStore: () => s.runtime.graphStore(),
        graphPorts: () => s.runtime.graphPorts(),
      },
      graphRuns: s.graphRuns,
    },
    impact: {
      impact: {
        analyze: (p) => s.impact.analyze(p), get: (p) => s.impact.get(p),
        list: (p) => s.impact.list(p), dismiss: (p) => s.impact.dismiss(p),
      },
    },
    operations: {
      operations: {
        start: (p, context) => s.operations.start(p, context),
        get: (id) => s.operations.get(id),
        list: (p) => s.operations.list(p),
        cancel: (id, version, context) => s.operations.cancel(id, version, context),
        retry: (id, context) => s.operations.retry(id, context),
        events: (id, p) => s.operations.events(id, p),
      },
    },
    proof: {
      proof: {
        turnsOf: (id) => s.proof.turnsOf(id),
        buildOf: (id, index) => s.proof.buildOf(id, index),
        exportOf: (id, index) => s.proof.exportOf(id, index),
      },
      proofVerifier: { verifyOf: (bundle) => s.proofVerifier.verifyOf(bundle) },
    },
    sessions: {
      sessionArchive: {
        list: (archived, workspace, mock) => s.sessionArchive.list(archived, workspace, mock),
        rename: (id, title) => s.sessionArchive.rename(id, title),
        delete: (id) => s.sessionArchive.delete(id),
        fork: (id) => s.sessionArchive.fork(id),
        setArchived: (id, value) => s.sessionArchive.setArchived(id, value),
        setPinned: (id, value) => s.sessionArchive.setPinned(id, value),
        reorder: (ids) => s.sessionArchive.reorder(ids),
      },
      runtimeState: {
        isSessionRunning: (id) => s.isSessionRunning(id),
        acquireSession: (id) => s.acquireSession(id),
        guardSession: (id) => s.guardSession(id),
        releaseSession: (id) => s.releaseSession(id),
        assignSessionWorkspace: (id, workspace) => s.assignSessionWorkspace(id, workspace),
      },
      requireDirectory: (raw) => s.requireDirectory(raw),
    },
    threads: {
      turns: {
        createThread: (p) => s.turns.createThread(p),
        continueThread: (p) => s.turns.continueThread(p),
        forkThread: (p) => s.turns.forkThread(p),
        getThread: (p) => s.turns.getThread(p),
        rewindThread: (p) => s.turns.rewindThread(p),
        runTurn: (p) => s.turns.runTurn(p),
        steerTurn: (p) => s.turns.steerTurn(p),
        interjectTurn: (p) => s.turns.interjectTurn(p),
        abortTurns: (p) => s.turns.abortTurns(p),
      },
      modes: { get: (id) => s.modes.get(id), set: (id, patch) => s.modes.set(id, patch) },
    },
    uplink: {
      events: {
        respondApproval: (p) => s.events.respondApproval(p),
        respondQuestion: (p) => s.events.respondQuestion(p),
        pendingApprovalRequests: () => s.events.pendingApprovalRequests(),
        pendingQuestionsSnapshot: () => s.events.pendingQuestionsSnapshot(),
      },
    },
  };
}

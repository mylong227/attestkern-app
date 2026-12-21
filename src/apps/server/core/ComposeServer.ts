import { registerModules, type RegistrationOnlyModule, type RpcHandler } from './ServerModule.ts';
import type { AppServerOptions } from './AppServerState.ts';
import type { ServerServices } from './ServerServices.ts';
import type { ModuleDependencyViews } from './ModuleDependencies.ts';
import { ModuleViews } from './ModuleViews.ts';
import { RpcProtocolGuard } from './RpcProtocolGuard.ts';
import { automationsModuleFor } from '../modules/AutomationsModule.ts';
import { checkpointsModuleFor } from '../modules/CheckpointsModule.ts';
import { collaborationModuleFor } from '../modules/CollaborationModule.ts';
import { configModuleFor } from '../modules/ConfigModule.ts';
import { contextStudioModuleFor } from '../modules/ContextStudioModule.ts';
import { decisionModuleFor } from '../modules/DecisionModule.ts';
import { deliveryModuleFor } from '../modules/DeliveryModule.ts';
import { fleetModuleFor } from '../modules/FleetModule.ts';
import { governanceModuleFor } from '../modules/GovernanceModule.ts';
import { graphsModuleFor } from '../modules/GraphsModule.ts';
import { impactModuleFor } from '../modules/ImpactModule.ts';
import { introspectModuleFor } from '../modules/IntrospectModule.ts';
import { memoryModuleFor } from '../modules/MemoryModule.ts';
import { observabilityModuleFor } from '../modules/ObservabilityModule.ts';
import { operationsModuleFor } from '../modules/OperationsModule.ts';
import { pluginsModuleFor } from '../modules/PluginsModule.ts';
import { proofModuleFor } from '../modules/ProofModule.ts';
import { reviewModuleFor } from '../modules/ReviewModule.ts';
import { sessionsModuleFor } from '../modules/SessionsModule.ts';
import { skillsModuleFor } from '../modules/SkillsModule.ts';
import { surfaceModuleFor } from '../modules/SurfaceModule.ts';
import { threadsModuleFor } from '../modules/ThreadsModule.ts';
import { uplinkModuleFor } from '../modules/UplinkModule.ts';
import { vaultModuleFor } from '../modules/VaultModule.ts';
import { workspaceModuleFor } from '../modules/WorkspaceModule.ts';

/** Compose built-in factories in their preserved registration order. */
export function buildCoreModules(views: ModuleDependencyViews): readonly RegistrationOnlyModule[] {
  return [
    deliveryModuleFor(views.delivery),
    threadsModuleFor(views.threads),
    uplinkModuleFor(views.uplink),
    configModuleFor(views.config),
    skillsModuleFor(views.skills),
    automationsModuleFor(views.automations),
    workspaceModuleFor(views.workspace),
    sessionsModuleFor(views.sessions),
    surfaceModuleFor(views.surface),
    pluginsModuleFor(views.plugins),
    graphsModuleFor(views.graphs),
    memoryModuleFor(views.memory),
    checkpointsModuleFor(views.checkpoints),
    fleetModuleFor(views.fleet),
    contextStudioModuleFor(views.contextStudio),
    proofModuleFor(views.proof),
    decisionModuleFor(views.decision),
    reviewModuleFor(views.review),
    observabilityModuleFor(views.observability),
    vaultModuleFor(views.vault),
    governanceModuleFor(views.governance),
    introspectModuleFor(views.introspect),
    impactModuleFor(views.impact),
    operationsModuleFor(views.operations),
    collaborationModuleFor(views.collaboration),
  ];
}

/**
 * Sole composition root: construct every built-in module from its narrow
 * dependency view, then register built-ins and embedder modules in order.
 */
export function composeServer(
  services: ServerServices,
  options: AppServerOptions,
): { handlers: Map<string, RpcHandler>; owners: Map<string, string> } {
  const views = new ModuleViews(services).values;
  const protocol = new RpcProtocolGuard();
  return registerModules([...buildCoreModules(views), ...(options.modules ?? [])], options, {
    notificationAllowed: (method, params) => protocol.notification(method, params),
  });
}

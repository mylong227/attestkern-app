import { deliveryModule } from './DeliveryModule.ts';
import type { RegistrationOnlyModule } from '../core/ServerModule.ts';
import { automationsModule } from './AutomationsModule.ts';
import { checkpointsModule } from './CheckpointsModule.ts';
import { collaborationModule } from './CollaborationModule.ts';
import { configModule } from './ConfigModule.ts';
import { contextStudioModule } from './ContextStudioModule.ts';
import { fleetModule } from './FleetModule.ts';
import { impactModule } from './ImpactModule.ts';
import { operationsModule } from './OperationsModule.ts';
import { proofModule } from './ProofModule.ts';
import { decisionModule } from './DecisionModule.ts';
import { governanceModule } from './GovernanceModule.ts';
import { introspectModule } from './IntrospectModule.ts';
import { graphsModule } from './GraphsModule.ts';
import { memoryModule } from './MemoryModule.ts';
import { observabilityModule } from './ObservabilityModule.ts';
import { pluginsModule } from './PluginsModule.ts';
import { reviewModule } from './ReviewModule.ts';
import { sessionsModule } from './SessionsModule.ts';
import { skillsModule } from './SkillsModule.ts';
import { surfaceModule } from './SurfaceModule.ts';
import { threadsModule } from './ThreadsModule.ts';
import { uplinkModule } from './UplinkModule.ts';
import { vaultModule } from './VaultModule.ts';
import { workspaceModule } from './WorkspaceModule.ts';

/**
 * AppServer 内置模块清单 —— 143 个 RPC 方法（23 个域模块）的**唯一**注册出处（parity 快照测试钉住）。
 *
 * 内置模块的窄依赖视图由 composeServer 组装并传入；本目录仅声明模块工厂。
 * 加新能力 = 在本目录新建一个模块文件（或往同域模块里加 `ctx.rpc`），再在此登记一行。
 * 嵌入方经 `createAttestKernel({ modules })` / `new AppServer({ modules })` 追加的模块
 * 与本表同权注册；任何同名冲突在启动期抛错（fail-closed，见 registerModules）。
 */
export function coreModules(): readonly RegistrationOnlyModule[] {
  // Metadata inventory for parity/generation scripts. AppServer assembly goes
  // through composeServer(), which supplies the real narrow dependency views.
  return [
    deliveryModule(),
    threadsModule(),
    uplinkModule(),
    configModule(),
    skillsModule(),
    automationsModule(),
    workspaceModule(),
    sessionsModule(),
    surfaceModule(),
    pluginsModule(),
    graphsModule(),
    memoryModule(),
    checkpointsModule(),
    fleetModule(),
    contextStudioModule(),
    proofModule(),
    decisionModule(),
    reviewModule(),
    observabilityModule(),
    vaultModule(),
    governanceModule(),
    introspectModule(),
    impactModule(),
    operationsModule(),
    collaborationModule(),
  ];
}

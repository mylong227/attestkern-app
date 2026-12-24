import { COLLAB_OP } from '../Vocabulary.ts';
import type { DeliveryCheck } from '../delivery/DeliveryCheck.ts';
import type { TaskDependencyKind } from '../Vocabulary.ts';

/** Fields sent by every member client action; retained as explicit compatibility envelope fields. */
interface CollaborationCommandEnvelope {
  readonly version?: number;
  /** Scoped RPC spelling of `version` (state aggregate). */
  readonly expectedVersion?: number;
  readonly orderVersion?: number;
  readonly id?: string;
  readonly snapshot?: string;
  readonly repo?: string;
}

/** Task specification accepted by collaboration planning; lifecycle fields are server owned. */
interface CollaborationTaskCommandInput {
  readonly id: string;
  readonly repositoryId: string;
  readonly title: string;
  readonly prompt: string;
  readonly acceptance: readonly string[];
  readonly dependencies?: readonly { readonly taskId: string; readonly kind: TaskDependencyKind }[];
  readonly contract?: string;
  readonly budgetMicros?: number;
}

interface CollaborationDirectoryCommandInput {
  readonly repositoryId: string;
  readonly read: readonly string[];
  readonly write: readonly string[];
}

type Envelope = CollaborationCommandEnvelope;

/**
 * Strict, discriminated collaboration commands. The scoped RPC method selects
 * the union member; `op` is the server's internal semantic code and is rejected
 * as a client request field. The legacy `delivery.collaboration` aggregate was
 * removed after consumers moved to the independently scoped methods.
 */
export type CollaborationCommand =
  | (Envelope & { readonly op: typeof COLLAB_OP.snapshot })
  | (Envelope & { readonly op: typeof COLLAB_OP.repository.add; readonly name: string; readonly path: string; readonly checks: readonly DeliveryCheck[]; readonly target?: string; readonly remoteOwner?: string; readonly remoteRepository?: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.repository.update; readonly id: string; readonly name?: string; readonly path?: string; readonly target?: string; readonly checks?: readonly DeliveryCheck[]; readonly active?: boolean; readonly remoteOwner?: string; readonly remoteRepository?: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.repository.deactivate; readonly id: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.delivery.create; readonly requestId: string; readonly goal: string; readonly acceptance: readonly string[]; readonly tasks: readonly CollaborationTaskCommandInput[]; readonly budgetMicros: number; readonly readRepositoryIds?: readonly string[]; readonly readFiles?: Readonly<Record<string, readonly string[]>>; readonly jointChecks?: readonly DeliveryCheck[]; readonly concurrency?: number; readonly dependencyPolicy?: string; readonly repairEnabled?: boolean; readonly repairRounds?: number; readonly repairBudgetMicros?: number; readonly repairWebhookChecks?: boolean; readonly repairWebhookReview?: boolean })
  | (Envelope & { readonly op: typeof COLLAB_OP.delivery.plan; readonly id: string; readonly tasks: readonly CollaborationTaskCommandInput[]; readonly acceptance?: readonly string[]; readonly orderVersion: number; readonly planVersion?: number })
  | (Envelope & { readonly op: typeof COLLAB_OP.delivery.start; readonly id: string; readonly orderVersion: number })
  | (Envelope & { readonly op: typeof COLLAB_OP.delivery.pause; readonly id: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.delivery.stop; readonly id: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.delivery.integrate; readonly id: string; readonly orderVersion: number })
  | (Envelope & { readonly op: typeof COLLAB_OP.delivery.accept; readonly id: string; readonly snapshot: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.delivery.inspect; readonly id: string; readonly taskId: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.delivery.archive; readonly id: string; readonly discard?: boolean; readonly confirmed?: boolean })
  | (Envelope & { readonly op: typeof COLLAB_OP.repair.trigger; readonly id: string; readonly evidence: string; readonly authorized?: boolean })
  | (Envelope & { readonly op: typeof COLLAB_OP.budget.configure; readonly currency?: string; readonly timeZone?: string; readonly organizationLimitMicros?: number; readonly projectLimitMicros?: number; readonly strictBudget?: boolean; readonly orderId?: string; readonly orderLimitMicros?: number; readonly reason?: string; readonly model?: string; readonly inputPrice?: number; readonly outputPrice?: number; readonly priceSource?: string; readonly effectiveAt?: string; readonly capability?: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.budget.estimate; readonly model: string; readonly inputTokens?: number; readonly outputTokens?: number; readonly calls?: number; readonly repairMicros?: number })
  | (Envelope & { readonly op: typeof COLLAB_OP.budget.reconcile; readonly id: string; readonly amountMicros: number; readonly receipt: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.organization.create; readonly name: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.organization.rename; readonly name: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.organization.transfer; readonly newOwnerId: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.organization.delete; readonly confirmed?: boolean })
  | (Envelope & { readonly op: typeof COLLAB_OP.member.invite; readonly name: string; readonly role: string; readonly repositoryIds?: readonly string[]; readonly directoryPermissions?: readonly CollaborationDirectoryCommandInput[]; readonly days?: number; readonly memberId?: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.member.revoke; readonly id: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.team.start; readonly port?: number; readonly webRoot?: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.team.stop })
  | (Envelope & { readonly op: typeof COLLAB_OP.github.connect; readonly id: string; readonly token: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.github.disconnect; readonly id: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.webhook.configure; readonly repositoryId: string; readonly secret: string; readonly repairSources?: readonly string[]; readonly autoRepair?: boolean; readonly enabled?: boolean })
  | (Envelope & { readonly op: typeof COLLAB_OP.webhook.disable; readonly repositoryId: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.pr.preview; readonly id: string; readonly repositoryId: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.pr.publish; readonly id: string; readonly snapshot: string; readonly authorizePush?: boolean; readonly authorizeCreate?: boolean; readonly ready?: boolean })
  | (Envelope & { readonly op: typeof COLLAB_OP.pr.sync; readonly id: string })
  | (Envelope & { readonly op: typeof COLLAB_OP.pr.merge; readonly id: string; readonly head: string; readonly authorized?: boolean });

/** Collaboration scoped RPC method names, all present in the generated RPC registry. */
export const COLLAB_RPC = {
  snapshot: 'collaboration.snapshot',
  repository: {
    add: 'collaboration.repository.add',
    update: 'collaboration.repository.update',
    deactivate: 'collaboration.repository.deactivate',
  },
  order: {
    create: 'collaboration.order.create',
    plan: 'collaboration.order.plan',
    start: 'collaboration.order.start',
    pause: 'collaboration.order.pause',
    stop: 'collaboration.order.stop',
    integrate: 'collaboration.order.integrate',
    accept: 'collaboration.order.accept',
    inspect: 'collaboration.order.inspect',
    archive: 'collaboration.order.archive',
  },
  repair: { trigger: 'collaboration.repair.trigger' },
  budget: {
    configure: 'collaboration.budget.configure',
    estimate: 'collaboration.budget.estimate',
    reconcile: 'collaboration.budget.reconcile',
  },
  organization: {
    create: 'collaboration.organization.create',
    rename: 'collaboration.organization.rename',
    transfer: 'collaboration.organization.transfer',
    delete: 'collaboration.organization.delete',
  },
  member: {
    invite: 'collaboration.member.invite',
    revoke: 'collaboration.member.revoke',
  },
  team: { start: 'collaboration.team.start', stop: 'collaboration.team.stop' },
  github: { connect: 'collaboration.github.connect', disconnect: 'collaboration.github.disconnect' },
  pr: {
    preview: 'collaboration.pr.preview',
    publish: 'collaboration.pr.publish',
    sync: 'collaboration.pr.sync',
    merge: 'collaboration.pr.merge',
  },
  webhook: { configure: 'collaboration.webhook.configure', disable: 'collaboration.webhook.disable' },
} as const;

/** Every published scoped collaboration method name (derived from the single method registry). */
type CollaborationRpcMethodOf<T> = {
  readonly [K in keyof T]: T[K] extends string ? T[K] : CollaborationRpcMethodOf<T[K]>;
}[keyof T];
export type CollaborationRpcMethod = CollaborationRpcMethodOf<typeof COLLAB_RPC>;

/** Semantic collaboration operation names retained for schema keys, audit facts and UI action intent. */
type CollaborationOpName =
  | 'snapshot'
  | 'repository.add' | 'repository.update' | 'repository.deactivate'
  | 'delivery.create' | 'delivery.plan' | 'delivery.start' | 'delivery.pause' | 'delivery.stop'
  | 'delivery.integrate' | 'delivery.accept' | 'delivery.inspect' | 'delivery.archive'
  | 'repair.trigger' | 'budget.configure' | 'budget.estimate' | 'budget.reconcile'
  | 'organization.create' | 'organization.rename' | 'organization.transfer' | 'organization.delete'
  | 'member.invite' | 'member.revoke' | 'team.start' | 'team.stop'
  | 'github.connect' | 'github.disconnect'
  | 'pr.preview' | 'pr.publish' | 'pr.sync' | 'pr.merge'
  | 'webhook.configure' | 'webhook.disable';

/** One scoped method, its legacy operation, and the authorization intent applied by the service. */
export interface CollaborationRpcDefinition {
  readonly method: string;
  /** Internal semantic code; never accepted as a request field on a scoped method. */
  readonly op: CollaborationOpName;
  readonly capability: 'read' | 'run' | 'approve' | 'repositories' | 'members' | 'budget' | 'publish' | 'webhooks' | 'merge';
}

const definitions: readonly CollaborationRpcDefinition[] = [
  { method: COLLAB_RPC.snapshot, op: 'snapshot', capability: 'read' },
  { method: COLLAB_RPC.repository.add, op: 'repository.add', capability: 'repositories' },
  { method: COLLAB_RPC.repository.update, op: 'repository.update', capability: 'repositories' },
  { method: COLLAB_RPC.repository.deactivate, op: 'repository.deactivate', capability: 'repositories' },
  { method: COLLAB_RPC.order.create, op: 'delivery.create', capability: 'run' },
  { method: COLLAB_RPC.order.plan, op: 'delivery.plan', capability: 'run' },
  { method: COLLAB_RPC.order.start, op: 'delivery.start', capability: 'run' },
  { method: COLLAB_RPC.order.pause, op: 'delivery.pause', capability: 'run' },
  { method: COLLAB_RPC.order.stop, op: 'delivery.stop', capability: 'run' },
  { method: COLLAB_RPC.order.integrate, op: 'delivery.integrate', capability: 'run' },
  { method: COLLAB_RPC.order.accept, op: 'delivery.accept', capability: 'approve' },
  { method: COLLAB_RPC.order.inspect, op: 'delivery.inspect', capability: 'read' },
  { method: COLLAB_RPC.order.archive, op: 'delivery.archive', capability: 'run' },
  { method: COLLAB_RPC.repair.trigger, op: 'repair.trigger', capability: 'run' },
  { method: COLLAB_RPC.budget.configure, op: 'budget.configure', capability: 'budget' },
  { method: COLLAB_RPC.budget.estimate, op: 'budget.estimate', capability: 'read' },
  { method: COLLAB_RPC.budget.reconcile, op: 'budget.reconcile', capability: 'budget' },
  { method: COLLAB_RPC.organization.create, op: 'organization.create', capability: 'members' },
  { method: COLLAB_RPC.organization.rename, op: 'organization.rename', capability: 'members' },
  { method: COLLAB_RPC.organization.transfer, op: 'organization.transfer', capability: 'members' },
  { method: COLLAB_RPC.organization.delete, op: 'organization.delete', capability: 'members' },
  { method: COLLAB_RPC.member.invite, op: 'member.invite', capability: 'members' },
  { method: COLLAB_RPC.member.revoke, op: 'member.revoke', capability: 'members' },
  { method: COLLAB_RPC.team.start, op: 'team.start', capability: 'repositories' },
  { method: COLLAB_RPC.team.stop, op: 'team.stop', capability: 'repositories' },
  { method: COLLAB_RPC.github.connect, op: 'github.connect', capability: 'repositories' },
  { method: COLLAB_RPC.github.disconnect, op: 'github.disconnect', capability: 'repositories' },
  { method: COLLAB_RPC.pr.preview, op: 'pr.preview', capability: 'publish' },
  { method: COLLAB_RPC.pr.publish, op: 'pr.publish', capability: 'publish' },
  { method: COLLAB_RPC.pr.sync, op: 'pr.sync', capability: 'read' },
  { method: COLLAB_RPC.pr.merge, op: 'pr.merge', capability: 'merge' },
  { method: COLLAB_RPC.webhook.configure, op: 'webhook.configure', capability: 'webhooks' },
  { method: COLLAB_RPC.webhook.disable, op: 'webhook.disable', capability: 'webhooks' },
];

/** Single registry for route registration, auth classification and contract-generation handoff. */
export class CollaborationRpcMethods {
  public static readonly definitions: readonly CollaborationRpcDefinition[] = definitions;

  public static all(): readonly CollaborationRpcDefinition[] { return this.definitions; }

  /** Read-only RPC allowlist: snapshot/sync persist refresh receipts, so they are intentionally excluded. */
  public static readOnly(): readonly string[] {
    return this.definitions.filter((entry) => ['delivery.inspect', 'budget.estimate'].includes(entry.op)).map((entry) => entry.method);
  }

  public static find(method: string): CollaborationRpcDefinition | undefined {
    return this.definitions.find((entry) => entry.method === method);
  }


}

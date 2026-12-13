import type { ApiTransport } from './rpcTransport.ts';
import type { DeliveryOrder } from '@attestkern/app-contracts/delivery/DeliveryOrder.ts';
import type { DeliverySnapshot } from '@attestkern/app-contracts/delivery/DeliverySnapshot.ts';
import type { CollaborationReply } from '@attestkern/app-contracts/delivery/CollaborationReply.ts';

/** Delivery protocol adapter, including scoped invalidation notifications. */
export class DeliveryApi {
  private readonly listeners = new Set<(repo: string) => void>();
  public constructor(private readonly rpc: ApiTransport) {}
  public collaborate(op: string, input: Record<string, unknown> = {}, repo?: string): Promise<CollaborationReply> { return this.rpc('delivery.collaboration', { ...input, op, ...(repo === undefined ? {} : { repo }) }); }
  public subscribe(listener: (repo: string) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  public notify(params: Record<string, unknown>): void { if (typeof params['repo'] === 'string') for (const listener of this.listeners) listener(params['repo']); }
  public list(repo?: string): Promise<DeliverySnapshot> { return this.rpc('delivery.list', repo === undefined ? {} : { repo }); }
  public get(repo: string, id: string): Promise<DeliveryOrder> { return this.rpc('delivery.get', { repo, id }); }
  public create(params: Record<string, unknown>): Promise<DeliveryOrder> { return this.rpc('delivery.create', params); }
  public propose(repo: string, id: string): Promise<DeliveryOrder> { return this.rpc('delivery.propose', { repo, id }); }
  public plan(repo: string, id: string, tasks: unknown, planVersion: number, acceptance?: string[]): Promise<DeliveryOrder> { return this.rpc('delivery.plan', { repo, id, tasks, planVersion, acceptance }); }
  public criteria(repo: string, id: string, acceptance?: string[]): Promise<string[]> { return this.rpc('delivery.criteria', { repo, id, acceptance }); }
  public applyDraft(repo: string, id: string): Promise<DeliveryOrder> { return this.rpc('delivery.applyDraft', { repo, id }); }
  public updateBase(repo: string, id: string): Promise<DeliveryOrder> { return this.rpc('delivery.updateBase', { repo, id }); }
  public start(repo: string, id: string, planVersion: number): Promise<DeliveryOrder> { return this.rpc('delivery.start', { repo, id, planVersion }); }
  public pause(repo: string, id: string): Promise<DeliveryOrder> { return this.rpc('delivery.pause', { repo, id }); }
  public stop(repo: string, id: string): Promise<DeliveryOrder> { return this.rpc('delivery.stop', { repo, id }); }
  public cancelTask(repo: string, id: string, taskId: string): Promise<DeliveryOrder> { return this.rpc('delivery.cancelTask', { repo, id, taskId }); }
  public integrate(repo: string, id: string): Promise<DeliveryOrder> { return this.rpc('delivery.integrate', { repo, id }); }
  public accept(repo: string, id: string, commit: string): Promise<DeliveryOrder> { return this.rpc('delivery.accept', { repo, id, commit }); }
  public resolveFinding(repo: string, id: string, taskId: string, findingId: string, resolution: string, reason: string): Promise<DeliveryOrder> { return this.rpc('delivery.resolveFinding', { repo, id, taskId, findingId, resolution, reason }); }
  public inspect(repo: string, id: string, taskId: string): Promise<{ workspace: string; patch: string; revision: string }> { return this.rpc('delivery.inspect', { repo, id, taskId }); }
  public archive(repo: string, id: string, discard: boolean): Promise<DeliveryOrder> { return this.rpc('delivery.archive', { repo, id, discard }); }
  public conversation(repo: string, id: string, taskId: string, attemptId: string): Promise<{ sessionId: string; events: import('../../types/models.ts').ThreadEvent[] }> { return this.rpc('delivery.conversation', { repo, id, taskId, attemptId }); }
  public log(repo: string, id: string, evidenceId: string): Promise<string> { return this.rpc('delivery.log', { repo, id, evidenceId }); }
  public report(repo: string, id: string): Promise<string> { return this.rpc('delivery.report', { repo, id }); }
}

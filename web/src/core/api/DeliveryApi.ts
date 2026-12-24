import { RPC } from '@attestkern/app-contracts';
import type { CollaborationRpcMethod, FindingResolution, RpcParamsOf } from '@attestkern/app-contracts';
import type { ApiTransport } from './RpcTransport.ts';
import type { DeliveryOrder } from '@attestkern/app-contracts/delivery/DeliveryOrder.ts';
import type { DeliverySnapshot } from '@attestkern/app-contracts/delivery/DeliverySnapshot.ts';
import type { CollaborationReply } from '@attestkern/app-contracts/delivery/CollaborationReply.ts';

/** Delivery protocol adapter, including scoped invalidation notifications. */
export class DeliveryApi {
  private readonly listeners = new Set<(repo: string) => void>();
  public constructor(private readonly rpc: ApiTransport) {}
  /** Scoped collaboration call; the method selects its strict generated payload contract. */
  public collaboration<M extends CollaborationRpcMethod>(method: M, params: RpcParamsOf[M], repo?: string): Promise<CollaborationReply> {
    const input = { ...params, ...(repo === undefined ? {} : { repo }) } as RpcParamsOf[M];
    return this.rpc(method, input) as Promise<CollaborationReply>;
  }
  public subscribe(listener: (repo: string) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  public notify(params: Record<string, unknown>): void { if (typeof params['repo'] === 'string') for (const listener of this.listeners) listener(params['repo']); }
  public list(repo?: string): Promise<DeliverySnapshot> { return this.rpc(RPC.delivery.list, repo === undefined ? {} : { repo }) as Promise<DeliverySnapshot>; }
  public get(repo: string, id: string): Promise<DeliveryOrder> { return this.rpc(RPC.delivery.get, { repo, id }) as Promise<DeliveryOrder>; }
  public create(params: RpcParamsOf[typeof RPC.delivery.create]): Promise<DeliveryOrder> { return this.rpc(RPC.delivery.create, params) as Promise<DeliveryOrder>; }
  public propose(repo: string, id: string): Promise<DeliveryOrder> { return this.rpc(RPC.delivery.propose, { repo, id }) as Promise<DeliveryOrder>; }
  public plan(repo: string, id: string, tasks: RpcParamsOf[typeof RPC.delivery.plan]['tasks'], planVersion: number, acceptance?: string[]): Promise<DeliveryOrder> { return this.rpc(RPC.delivery.plan, { repo, id, tasks, planVersion, ...(acceptance === undefined ? {} : { acceptance }) }) as Promise<DeliveryOrder>; }
  public criteria(repo: string, id: string, acceptance?: string[]): Promise<string[]> { return this.rpc(RPC.delivery.criteria, { repo, id, ...(acceptance === undefined ? {} : { acceptance }) }) as Promise<string[]>; }
  public applyDraft(repo: string, id: string): Promise<DeliveryOrder> { return this.rpc(RPC.delivery.applyDraft, { repo, id }) as Promise<DeliveryOrder>; }
  public updateBase(repo: string, id: string): Promise<DeliveryOrder> { return this.rpc(RPC.delivery.updateBase, { repo, id }) as Promise<DeliveryOrder>; }
  public start(repo: string, id: string, planVersion: number): Promise<DeliveryOrder> { return this.rpc(RPC.delivery.start, { repo, id, planVersion }) as Promise<DeliveryOrder>; }
  public pause(repo: string, id: string): Promise<DeliveryOrder> { return this.rpc(RPC.delivery.pause, { repo, id }) as Promise<DeliveryOrder>; }
  public stop(repo: string, id: string): Promise<DeliveryOrder> { return this.rpc(RPC.delivery.stop, { repo, id }) as Promise<DeliveryOrder>; }
  public cancelTask(repo: string, id: string, taskId: string): Promise<DeliveryOrder> { return this.rpc(RPC.delivery.cancelTask, { repo, id, taskId }) as Promise<DeliveryOrder>; }
  public integrate(repo: string, id: string): Promise<DeliveryOrder> { return this.rpc(RPC.delivery.integrate, { repo, id }) as Promise<DeliveryOrder>; }
  public accept(repo: string, id: string, commit: string): Promise<DeliveryOrder> { return this.rpc(RPC.delivery.accept, { repo, id, commit }) as Promise<DeliveryOrder>; }
  public resolveFinding(repo: string, id: string, taskId: string, findingId: string, resolution: FindingResolution, reason: string): Promise<DeliveryOrder> { return this.rpc(RPC.delivery.resolveFinding, { repo, id, taskId, findingId, resolution, reason }) as Promise<DeliveryOrder>; }
  public inspect(repo: string, id: string, taskId: string): Promise<{ workspace: string; patch: string; revision: string }> { return this.rpc(RPC.delivery.inspect, { repo, id, taskId }) as Promise<{ workspace: string; patch: string; revision: string }>; }
  public archive(repo: string, id: string, discard: boolean): Promise<DeliveryOrder> { return this.rpc(RPC.delivery.archive, { repo, id, discard }) as Promise<DeliveryOrder>; }
  public conversation(repo: string, id: string, taskId: string, attemptId: string): Promise<{ sessionId: string; events: import('../../types/Models.ts').ThreadEvent[] }> { return this.rpc(RPC.delivery.conversation, { repo, id, taskId, attemptId }) as Promise<{ sessionId: string; events: import('../../types/Models.ts').ThreadEvent[] }>; }
  public log(repo: string, id: string, evidenceId: string): Promise<string> { return this.rpc(RPC.delivery.log, { repo, id, evidenceId }) as Promise<string>; }
  public report(repo: string, id: string): Promise<string> { return this.rpc(RPC.delivery.report, { repo, id }) as Promise<string>; }
}

import { RPC, type OperationEventView, type OperationState, type OperationView } from '@attestkern/app-contracts';
import type { ApiTransport } from './RpcTransport.ts';
import type { RequestOptions } from '../RequestManager.ts';

export interface OperationsPage {
  readonly items: OperationView[];
  readonly nextCursor?: string;
}

export interface OperationEventPage {
  readonly operation: OperationView;
  readonly events: OperationEventView[];
  readonly nextAfter: number;
}

/** 持久化操作：启动后立即返回 ID，长任务不由单个 HTTP 请求维持。 */
export class OperationsApi {
  public constructor(private readonly rpc: ApiTransport) {}

  public startTurn(
    input: { readonly threadId?: string; readonly prompt: string; readonly images?: readonly unknown[]; readonly files?: readonly unknown[] },
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<OperationView> {
    return this.rpc(RPC.operations.start, { kind: 'turn', input: { ...input }, idempotencyKey }, options);
  }

  public get(id: string, options?: RequestOptions): Promise<OperationView> {
    return this.rpc(RPC.operations.get, { id }, options);
  }

  public list(
    params: { readonly sessionId?: string; readonly state?: OperationState; readonly limit?: number; readonly cursor?: string } = {},
    options?: RequestOptions,
  ): Promise<OperationsPage> {
    return this.rpc(RPC.operations.list, {
      ...(params.sessionId === undefined ? {} : { sessionId: params.sessionId }),
      ...(params.state === undefined ? {} : { state: params.state }),
      ...(params.limit === undefined ? {} : { limit: params.limit }),
      ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
    }, options);
  }

  public events(id: string, after: number, limit = 100, options?: RequestOptions): Promise<OperationEventPage> {
    return this.rpc(RPC.operations.events, { id, after, limit }, options);
  }

  public cancel(id: string, expectedVersion?: number, options?: RequestOptions): Promise<OperationView> {
    return this.rpc(RPC.operations.cancel, {
      id,
      ...(expectedVersion === undefined ? {} : { expectedVersion }),
    }, options);
  }

  public retry(id: string, options?: RequestOptions): Promise<OperationView> {
    return this.rpc(RPC.operations.retry, { id }, options);
  }
}

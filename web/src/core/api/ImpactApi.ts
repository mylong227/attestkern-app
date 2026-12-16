import { RPC } from '@attestkern/app-contracts';
import type {
  ImpactAnalyzeResult,
  ImpactDismissResult,
  ImpactListResult,
  ImpactReportView,
  RpcParamsOf,
} from '@attestkern/app-contracts';
import type { ApiTransport } from './RpcTransport.ts';

/** impact 域 RPC 面：调用方法名全部引用 contracts 的 `RPC.impact.*` 常量。 */
export class ImpactApi {
  public constructor(private readonly rpc: ApiTransport) {}

  public analyze(params: RpcParamsOf[typeof RPC.impact.analyze]): Promise<ImpactAnalyzeResult> {
    return this.rpc(RPC.impact.analyze, params) as Promise<ImpactAnalyzeResult>;
  }

  public get(params: RpcParamsOf[typeof RPC.impact.get]): Promise<ImpactReportView> {
    return this.rpc(RPC.impact.get, params) as Promise<ImpactReportView>;
  }

  public list(params: RpcParamsOf[typeof RPC.impact.list]): Promise<ImpactListResult> {
    return this.rpc(RPC.impact.list, params) as Promise<ImpactListResult>;
  }

  public dismiss(params: RpcParamsOf[typeof RPC.impact.dismiss]): Promise<ImpactDismissResult> {
    return this.rpc(RPC.impact.dismiss, params) as Promise<ImpactDismissResult>;
  }
}

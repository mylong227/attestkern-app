import { RPC } from '@attestkern/app-contracts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { OperationsModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';
import { AppError } from '../runtime/AppError.ts';

/** 持久化操作资源：异步意图、快照恢复、增量事件与取消/安全重试。 */
export class OperationsModule implements ServerModule {
  public readonly name = 'operations';
  public constructor(private readonly operations: OperationsModuleDependencies['operations']) {}

  public register(ctx: ServerModuleContext): void {
    const operations = this.operations;
    ctx.rpc(RPC.operations.start, (params, context) => operations.start(params, context));
    ctx.rpc(RPC.operations.get, async (params) => operations.get(requireId(params)));
    ctx.rpc(RPC.operations.list, async (params) => operations.list(params));
    ctx.rpc(RPC.operations.cancel, async (params, context) =>
      operations.cancel(requireId(params), typeof params['expectedVersion'] === 'number' ? params['expectedVersion'] : undefined, context),
    );
    ctx.rpc(RPC.operations.retry, (params, context) => operations.retry(requireId(params), context));
    ctx.rpc(RPC.operations.events, async (params) => operations.events(requireId(params), params));
  }
}

function requireId(params: Record<string, unknown>): string {
  const id = params['id'] ?? params['operationId'];
  if (typeof id !== 'string' || id.trim() === '') {
    throw AppError.validation('operation id 必填');
  }
  return id;
}

export function operationsModule(): ServerModule {
  return operationsModuleFor(unresolvedModuleDependencies<'operations'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function operationsModuleFor(deps: OperationsModuleDependencies): ServerModule {
  return new OperationsModule(deps.operations);
}

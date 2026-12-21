import type { CollaborationReply } from '../../../types/delivery/CollaborationReply.ts';
import { CollaborationRpcMethods } from '../../../../packages/contracts/src/collaboration/CollaborationRpcMethods.ts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { CollaborationModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';

/**
 * Independently scoped collaboration routes. Each method carries its own strict
 * input schema, permission check and error surface; the legacy delivery.collaboration
 * method remains a compatibility adapter in the existing DeliveryModule.
 */
export class CollaborationModule implements ServerModule {
  public readonly name = 'collaboration';
  public constructor(private readonly delivery: CollaborationModuleDependencies['delivery']) {}

  public register(ctx: ServerModuleContext): void {
    for (const definition of CollaborationRpcMethods.all()) {
      ctx.rpc(definition.method, async (params): Promise<CollaborationReply> => {
        const scope = await this.delivery.collaboration(params['repo']);
        return scope.dispatchScoped('local-owner', definition.method, params);
      });
    }
  }
}

/** Metadata-only convenience constructor for parity/generation scripts. */
export function collaborationModule(): ServerModule {
  return collaborationModuleFor(unresolvedModuleDependencies<'collaboration'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function collaborationModuleFor(deps: CollaborationModuleDependencies): ServerModule {
  return new CollaborationModule(deps.delivery);
}

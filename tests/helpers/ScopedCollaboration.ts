import { CollaborationRpcMethods } from '../../packages/contracts/src/collaboration/CollaborationRpcMethods.ts';
import type { CollaborationService } from '../../src/apps/server/services/collaboration/CollaborationService.ts';
import type { CollaborationReply } from '../../src/types/delivery/CollaborationReply.ts';

/**
 * Test-only adapter from a fixture's semantic operation to its published scoped
 * RPC method. Production and HTTP surfaces never accept this aggregate envelope.
 */
export function scopedDispatch(
  service: CollaborationService,
  actor: string,
  fixture: Record<string, unknown>,
): Promise<CollaborationReply> {
  const { op, ...params } = fixture;
  const definition = typeof op === 'string'
    ? CollaborationRpcMethods.all().find((entry) => entry.op === op)
    : undefined;
  if (definition === undefined) throw new Error(`Unknown collaboration fixture operation: ${String(op)}`);
  return service.dispatchScoped(actor, definition.method, params);
}

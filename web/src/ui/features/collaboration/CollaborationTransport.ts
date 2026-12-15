import type { CollaborationReply } from '@attestkern/app-contracts/delivery/CollaborationReply.ts';
import type { CollaborationOp } from '@attestkern/app-contracts';

/** Dedicated member endpoint; no legacy serve credential or arbitrary RPC method is accepted. */
export class CollaborationTransport {
  public constructor(private readonly token: string) {}
  public async call(op: CollaborationOp, input: Record<string, unknown>): Promise<CollaborationReply> {
    const response = await fetch('/api', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.token }, body: JSON.stringify({ ...input, op }), credentials: 'omit' });
    const value: unknown = await response.json();
    if (!response.ok) throw new Error(typeof value === 'object' && value !== null && 'error' in value ? String(value.error) : 'Member request rejected');
    if (typeof value !== 'object' || value === null || !('snapshot' in value)) throw new Error('Invalid member response');
    return value as CollaborationReply;
  }
}

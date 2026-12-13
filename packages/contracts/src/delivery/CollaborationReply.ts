import type { CollaborationSnapshot } from './CollaborationSnapshot.ts';

export interface CollaborationReply {
  snapshot: CollaborationSnapshot;
  result?: unknown;
}

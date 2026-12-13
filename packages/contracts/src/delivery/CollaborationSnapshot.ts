import type { CollaborationState } from './CollaborationState.ts';

export interface CollaborationSnapshot {
  repo: string;
  projectId: string;
  actorId: string;
  model: string;
  data: CollaborationState;
  snapshots: Record<string, string>;
  connections: string[];
  teamUrl: string | null;
  actions: string[];
}

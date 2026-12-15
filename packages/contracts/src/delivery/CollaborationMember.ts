import type { CollaborationMembership } from './CollaborationMembership.ts';
import type { CollaborationRole } from '../Vocabulary.ts';

export interface CollaborationMember {
  id: string;
  name: string;
  role: CollaborationRole;
  repositoryIds: string[];
  memberships: CollaborationMembership[];
  active: boolean;
  tokenHash: string;
  expiresAt?: string;
}

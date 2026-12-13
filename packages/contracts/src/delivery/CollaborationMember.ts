import type { CollaborationMembership } from './CollaborationMembership.ts';

export interface CollaborationMember {
  id: string;
  name: string;
  role: 'owner' | 'admin' | 'developer' | 'reviewer' | 'observer' | 'budget';
  repositoryIds: string[];
  memberships: CollaborationMembership[];
  active: boolean;
  tokenHash: string;
  expiresAt?: string;
}

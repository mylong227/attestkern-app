import type { CollaborationDirectoryPermission } from './CollaborationDirectoryPermission.ts';

export interface CollaborationMembership {
  organizationId: string;
  role: 'owner' | 'admin' | 'developer' | 'reviewer' | 'observer' | 'budget';
  repositoryIds: string[];
  directories: CollaborationDirectoryPermission[];
}

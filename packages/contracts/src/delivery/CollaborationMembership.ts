import type { CollaborationDirectoryPermission } from './CollaborationDirectoryPermission.ts';
import type { CollaborationRole } from '../Vocabulary.ts';

export interface CollaborationMembership {
  organizationId: string;
  role: CollaborationRole;
  repositoryIds: string[];
  directories: CollaborationDirectoryPermission[];
}

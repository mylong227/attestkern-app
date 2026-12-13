export interface CollaborationAccount {
  id: string;
  organizationId: string;
  scope: 'organization' | 'project' | 'order' | 'task';
  ownerId: string;
  period: string;
  limitMicros: number;
  spentMicros: number;
  reservedMicros: number;
}

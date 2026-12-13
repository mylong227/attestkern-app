import type { DeliveryCheck } from './DeliveryCheck.ts';

/** A registered local repository; its identity does not depend on its display name. */
export interface CollaborationRepository {
  id: string;
  projectId: string;
  organizationId: string;
  name: string;
  path: string;
  target: string;
  checks: DeliveryCheck[];
  active: boolean;
  remote?: { owner: string; repository: string };
}

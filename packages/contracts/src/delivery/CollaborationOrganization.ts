import type { CollaborationPrice } from './CollaborationPrice.ts';

export interface CollaborationOrganization {
  id: string;
  name: string;
  ownerId: string;
  active: boolean;
  createdAt: string;
  projectIds: string[];
  repositoryIds: string[];
  settings: {
    currency: string;
    timeZone: string;
    authorCannotApprove: boolean;
    strictBudget: boolean;
    organizationLimitMicros: number;
    projectLimitMicros: number;
    projectLimits: Record<string, number>;
    prices: CollaborationPrice[];
  };
}

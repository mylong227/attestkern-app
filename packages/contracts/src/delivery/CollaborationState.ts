import type { CollaborationRepository } from './CollaborationRepository.ts';
import type { CollaborationOrder } from './CollaborationOrder.ts';
import type { CollaborationMember } from './CollaborationMember.ts';
import type { CollaborationAccount } from './CollaborationAccount.ts';
import type { CollaborationCharge } from './CollaborationCharge.ts';
import type { CollaborationPullRequest } from './CollaborationPullRequest.ts';
import type { CollaborationOrganization } from './CollaborationOrganization.ts';
import type { CollaborationPrice } from './CollaborationPrice.ts';
import type { CollaborationWebhook } from './CollaborationWebhook.ts';

/** Versioned new-mode state; the existing schema-1 delivery files remain untouched. */
export interface CollaborationState {
  schema: 3;
  version: number;
  organizations: CollaborationOrganization[];
  projectOrganizations: Record<string, string>;
  webhooks: CollaborationWebhook[];
  repositories: CollaborationRepository[];
  orders: CollaborationOrder[];
  members: CollaborationMember[];
  accounts: CollaborationAccount[];
  charges: CollaborationCharge[];
  pullRequests: CollaborationPullRequest[];
  audit: { id: string; actorId: string; action: string; target: string; time: string; detail: string }[];
  operations: { key: string; result: string; repositoryId?: string; digest?: string }[];
  settings: {
    currency: string;
    timeZone: string;
    authorCannotApprove: boolean;
    organizationLimitMicros: number;
    projectLimitMicros: number;
    projectLimits: Record<string, number>;
    prices: CollaborationPrice[];
    strictBudget: boolean;
    team: { enabled: boolean; host: string; port: number };
  };
}

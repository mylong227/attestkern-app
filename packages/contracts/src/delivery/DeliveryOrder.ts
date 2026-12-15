import type { DeliveryCheck } from './DeliveryCheck.ts';
import type { DeliveryTask } from './DeliveryTask.ts';
import type { DeliveryCandidate } from './DeliveryCandidate.ts';
import type { DeliveryPlanDraft } from './DeliveryPlanDraft.ts';
import type { TaskContract } from '../Task.ts';
import type { OrderStatus } from '../Statuses.ts';
import type { DependencyPolicy } from '../Vocabulary.ts';

export interface DeliveryOrder {
  readonly id: string;
  readonly repo: string;
  base: string;
  target?: { ref: string; commit: string };
  dependencyPolicy?: DependencyPolicy;
  readonly createdAt: string;
  readonly requestId: string;
  title: string;
  goal: string;
  acceptance: string[];
  contract?: TaskContract;
  checks: DeliveryCheck[];
  concurrency: number;
  planVersion: number;
  version: number;
  updatedAt: string;
  status: OrderStatus;
  tasks: DeliveryTask[];
  plans: { version: number; tasks: DeliveryTask[]; base?: string; acceptance?: string[] }[];
  error?: string;
  workflowRunId?: string;
  candidate?: DeliveryCandidate;
  candidateHistory?: DeliveryCandidate[];
  pendingPlan?: DeliveryPlanDraft;
  acceptedCommit?: string;
  workspacesDiscarded?: boolean;
}

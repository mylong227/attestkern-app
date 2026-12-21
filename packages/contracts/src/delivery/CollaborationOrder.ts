import type { CollaborationTask } from './CollaborationTask.ts';
import type { CollaborationReference } from './CollaborationReference.ts';
import type { CollaborationRepository } from './CollaborationRepository.ts';
import type { CollaborationDiagnosis } from './CollaborationDiagnosis.ts';
import type { DeliveryCheck } from './DeliveryCheck.ts';
import type { DeliveryEvidence } from './DeliveryEvidence.ts';
import type { DependencyPolicy, RepairSource } from '../Vocabulary.ts';
import type { OrderStatus } from '../Statuses.ts';

export interface CollaborationOrder {
  id: string;
  projectId: string;
  organizationId: string;
  requestId: string;
  /** Digest of the original create intent; absent on records created before replay validation. */
  createDigest?: string;
  version: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  goal: string;
  acceptance: string[];
  readRepositoryIds: string[];
  references: CollaborationReference[];
  repositories: CollaborationRepository[];
  baseCandidates: { repositoryId: string; commit: string }[];
  diagnoses: CollaborationDiagnosis[];
  jointChecks: DeliveryCheck[];
  jointEvidence: DeliveryEvidence[];
  jointSnapshot?: string;
  tasks: CollaborationTask[];
  taskHistory: CollaborationTask[];
  concurrency: number;
  dependencyPolicy: DependencyPolicy;
  status: OrderStatus;
  candidates: { repositoryId: string; childId: string; scope: string; commit: string; workspace: string; branch: string }[];
  candidateHistory: { snapshot: string; commits: { repositoryId: string; commit: string }[]; artifacts: CollaborationOrder['candidates']; jointEvidence: DeliveryEvidence[]; time: string }[];
  approvals: { actorId: string; snapshot: string; time: string }[];
  parentId?: string;
  repair: { enabled: boolean; maxRounds: number; rounds: number; budgetMicros: number; spentMicros: number; lastFailure: string; repeated: number; sources: RepairSource[] };
  error?: string;
}

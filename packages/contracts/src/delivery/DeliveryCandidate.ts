import type { DeliveryExecutionEnvironment } from './DeliveryExecutionEnvironment.ts';
import type { DeliveryEvidence } from './DeliveryEvidence.ts';
import type { DeliveryFinding } from './DeliveryFinding.ts';
import type { DeliveryUsage } from './DeliveryUsage.ts';

/** One integration attempt; previous attempts remain available after retry. */
export interface DeliveryCandidate {
  id?: string;
  workspace: string;
  branch: string;
  commit: string;
  evidence: DeliveryEvidence[];
  findings: DeliveryFinding[];
  environment?: DeliveryExecutionEnvironment;
  acceptance?: string[];
  planVersion?: number;
  reviewedRevision?: string;
  reviewModel?: string;
  reviewUsage?: DeliveryUsage;
  status?: 'running' | 'failed' | 'interrupted' | 'awaiting_acceptance' | 'accepted';
  startedAt?: string;
  endedAt?: string;
  error?: string;
  base?: string;
  observedHead?: string;
}

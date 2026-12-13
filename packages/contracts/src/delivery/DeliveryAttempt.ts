import type { DeliveryEvidence } from './DeliveryEvidence.ts';
import type { DeliveryFinding } from './DeliveryFinding.ts';
import type { DeliveryUsage } from './DeliveryUsage.ts';
import type { DeliveryExecutionEnvironment } from './DeliveryExecutionEnvironment.ts';

export interface DeliveryAttempt {
  readonly id: string;
  readonly sessionId: string;
  readonly startedAt: string;
  readonly model: string;
  readonly inputs: Record<string, string>;
  usage?: DeliveryUsage;
  reviewUsage?: DeliveryUsage;
  reviewModel?: string;
  environment?: DeliveryExecutionEnvironment;
  endedAt?: string;
  status: 'running' | 'ready' | 'failed' | 'canceled' | 'interrupted';
  phase: 'preparing' | 'implementing' | 'verifying' | 'reviewing' | 'finished';
  revision?: string;
  artifact?: string;
  summary?: string;
  error?: string;
  evidence: DeliveryEvidence[];
  findings: DeliveryFinding[];
  reviewRevision?: string;
}

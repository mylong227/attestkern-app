import type { FindingStatus } from '../Statuses.ts';
import type { FindingSeverity } from '../Vocabulary.ts';
export interface DeliveryFinding {
  readonly id: string;
  readonly revision: string;
  readonly severity: FindingSeverity;
  readonly path: string;
  readonly line: number;
  readonly message: string;
  readonly evidence: string;
  status: FindingStatus;
  resolution?: string;
}

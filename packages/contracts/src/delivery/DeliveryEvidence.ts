import type { DeliveryCheckEnvironment } from './DeliveryCheckEnvironment.ts';
import type { EvidenceStatus } from '../Statuses.ts';

export interface DeliveryEvidence {
  readonly id: string;
  readonly name: string;
  readonly attemptId: string;
  readonly revision: string;
  readonly command: string;
  readonly cwd: string;
  readonly node: string;
  readonly executable: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly exitCode: number | null;
  readonly status: EvidenceStatus;
  readonly reason?: string;
  readonly environment?: DeliveryCheckEnvironment;
  readonly output: string;
  readonly outputTruncated: boolean;
}

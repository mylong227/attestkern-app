import type { DeliveryCheckEnvironment } from './DeliveryCheckEnvironment.ts';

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
  readonly status: 'passed' | 'failed' | 'canceled' | 'stale' | 'timed_out' | 'skipped' | 'not_run';
  readonly reason?: string;
  readonly environment?: DeliveryCheckEnvironment;
  readonly output: string;
  readonly outputTruncated: boolean;
}

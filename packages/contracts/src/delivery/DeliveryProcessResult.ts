import type { ProcessReason } from '../Statuses.ts';
export interface DeliveryProcessResult {
  exitCode: number | null;
  canceled: boolean;
  reason: ProcessReason;
  output: string;
}

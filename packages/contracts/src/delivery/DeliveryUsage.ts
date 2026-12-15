import type { UsageStatus } from '../Statuses.ts';

export interface DeliveryUsage {
  status: UsageStatus;
  inputTokens?: number;
  outputTokens?: number;
  estimatedInputTokens?: number;
  estimatedOutputTokens?: number;
}

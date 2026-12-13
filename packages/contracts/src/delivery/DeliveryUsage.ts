export interface DeliveryUsage {
  status: 'reported' | 'estimated' | 'not_reported';
  inputTokens?: number;
  outputTokens?: number;
  estimatedInputTokens?: number;
  estimatedOutputTokens?: number;
}

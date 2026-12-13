export interface DeliveryProcessResult {
  exitCode: number | null;
  canceled: boolean;
  reason: 'completed' | 'canceled' | 'timed_out' | 'output_limit' | 'spawn_failed';
  output: string;
}

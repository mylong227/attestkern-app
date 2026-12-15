import type { SessionEvent } from '../../../../host/kernel/contracts.ts';
import type { DeliveryUsage } from '../../../../types/delivery/DeliveryUsage.ts';
import { USAGE_STATUS } from '@attestkern/app-contracts';

/** Consumes the same model usage events as the existing metrics owner. */
export class DeliveryUsageCollector {
  private constructor() {}
  public static from(events: readonly SessionEvent[]): DeliveryUsage {
    return this.aggregate(events.filter((event) => event.type === 'model').map((event) => typeof event.payload === 'object' && event.payload !== null ? (event.payload as Record<string, unknown>)['usage'] : undefined));
  }
  public static fromUsage(usage: unknown): DeliveryUsage { return this.aggregate([usage]); }

  private static aggregate(usages: readonly unknown[]): DeliveryUsage {
    const totals: { inputTokens?: number; outputTokens?: number; estimatedInputTokens?: number; estimatedOutputTokens?: number } = {};
    for (const usage of usages) {
      if (typeof usage !== 'object' || usage === null) continue;
      const data = usage as Record<string, unknown>;
      const input = data['promptTokens'] ?? data['inputTokens']; const output = data['completionTokens'] ?? data['outputTokens'];
      const inputKey = data['estimated'] === true ? 'estimatedInputTokens' : 'inputTokens';
      const outputKey = data['estimated'] === true ? 'estimatedOutputTokens' : 'outputTokens';
      if (typeof input === 'number' && Number.isFinite(input) && input >= 0) totals[inputKey] = (totals[inputKey] ?? 0) + input;
      if (typeof output === 'number' && Number.isFinite(output) && output >= 0) totals[outputKey] = (totals[outputKey] ?? 0) + output;
    }
    const status = totals.inputTokens !== undefined || totals.outputTokens !== undefined ? USAGE_STATUS.reported : totals.estimatedInputTokens !== undefined || totals.estimatedOutputTokens !== undefined ? USAGE_STATUS.estimated : USAGE_STATUS.notReported;
    return { status, ...totals };
  }
}

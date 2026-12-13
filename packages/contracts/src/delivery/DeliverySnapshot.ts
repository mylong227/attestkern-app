import type { DeliveryOrderSummary } from './DeliveryOrderSummary.ts';
import type { DeliveryAttentionItem } from './DeliveryAttentionItem.ts';
import type { DeliverySessionBinding } from './DeliverySessionBinding.ts';

export interface DeliverySnapshot {
  readonly repo: string;
  readonly sequence: number;
  readonly orders: readonly DeliveryOrderSummary[];
  readonly active: number;
  readonly attention?: readonly DeliveryAttentionItem[];
  readonly sessionBindings?: readonly DeliverySessionBinding[];
  readonly resources?: { executions: { active: number; limit: number }; checks: { active: number; limit: number } };
}

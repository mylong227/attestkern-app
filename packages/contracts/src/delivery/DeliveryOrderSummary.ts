import type { DeliveryOrder } from './DeliveryOrder.ts';

export interface DeliveryOrderSummary {
  readonly id: string;
  readonly title: string;
  readonly status: DeliveryOrder['status'];
  readonly version: number;
  readonly planVersion: number;
  readonly taskCount: number;
  readonly readyCount: number;
  readonly updatedAt: string;
}

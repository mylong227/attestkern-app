import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';

/** 只读交付订单读取结果：区分缺失、损坏与可用（分析据状态发告警）。 */
export interface ImpactDeliveryRead {
  readonly kind: 'ok' | 'missing' | 'corrupt';
  readonly orders: readonly DeliveryOrder[];
}

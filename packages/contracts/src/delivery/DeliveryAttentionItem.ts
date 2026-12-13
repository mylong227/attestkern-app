export interface DeliveryAttentionItem {
  readonly orderId: string;
  readonly taskId?: string;
  readonly title: string;
  readonly kind: 'failure' | 'review' | 'conflict' | 'interrupted';
  readonly message: string;
}

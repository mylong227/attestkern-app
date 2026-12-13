export interface DeliverySessionBinding {
  readonly orderId: string;
  readonly taskId: string;
  readonly attemptId: string;
  readonly sessionId: string;
  readonly title: string;
}

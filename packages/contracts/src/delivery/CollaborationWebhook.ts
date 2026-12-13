export interface CollaborationWebhook {
  id: string;
  repositoryId: string;
  actorId: string;
  secretHash: string;
  enabled: boolean;
  autoRepair: boolean;
  repairSources: ('checks' | 'review')[];
  createdAt: string;
  lastDeliveryId?: string;
  lastDeliveryAt?: string;
  lastResult?: string;
}

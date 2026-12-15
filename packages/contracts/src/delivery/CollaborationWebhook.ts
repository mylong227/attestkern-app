import type { WebhookRepairSource } from '../Vocabulary.ts';
export interface CollaborationWebhook {
  id: string;
  repositoryId: string;
  actorId: string;
  secretHash: string;
  enabled: boolean;
  autoRepair: boolean;
  repairSources: WebhookRepairSource[];
  createdAt: string;
  lastDeliveryId?: string;
  lastDeliveryAt?: string;
  lastResult?: string;
}

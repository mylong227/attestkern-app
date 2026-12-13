import type { DeliveryTask } from './DeliveryTask.ts';

export interface DeliveryPlanDraft {
  sourceVersion: number;
  version: number;
  createdAt: string;
  tasks: DeliveryTask[];
  acceptance: string[];
  affectedTaskIds: string[];
}

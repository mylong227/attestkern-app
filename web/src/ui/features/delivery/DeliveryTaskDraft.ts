import type { DeliveryTask } from '@attestkern/app-contracts/delivery/DeliveryTask.ts';

export type DeliveryTaskDraft = Pick<DeliveryTask, 'id' | 'title' | 'prompt' | 'acceptance' | 'dependsOn' | 'checkNames' | 'outputs'>;

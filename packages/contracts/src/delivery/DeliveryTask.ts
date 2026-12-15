import type { DeliveryAttempt } from './DeliveryAttempt.ts';
import type { TaskStatus } from '../Statuses.ts';

export interface DeliveryTask {
  readonly id: string;
  title: string;
  prompt: string;
  acceptance: string[];
  dependsOn: string[];
  checkNames: string[];
  outputs?: string[];
  status: TaskStatus;
  reason?: string;
  workspace?: string;
  branch?: string;
  attempts: DeliveryAttempt[];
}

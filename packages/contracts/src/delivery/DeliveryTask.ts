import type { DeliveryAttempt } from './DeliveryAttempt.ts';

export interface DeliveryTask {
  readonly id: string;
  title: string;
  prompt: string;
  acceptance: string[];
  dependsOn: string[];
  checkNames: string[];
  outputs?: string[];
  status: 'pending' | 'queued' | 'running' | 'blocked' | 'ready' | 'integrated' | 'failed' | 'canceled' | 'interrupted';
  reason?: string;
  workspace?: string;
  branch?: string;
  attempts: DeliveryAttempt[];
}

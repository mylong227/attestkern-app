import type { CheckEnvStatus } from '../Statuses.ts';

export interface DeliveryCheckEnvironment {
  readonly runtime: { executable: string; version: string; source: 'host' | 'command' };
  readonly packageManager: { name: string; executable?: string; version?: string; status: CheckEnvStatus };
}

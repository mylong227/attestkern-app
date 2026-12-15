import type { ChargeStatus } from '../Statuses.ts';
export interface CollaborationCharge {
  id: string;
  orderId: string;
  actorId: string;
  model: string;
  accountIds: string[];
  phase: string;
  reservedMicros: number;
  actualMicros?: number;
  status: ChargeStatus;
  price: { input: number; output: number; version: number; source: string; effectiveAt: string; currency: string; capability: 'bounded' | 'unknown' };
  revisions: { time: string; actorId: string; amountMicros: number; differenceMicros: number; receipt: string }[];
  createdAt: string;
  receipt?: string;
}

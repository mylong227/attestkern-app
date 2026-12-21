import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';

/** Options for a committed aggregate command. `intent` is a secret-free digest input. */
export interface DeliveryOrderCommandOptions {
  readonly expectedVersion?: number | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly intent?: unknown;
}

/** Last-writer-wins compatibility API stays available; all writes pass central transition validation. */
export interface DeliveryOrderStore {
  /** Project directory where evidence logs and integration scratch data live. */
  readonly directory: string;
  /** SQLite adapter publishes committed changes from its durable outbox instead of legacy direct notify. */
  readonly durableNotifications?: boolean;
  /** Register fatal storage loss handler (e.g. abort active orchestrator/integration). */
  setCompromiseHandler?: (handler: () => void) => void;
  /** Attach the transport notifier for durable post-commit delivery outbox rows. */
  bindNotifier?: (notify: (event: string, params: Record<string, unknown>) => void) => void;
  list(): DeliveryOrder[];
  sequence(): number;
  get(id: string): DeliveryOrder;
  change(id: string, change: (order: DeliveryOrder) => void): DeliveryOrder;
  /** Version-checked, optionally idempotent command. Validation happens on a draft before commit. */
  commandChange?: (id: string, change: (order: DeliveryOrder) => void, options?: DeliveryOrderCommandOptions) => DeliveryOrder;
  add(order: DeliveryOrder): DeliveryOrder;
  recover(): void;
  close(): void;
}

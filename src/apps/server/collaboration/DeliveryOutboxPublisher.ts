import { NOTIFY } from '@attestkern/app-contracts';
import type { StorageKit } from '../storage/StorageKit.ts';
import { AppError } from '../runtime/AppError.ts';

interface DeliveryOutboxRow {
  readonly seq: number;
  readonly event_type: string;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly payload_json: string;
}

/** Publishes durable delivery order notifications after commit; notification failure never rolls back state. */
export class DeliveryOutboxPublisher {
  private notifier: ((event: string, params: Record<string, unknown>) => void) | undefined;

  public constructor(
    private readonly storage: StorageKit,
    notify?: (event: string, params: Record<string, unknown>) => void,
  ) { this.notifier = notify; }

  public bind(notify: (event: string, params: Record<string, unknown>) => void): void { this.notifier = notify; }

  /** Deliver pending rows in sequence order; a failed row keeps its position for the next retry. */
  public flush(limit = 100): number {
    if (this.notifier === undefined) return 0;
    const bounded = Math.max(1, Math.min(1000, Math.floor(limit)));
    const rows = this.storage.all<Record<string, unknown>>(
      `SELECT seq,event_type,aggregate_type,aggregate_id,payload_json
       FROM outbox
       WHERE aggregate_type='delivery' AND event_type='delivery.order.changed' AND published_at IS NULL
       ORDER BY seq LIMIT ?`,
      bounded,
    );
    let published = 0;
    for (const raw of rows) {
      const row = raw as unknown as DeliveryOutboxRow;
      try {
        const payload = this.params(row);
        this.notifier(NOTIFY.delivery.changed, { ...payload, outboxSeq: Number(row.seq) });
        this.storage.run(
          'UPDATE outbox SET published_at=?, last_error=NULL WHERE seq=? AND published_at IS NULL',
          new Date().toISOString(), row.seq,
        );
        published += 1;
      } catch (error) {
        const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
        try {
          this.storage.run(
            'UPDATE outbox SET attempts=attempts+1, last_error=? WHERE seq=? AND published_at IS NULL',
            message, row.seq,
          );
        } catch {
          /* storage unavailable: the pending row remains for recovery */
        }
        break;
      }
    }
    return published;
  }

  /** Only allow the three non-secret notification coordinates through to transport. */
  private params(row: DeliveryOutboxRow): { repo: string; orderId: string; sequence: number } {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.payload_json) as unknown;
    } catch {
      throw AppError.internal('Malformed delivery outbox payload', 'none');
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw AppError.internal('Malformed delivery outbox payload', 'none');
    }
    const record = parsed as Record<string, unknown>;
    const repo = record['repo'], orderId = record['orderId'], sequence = record['sequence'];
    if (typeof repo !== 'string' || typeof orderId !== 'string' || typeof sequence !== 'number' || !Number.isSafeInteger(sequence)) {
      throw AppError.internal('Malformed delivery outbox payload', 'none');
    }
    return { repo, orderId, sequence };
  }
}

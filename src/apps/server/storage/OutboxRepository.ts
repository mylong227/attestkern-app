import type { StorageKit } from './StorageKit.ts';

export interface OutboxEvent {
  readonly seq: number;
  readonly eventType: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt: string;
  readonly attempts: number;
  readonly lastError?: string;
}

/** 事务 outbox：业务事务只追加事件，发布器异步标记完成。 */
export class OutboxRepository {
  public constructor(private readonly storage: StorageKit) {}

  public enqueue(input: {
    readonly eventType: string;
    readonly aggregateType: string;
    readonly aggregateId: string;
    readonly payload: Record<string, unknown>;
  }): number {
    const result = this.storage.run(
      `INSERT INTO outbox(event_type,aggregate_type,aggregate_id,payload_json,created_at)
       VALUES(?,?,?,?,?)`,
      input.eventType,
      input.aggregateType,
      input.aggregateId,
      JSON.stringify(input.payload),
      new Date().toISOString(),
    );
    return Number(result.lastInsertRowid);
  }

  public pending(limit = 100): OutboxEvent[] {
    return this.storage.all<{
      seq: number;
      event_type: string;
      aggregate_type: string;
      aggregate_id: string;
      payload_json: string;
      created_at: string;
      attempts: number;
      last_error: string | null;
    }>(
      `SELECT seq,event_type,aggregate_type,aggregate_id,payload_json,created_at,attempts,last_error
       FROM outbox WHERE published_at IS NULL ORDER BY seq LIMIT ?`,
      Math.max(1, Math.min(1000, Math.floor(limit))),
    ).map((row) => ({
      seq: Number(row.seq),
      eventType: row.event_type,
      aggregateType: row.aggregate_type,
      aggregateId: row.aggregate_id,
      payload: JSON.parse(row.payload_json) as Record<string, unknown>,
      createdAt: row.created_at,
      attempts: Number(row.attempts),
      ...(row.last_error === null ? {} : { lastError: row.last_error }),
    }));
  }

  public markPublished(seq: number): void {
    this.storage.run(
      'UPDATE outbox SET published_at=?, last_error=NULL WHERE seq=? AND published_at IS NULL',
      new Date().toISOString(),
      seq,
    );
  }

  public markFailed(seq: number, error: string): void {
    this.storage.run(
      `UPDATE outbox SET attempts=attempts+1, last_error=? WHERE seq=? AND published_at IS NULL`,
      error.slice(0, 2000),
      seq,
    );
  }
}

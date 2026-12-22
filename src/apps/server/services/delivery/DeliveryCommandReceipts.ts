import { AppError } from '../../runtime/AppError.ts';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import { DeliveryStoredState } from './DeliveryStoredState.ts';

/** A durable replay record is evidence of one validated order snapshot. */
export interface DeliveryCommandReceipt {
  readonly id: string;
  readonly key: string;
  readonly digest: string;
  readonly response: DeliveryOrder;
}

/** Validate persisted command receipts before they can authorize a replay result. */
export class DeliveryCommandReceipts {
  private constructor() {}

  /** Parse the legacy receipt array; every record (including entries for other orders) must be valid. */
  public static parseLegacy(raw: unknown): DeliveryCommandReceipt[] {
    if (!Array.isArray(raw)) throw this.corrupt();
    return raw.map((item) => this.legacyRecord(item));
  }

  /** Validate one SQLite replay row and return an isolated snapshot only when its digest matches. */
  public static replayed(orderId: string, requestDigest: string, rawJson: string): DeliveryOrder {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson) as unknown;
    } catch {
      throw this.corrupt();
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw this.corrupt();
    const record = parsed as Record<string, unknown>;
    const digest = this.digest(record['digest']);
    const response = this.response(orderId, record['response']);
    if (digest !== requestDigest) throw AppError.conflict('幂等键已用于不同的交付命令');
    return response;
  }

  private static legacyRecord(raw: unknown): DeliveryCommandReceipt {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw this.corrupt();
    const record = raw as Record<string, unknown>;
    const id = record['id'];
    const key = record['key'];
    if (typeof id !== 'string' || id === '' || id.length > 100) throw this.corrupt();
    if (typeof key !== 'string' || key === '' || key.length > 128 || key.includes('\0')) throw this.corrupt();
    const digest = this.digest(record['digest']);
    const response = this.response(id, record['response']);
    return { id, key, digest, response };
  }

  private static digest(raw: unknown): string {
    if (typeof raw !== 'string' || !/^[a-f0-9]{64}$/u.test(raw)) throw this.corrupt();
    return raw;
  }

  private static response(orderId: string, raw: unknown): DeliveryOrder {
    try {
      const parsed = DeliveryStoredState.parse({ schema: 1, sequence: 0, orders: [raw] });
      const order = parsed.orders[0];
      if (order === undefined || order.id !== orderId) throw this.corrupt();
      return structuredClone(order);
    } catch {
      throw this.corrupt();
    }
  }

  private static corrupt(): AppError {
    return AppError.internal('Malformed delivery command receipts', 'none');
  }
}

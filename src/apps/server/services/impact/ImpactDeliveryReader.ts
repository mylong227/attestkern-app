import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import { DeliveryStoredState } from '../delivery/DeliveryStoredState.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../DigestAlgorithm.ts';

/**
 * 只读交付订单读取：按交付中心的目录键直接读 `orders.json` 并严格解析，
 * 不构造 DeliveryRepository（避免 recover/写盘/锁），损坏时返回空表并标记。
 */
export class ImpactDeliveryReader {
  public static read(deliveriesDirectory: string, repoRoot: string): { orders: DeliveryOrder[]; corrupt: boolean } {
    const key = createHash(DIGEST_ALGORITHM.sha256)
      .update(process.platform === 'win32' ? repoRoot.toLowerCase() : repoRoot)
      .digest(DIGEST_ENCODING.hex)
      .slice(0, 24);
    const file = join(deliveriesDirectory, key, 'orders.json');
    if (!existsSync(file)) return { orders: [], corrupt: false };
    try {
      const parsed = DeliveryStoredState.parse(JSON.parse(readFileSync(file, 'utf8')) as unknown);
      return { orders: parsed.orders, corrupt: false };
    } catch {
      return { orders: [], corrupt: true };
    }
  }
}

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DeliveryStoredState } from '../delivery/DeliveryStoredState.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../DigestAlgorithm.ts';
import type { ImpactDeliveryRead } from './ImpactDeliveryRead.ts';

/**
 * 只读交付订单读取：按交付中心的目录键直接读 `orders.json` 并严格解析，
 * 不构造 DeliveryRepository（避免 recover/写盘/锁）；缺失/损坏分别标记，不写入任何文件。
 */
export class ImpactDeliveryReader {
  public static read(deliveriesDirectory: string, repoRoot: string): ImpactDeliveryRead {
    const file = join(deliveriesDirectory, this.keyOf(repoRoot), 'orders.json');
    if (!existsSync(file)) return { kind: 'missing', orders: [] };
    try {
      const parsed = DeliveryStoredState.parse(JSON.parse(readFileSync(file, 'utf8')) as unknown);
      return { kind: 'ok', orders: parsed.orders };
    } catch {
      return { kind: 'corrupt', orders: [] };
    }
  }

  /** 当前项目订单账本之外是否存在指定订单（跨项目绑定校验，只读扫描）。 */
  public static findInOtherProject(deliveriesDirectory: string, repoRoot: string, orderId: string): boolean {
    const currentKey = this.keyOf(repoRoot);
    let names: string[];
    try {
      names = readdirSync(deliveriesDirectory);
    } catch {
      return false;
    }
    for (const name of names) {
      if (name === currentKey) continue;
      const file = join(deliveriesDirectory, name, 'orders.json');
      if (!existsSync(file)) continue;
      try {
        const parsed = DeliveryStoredState.parse(JSON.parse(readFileSync(file, 'utf8')) as unknown);
        if (parsed.orders.some((order) => order.id === orderId)) return true;
      } catch {
        /* 其他项目账本损坏不阻断当前项目判定 */
      }
    }
    return false;
  }

  private static keyOf(repoRoot: string): string {
    return createHash(DIGEST_ALGORITHM.sha256)
      .update(process.platform === 'win32' ? repoRoot.toLowerCase() : repoRoot)
      .digest(DIGEST_ENCODING.hex)
      .slice(0, 24);
  }
}

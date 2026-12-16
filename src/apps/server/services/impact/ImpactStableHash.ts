/** 稳定短哈希（finding id 派生，不用于安全校验）。 */
export class ImpactStableHash {
  public static of(value: string): string {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }
}

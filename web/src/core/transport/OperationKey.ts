/**
 * 幂等键登记（W9）：为同一逻辑待提交内容复用同一个 `operations.start` 幂等键。
 *
 * 只在浏览器可用时写入 localStorage，且**不保存 prompt/附件/凭据**——只保存作用域、
 * 内容指纹（不可逆摘要）、随机幂等键、可选 operationId 与时间。条目有 TTL 与数量上限。
 * 网络结果未知时，用户重发相同内容会命中同一键，服务端因此返回原操作而不是重复执行。
 * 一旦观察到操作终态即释放；同一内容的下一回合因此会获得新键。
 */
export interface PendingOperationRecord {
  readonly scope: string;
  readonly fingerprint: string;
  readonly key: string;
  readonly createdAt: number;
  readonly operationId?: string;
}

/** 本地幂等键保管：有界、带 TTL、不落原文。 */
export class OperationKey {
  private static readonly STORAGE_KEY = 'attestkern.pending-operations.v1';
  private static readonly TTL_MS = 24 * 60 * 60 * 1000;
  private static readonly MAX_ENTRIES = 32;
  private static readonly memory = new Map<string, PendingOperationRecord>();
  private static loaded = false;

  /**
   * 生成新的随机幂等键（保留旧调用面；W9 提交路径请用 {@link reserve}）。
   * @param scope 业务作用域（不含秘密）
   * @param seed 可选唯一后缀
   * @returns 不超过 128 字符的键
   */
  public static create(scope: string, seed?: string): string {
    const suffix = seed ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    return `${scope.slice(0, 96)}:${suffix}`.slice(0, 128);
  }

  /**
   * 内容指纹：稳定序列化（对象键排序）后做 64 位 FNV-1a 风格摘要，只用于判断同一提交内容。
   * 不写原文，避免提示词或附件进入浏览器持久化。
   * @param input 提交内容（prompt/images/files）
   * @returns 16 位十六进制摘要
   */
  public static fingerprintOf(input: unknown): string {
    const canonical = (value: unknown, seen: Set<unknown>): string => {
      if (value === null) return 'null';
      const kind = typeof value;
      if (kind === 'string' || kind === 'number' || kind === 'boolean') return JSON.stringify(value);
      if (kind === 'undefined') return 'undefined';
      if (kind !== 'object') return JSON.stringify(String(value));
      if (seen.has(value)) return '[cycle]';
      seen.add(value);
      if (Array.isArray(value)) return `[${value.map((entry) => canonical(entry, seen)).join(',')}]`;
      const record = value as Record<string, unknown>;
      return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined)
        .map((key) => `${JSON.stringify(key)}:${canonical(record[key], seen)}`).join(',')}}`;
    };
    const text = canonical(input, new Set<unknown>());
    let a = 0x811c9dc5;
    let b = 0x9e3779b9;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      a = Math.imul(a ^ code, 0x01000193) >>> 0;
      b = Math.imul(b ^ code, 0x85ebca6b) >>> 0;
      b = ((b << 13) | (b >>> 19)) >>> 0;
    }
    return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
  }

  /**
   * 为一次逻辑提交取得幂等键：相同 scope + 内容指纹且仍在 TTL 内的未决条目直接复用。
   * 调用方必须先修好 scope 再提交（例如 `turn:<threadId>`）；不同内容必定得到不同键。
   * @param scope 作用域（线程 id 等非秘密标识）
   * @param fingerprint {@link fingerprintOf} 的结果
   * @param now 时钟（测试可注入）
   * @returns 幂等键与是否复用
   */
  public static reserve(scope: string, fingerprint: string, now = Date.now()): { readonly key: string; readonly reused: boolean } {
    OperationKey.load();
    OperationKey.prune(now);
    // localStorage 在同一原点跨标签页共享：把别页新增的未决条目读进来再判断，避免双击/双标签重复提交。
    OperationKey.reload();
    const existing = OperationKey.memory.get(`${scope}:${fingerprint}`)
      ?? [...OperationKey.memory.values()].find((record) => record.scope === scope && record.fingerprint === fingerprint);
    if (existing !== undefined) return { key: existing.key, reused: true };
    const key = OperationKey.create(scope, `${now.toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
    OperationKey.memory.set(key, { scope, fingerprint, key, createdAt: now });
    OperationKey.trim();
    OperationKey.persist();
    return { key, reused: false };
  }

  /**
   * 记录已受理的操作 ID（start 回执到达后立即调用），使刷新后的恢复可定位该操作。
   * @param key 幂等键
   * @param operationId 服务端操作 ID
   */
  public static bind(key: string, operationId: string): void {
    OperationKey.load();
    const record = OperationKey.memory.get(key);
    if (record === undefined) return;
    OperationKey.memory.set(key, { ...record, operationId });
    OperationKey.persist();
  }

  /**
   * 提交被服务端明确拒绝（参数/鉴权等，非结果未知）时释放键，避免修正后重发被旧摘要冲突挡住。
   * @param key 幂等键
   */
  public static release(key: string): void {
    OperationKey.load();
    if (OperationKey.memory.delete(key)) OperationKey.persist();
  }

  /**
   * 观察终态后释放对应条目；若旧页面只留下 operationId，也可按 ID 释放。
   * @param operationId 服务端操作 ID
   */
  public static settle(operationId: string): void {
    OperationKey.load();
    let changed = false;
    for (const [key, record] of OperationKey.memory) {
      if (record.operationId === operationId) {
        OperationKey.memory.delete(key);
        changed = true;
      }
    }
    if (changed) OperationKey.persist();
  }

  /** 服务端确认操作不存在（404/not_found）时清理悬空的已受理记录。 */
  public static forget(operationId: string): void {
    OperationKey.settle(operationId);
  }

  /** 当前所有带有已受理操作 ID 的键（页面刷新后供 OperationStore 追踪并恢复终态）。 */
  public static pendingOperationIds(now = Date.now()): string[] {
    OperationKey.load();
    OperationKey.prune(now);
    const ids: string[] = [];
    for (const record of OperationKey.memory.values()) {
      if (record.operationId !== undefined) ids.push(record.operationId);
    }
    return ids;
  }

  /** 仅测试使用：清空内存条目（不触碰真实用户数据；用于隔离单测）。 */
  public static resetForTests(): void {
    OperationKey.memory.clear();
    OperationKey.loaded = false;
  }

  private static reload(): void {
    if (!OperationKey.loaded) return;
    try {
      const storage = globalThis.localStorage;
      // Memory fallback is a supported mode (private windows / tests without Web Storage).
      // Do not treat absent storage as an authoritative "everything was settled" signal.
      if (storage === undefined || storage === null) return;
      const raw = storage.getItem(OperationKey.STORAGE_KEY);
      if (raw === null || raw === undefined) {
        // 存储里已无条目（别页结算或清空）：内存中的旧未决键也不再作为跨标签真源。
        OperationKey.memory.clear();
        return;
      }
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        OperationKey.memory.clear();
        return;
      }
      const fresh = new Map<string, PendingOperationRecord>();
      for (const entry of parsed.slice(0, OperationKey.MAX_ENTRIES)) {
        const record = entry as PendingOperationRecord;
        if (typeof entry === 'object' && entry !== null
          && typeof record.scope === 'string' && typeof record.fingerprint === 'string'
          && typeof record.key === 'string' && typeof record.createdAt === 'number'
          && (record.operationId === undefined || typeof record.operationId === 'string')) {
          fresh.set(record.key, record);
        }
      }
      // 存储是跨标签共享的未决登记表：别页已结算删除的键不再从本页旧内存恢复。
      OperationKey.memory.clear();
      for (const [key, record] of fresh) OperationKey.memory.set(key, record);
      OperationKey.prune(Date.now());
      OperationKey.trim();
    } catch { /* 存储不可读/损坏时用内存条目。 */ }
  }

  private static load(): void {
    if (OperationKey.loaded) return;
    OperationKey.loaded = true;
    try {
      const storage = globalThis.localStorage;
      if (storage === undefined) return;
      const raw = storage.getItem(OperationKey.STORAGE_KEY);
      if (raw === null) return;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      for (const entry of parsed.slice(0, OperationKey.MAX_ENTRIES)) {
        if (typeof entry !== 'object' || entry === null) continue;
        const record = entry as PendingOperationRecord;
        const validId = record.operationId === undefined || typeof record.operationId === 'string';
        if (
          typeof record.scope === 'string'
          && typeof record.fingerprint === 'string'
          && typeof record.key === 'string'
          && typeof record.createdAt === 'number'
          && validId
        ) {
          OperationKey.memory.set(record.key, record);
        }
      }
      OperationKey.prune(Date.now());
    } catch {
      /* 隐私模式 / 存储损坏：仅使用内存条目（仍可保证同一页面内重发复用）。 */
    }
  }

  private static prune(now: number): void {
    let changed = false;
    for (const [key, record] of OperationKey.memory) {
      if (now - record.createdAt > OperationKey.TTL_MS) {
        OperationKey.memory.delete(key);
        changed = true;
      }
    }
    if (changed) OperationKey.persist();
  }

  private static trim(): void {
    while (OperationKey.memory.size > OperationKey.MAX_ENTRIES) {
      const oldest = OperationKey.memory.keys().next().value;
      if (typeof oldest !== 'string') break;
      OperationKey.memory.delete(oldest);
    }
  }

  private static persist(): void {
    try {
      const storage = globalThis.localStorage;
      if (storage === undefined) return;
      storage.setItem(OperationKey.STORAGE_KEY, JSON.stringify([...OperationKey.memory.values()]));
    } catch {
      /* 写不进去不影响内存去重；下次进入同页面仍可复用。 */
    }
  }
}

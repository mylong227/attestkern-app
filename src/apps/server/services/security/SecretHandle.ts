import { AppError } from '../../runtime/AppError.ts';
import type { SecretBackendKind } from './SecretBackend.ts';

/** 可安全写入日志/状态/诊断的句柄元数据；不包含任何明文。 */
export interface SecretHandleMetadata {
  /** 非敏感引用文本（如 `os:model.openai`）。 */
  readonly reference: string;
  /** 实际解析到该值的后端。 */
  readonly backend: SecretBackendKind;
  /** 签发时间（epoch ms）。 */
  readonly issuedAt: number;
  /** 过期时间（epoch ms）。 */
  readonly expiresAt: number;
  /** 当前是否仍可使用。 */
  readonly active: boolean;
}

/** 构造短期句柄所需的内部参数。 */
export interface SecretHandleIssue {
  readonly value: string;
  readonly reference: string;
  readonly backend: SecretBackendKind;
  readonly ttlMs: number;
  readonly clock: () => number;
  readonly onDispose?: (() => void) | undefined;
}

/**
 * 短期凭据句柄：持有明文直到 TTL 到期或被显式释放。
 *
 * 安全边界（如实说明）：
 * - 明文只存在于 ECMAScript 私有字段 `#value`，不出现在枚举、JSON、String
 *   或 inspector 可见属性中；`toJSON` 只输出非敏感元数据。
 * - `use` 把值以回调参数交给调用方。JavaScript 字符串不可原地清零，
 *   释放只是移除本句柄的引用；调用方不得缓存回调参数到句柄生命周期之外。
 * - 到期检查采用惰性 + 定时器（`unref` 不阻止进程退出）；时钟由注入决定。
 */
export class SecretHandle {
  /** Node timers silently shorten delays to 1ms above this bound (emits a warning). */
  private static readonly MAX_TIMER_DELAY_MS = 2_147_483_647;
  readonly #reference: string;
  readonly #backend: SecretBackendKind;
  readonly #issuedAt: number;
  readonly #expiresAt: number;
  readonly #clock: () => number;
  readonly #onDispose: (() => void) | undefined;
  #value: string | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #active = true;

  private constructor(issue: SecretHandleIssue) {
    this.#reference = issue.reference;
    this.#backend = issue.backend;
    this.#issuedAt = issue.clock();
    this.#expiresAt = this.#issuedAt + issue.ttlMs;
    this.#clock = issue.clock;
    this.#onDispose = issue.onDispose;
    this.#value = issue.value;
    this.#scheduleExpiry();
  }

  /**
   * 由 SecretProvider 签发句柄。
   * @param issue 明文与生命周期参数。
   * @returns 新句柄。
   */
  public static issue(issue: SecretHandleIssue): SecretHandle {
    if (!Number.isFinite(issue.ttlMs) || issue.ttlMs <= 0) {
      throw AppError.validation('Secret handle ttl must be a positive finite number');
    }
    return new SecretHandle(issue);
  }

  /** 非敏感引用文本。 */
  public get reference(): string {
    return this.#reference;
  }

  /** 绝对过期时间（epoch ms）。 */
  public get expiresAt(): number {
    return this.#expiresAt;
  }

  /** 句柄当前是否可用（会顺带检查并清理过期值）。 */
  public get usable(): boolean {
    this.#expireIfNeeded();
    return this.#active;
  }

  /**
   * 在受控回调内消费明文；句柄过期或已释放时 fail-closed。
   * @param consumer 同步使用明文的回调（例如构造鉴权头）。
   * @returns 回调返回值。
   */
  public use<T>(consumer: (secret: string) => T): T {
    this.#expireIfNeeded();
    if (!this.#active || this.#value === undefined) {
      throw AppError.forbidden('Secret handle has expired or been released');
    }
    return consumer(this.#value);
  }

  /** 立即释放句柄内保存的明文引用（幂等）。 */
  public dispose(): void {
    if (!this.#active) return;
    this.#active = false;
    this.#value = undefined;
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
    this.#onDispose?.();
  }

  /** 只输出非敏感元数据。 */
  public metadata(): SecretHandleMetadata {
    this.#expireIfNeeded();
    return {
      reference: this.#reference,
      backend: this.#backend,
      issuedAt: this.#issuedAt,
      expiresAt: this.#expiresAt,
      active: this.#active,
    };
  }

  /** 序列化只输出元数据，绝不输出明文。 */
  public toJSON(): SecretHandleMetadata {
    return this.metadata();
  }

  /** 调试字符串只包含引用，不含明文。 */
  public toString(): string {
    return `[SecretHandle ${this.#reference}]`;
  }

  /** 到期即清理值；未到期不做任何事。 */
  #expireIfNeeded(): void {
    if (this.#active && this.#clock() >= this.#expiresAt) {
      this.dispose();
    }
  }

  /** Advance long lifetimes in bounded timer segments so the deadline is never shortened by overflow. */
  #scheduleExpiry(): void {
    const remaining = this.#expiresAt - this.#clock();
    if (!(remaining > 0)) {
      this.#expireIfNeeded();
      return;
    }
    const capped = remaining > SecretHandle.MAX_TIMER_DELAY_MS;
    const timer = setTimeout(() => {
      if (this.#timer !== timer) return;
      this.#timer = undefined;
      this.#expireIfNeeded();
      if (this.#active && capped) this.#scheduleExpiry();
    }, capped ? SecretHandle.MAX_TIMER_DELAY_MS : remaining);
    timer.unref();
    this.#timer = timer;
  }
}

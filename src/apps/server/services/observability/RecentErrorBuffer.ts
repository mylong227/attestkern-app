import { SecretRedactor } from '../../../../host/kernel/util.ts';
import { CorrelationContext, type CorrelationFields } from './CorrelationContext.ts';

/** 可公开的最近错误摘要（不含错误原文之外的 payload/stack/凭据）。 */
export interface RuntimeErrorRecord {
  readonly at: string;
  readonly message: string;
  readonly name: string;
  readonly code?: string;
  readonly category?: string;
  readonly retryable?: boolean;
  readonly requestId?: string;
  readonly traceId?: string;
  readonly operationId?: string;
  readonly workspaceId?: string;
}

/** 记录错误时可显式覆盖的结构化分类；未给出的字段从 AppError 自动读取。 */
export interface RuntimeErrorContext extends CorrelationFields {
  readonly code?: string;
  readonly category?: string;
  readonly retryable?: boolean;
}

export interface RecentErrorBufferOptions {
  /** 保留的最近错误条数（缺省 50）。 */
  readonly maxEntries?: number;
  readonly now?: () => number;
}

/**
 * 有界最近错误环形缓冲：只存脱敏后的短摘要，供诊断包使用；达到容量后覆盖最旧记录。
 * 不保留原始异常对象、栈、请求体、模型输出或认证数据。
 */
export class RecentErrorBuffer {
  private static readonly DEFAULT_MAX_ENTRIES = 50;
  private static readonly MAX_MESSAGE_CHARS = 500;
  private static readonly SAFE_TOKEN = /^[A-Za-z0-9_.-]{1,64}$/u;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly records: RuntimeErrorRecord[] = [];
  private total = 0;

  public constructor(options: RecentErrorBufferOptions = {}) {
    this.maxEntries =
      options.maxEntries !== undefined && Number.isFinite(options.maxEntries) && options.maxEntries >= 1
        ? Math.floor(options.maxEntries)
        : RecentErrorBuffer.DEFAULT_MAX_ENTRIES;
    this.now = options.now ?? Date.now;
  }

  public get count(): number {
    return this.total;
  }

  /** 把未知抛出值归一成脱敏摘要并保留；绝不向调用方抛出。 */
  public record(error: unknown, context: RuntimeErrorContext = {}): RuntimeErrorRecord {
    try {
      return this.append(this.describe(error, context));
    } catch {
      // Hostile getters, invalid clock values or foreign error shapes must not mask the original failure.
      return this.append({
        at: new Date().toISOString(),
        message: 'unrecordable_error',
        name: 'Error',
      });
    }
  }

  private describe(error: unknown, context: RuntimeErrorContext): RuntimeErrorRecord {
    const correlation = CorrelationContext.current();
    const message = RecentErrorBuffer.redactMessage(RecentErrorBuffer.rawMessage(error));
    const rawName = error instanceof Error && error.name !== '' ? error.name : 'Error';
    const code = RecentErrorBuffer.safeOptionalToken(
      context.code ?? RecentErrorBuffer.fieldOf(error, 'appCode'),
    );
    const category = RecentErrorBuffer.safeOptionalToken(
      context.category ?? RecentErrorBuffer.fieldOf(error, 'category'),
    );
    const candidateRetryable = context.retryable ?? RecentErrorBuffer.fieldOf(error, 'retryable');
    const requestId = RecentErrorBuffer.safeId(context.requestId ?? correlation.requestId);
    const traceId = RecentErrorBuffer.safeId(context.traceId ?? correlation.traceId);
    const operationId = RecentErrorBuffer.safeId(context.operationId ?? correlation.operationId);
    const workspaceId = RecentErrorBuffer.safeId(context.workspaceId ?? correlation.workspaceId);
    return {
      at: new Date(this.now()).toISOString(),
      message,
      name: RecentErrorBuffer.safeToken(rawName, 'Error'),
      ...(code === undefined ? {} : { code }),
      ...(category === undefined ? {} : { category }),
      ...(typeof candidateRetryable === 'boolean' ? { retryable: candidateRetryable } : {}),
      ...(requestId === undefined ? {} : { requestId }),
      ...(traceId === undefined ? {} : { traceId }),
      ...(operationId === undefined ? {} : { operationId }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
    };
  }

  private append(record: RuntimeErrorRecord): RuntimeErrorRecord {
    this.records.push(record);
    this.total += 1;
    while (this.records.length > this.maxEntries) this.records.shift();
    return record;
  }

  /** 最旧到最新的有限快照（副本；调用方修改不影响缓冲）。 */
  public list(): readonly RuntimeErrorRecord[] {
    return this.records.map((record) => ({ ...record }));
  }

  /** 只清空当前缓冲，不清累计计数。 */
  public clear(): void {
    this.records.length = 0;
  }

  private static rawMessage(error: unknown): string {
    if (error instanceof Error) return error.message || error.name;
    if (typeof error === 'string') return error;
    if (error === null || error === undefined) return 'unknown_error';
    return 'non_error_thrown';
  }

  private static redactMessage(message: string): string {
    const clean = message.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim() || 'unknown_error';
    const redacted = SecretRedactor.redactText(clean);
    return redacted.length > RecentErrorBuffer.MAX_MESSAGE_CHARS
      ? redacted.slice(0, RecentErrorBuffer.MAX_MESSAGE_CHARS)
      : redacted;
  }

  private static fieldOf(error: unknown, key: string): unknown {
    if (error === null || typeof error !== 'object') return undefined;
    try {
      return (error as Record<string, unknown>)[key];
    } catch {
      return undefined;
    }
  }

  private static safeToken(value: string, fallback: string): string {
    return RecentErrorBuffer.SAFE_TOKEN.test(value) ? value : fallback;
  }

  private static safeOptionalToken(value: unknown): string | undefined {
    return typeof value === 'string' && RecentErrorBuffer.SAFE_TOKEN.test(value) ? value : undefined;
  }

  private static safeId(value: string | undefined): string | undefined {
    if (value === undefined) return undefined;
    const trimmed = value.trim();
    return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(trimmed) ? trimmed : undefined;
  }
}

import {
  APP_ERROR_CATALOG,
  jsonRpcCodeForAppError,
  type AppErrorCategory,
  type AppErrorCode,
  type AppErrorData,
  type AppErrorEffect,
} from '@attestkern/app-contracts/errors';
import { SecretRedactor } from '../../../host/kernel/util.ts';
import { WorkspaceOwnershipConflict } from './WorkspaceOwnershipConflict.ts';
import type { AppRequestContext } from './RequestContext.ts';

/** 构造应用错误所需字段。 */
export interface AppErrorOptions {
  readonly code: AppErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
  readonly operationId?: string | undefined;
  readonly effect?: AppErrorEffect | undefined;
  readonly retryable?: boolean | undefined;
  readonly cause?: unknown;
}

/** 过程内可识别、传输时只有结构化字段的稳定应用错误。 */
export class AppError extends Error {
  public readonly appCode: AppErrorCode;
  public readonly category: AppErrorCategory;
  public readonly messageKey: string;
  public readonly retryable: boolean;
  public readonly effect: AppErrorEffect;
  public readonly details: Readonly<Record<string, unknown>> | undefined;
  public readonly operationId: string | undefined;

  /** 以契约目录补齐类别、可重试语义与副作用状态。 */
  public constructor(options: AppErrorOptions) {
    super(options.message, options.cause === undefined ? undefined : { cause: options.cause });
    const definition = APP_ERROR_CATALOG[options.code];
    this.name = 'AppError';
    this.appCode = options.code;
    this.category = definition.category;
    this.messageKey = definition.messageKey;
    this.retryable = options.retryable ?? definition.retryable;
    this.effect = options.effect ?? definition.effect;
    this.details = options.details;
    this.operationId = options.operationId;
  }

  /** JSON-RPC 兼容码；调用方应优先读取 `data.appError.code`。 */
  public get jsonRpcCode(): number {
    return jsonRpcCodeForAppError(this.appCode);
  }

  /** 转为可直接放入 JSON-RPC `error.data.appError` 或 HTTP `{ error }` 的结构。 */
  public toData(context?: AppRequestContext): AppErrorData {
    return {
      code: this.appCode,
      category: this.category,
      messageKey: this.messageKey,
      retryable: this.retryable,
      effect: this.effect,
      ...(context === undefined ? {} : { requestId: context.requestId, traceId: context.traceId }),
      ...(this.operationId === undefined ? {} : { operationId: this.operationId }),
      ...(this.details === undefined ? {} : { details: this.details }),
    };
  }

  /** 把任意抛出值归一为结构化错误；未知异常一律保守标记 effect=possible。 */
  public static fromUnknown(error: unknown): AppError {
    if (error instanceof AppError) return error;
    if (error instanceof WorkspaceOwnershipConflict) {
      return new AppError({
        code: 'conflict',
        message: SecretRedactor.redactText(error.message),
        details: { reason: 'workspace_owned' },
        cause: error,
      });
    }
    if (error instanceof Error && error.name === 'AbortError') {
      return new AppError({
        code: 'aborted',
        message: SecretRedactor.redactText(error.message || 'Operation aborted'),
        cause: error,
      });
    }
    if (error instanceof Error && error.name === 'TimeoutError') {
      return new AppError({
        code: 'timeout',
        message: SecretRedactor.redactText(error.message || 'Operation timed out'),
        cause: error,
      });
    }
    const message = error instanceof Error ? error.message : String(error);
    return new AppError({
      code: 'internal',
      message: SecretRedactor.redactText(message || 'Internal error'),
      cause: error,
    });
  }

  /** 构造参数/协议校验失败。 */
  public static validation(message: string, details?: Readonly<Record<string, unknown>>): AppError {
    return new AppError({
      code: 'validation_failed',
      message,
      ...(details === undefined ? {} : { details }),
    });
  }

  /** 构造未授权错误。 */
  public static unauthorized(message: string): AppError {
    return new AppError({ code: 'unauthorized', message });
  }

  /** 构造无权访问错误。 */
  public static forbidden(message: string): AppError {
    return new AppError({ code: 'forbidden', message });
  }

  /** 构造资源不存在错误。 */
  public static notFound(message: string): AppError {
    return new AppError({ code: 'not_found', message });
  }

  /** 构造状态/版本/互斥冲突错误。 */
  public static conflict(message: string): AppError {
    return new AppError({ code: 'conflict', message });
  }

  /** 构造暂时不可用错误（未接线或依赖暂不可达，不表示写操作已发生）。 */
  public static unavailable(message: string): AppError {
    return new AppError({ code: 'unavailable', message });
  }

  /** 构造内部错误；只读解析可显式传 effect=none，其余默认保守为 possible。 */
  public static internal(message: string, effect: AppErrorEffect = 'possible'): AppError {
    return new AppError({ code: 'internal', message, effect });
  }

  /** 构造等待超时；副作用可能已经发生，不能当作安全重试凭据。 */
  public static timeout(message: string, timeoutMs?: number): AppError {
    return new AppError({
      code: 'timeout',
      message,
      effect: 'possible',
      ...(timeoutMs === undefined ? {} : { details: { timeoutMs } }),
    });
  }

  /** 构造调用方中止错误。 */
  public static aborted(message = 'Operation aborted'): AppError {
    return new AppError({ code: 'aborted', message });
  }
}

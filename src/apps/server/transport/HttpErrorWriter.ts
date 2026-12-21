import { CACHE_CONTROL, HEADER, MIME } from '@attestkern/app-contracts';
import { AppError } from '../runtime/AppError.ts';
import type { AppRequestContext } from '../runtime/RequestContext.ts';

/** Shared HTTP error writer/status mapper (keeps RPC and HTTP error bodies aligned). */
export class HttpErrorWriter {
  public static httpStatusFor(error: AppError): number {
    switch (error.appCode) {
      case 'parse_error':
      case 'invalid_request':
      case 'validation_failed':
        return 400;
      case 'method_not_found':
      case 'not_found':
        return 404;
      case 'unauthorized':
        return 401;
      case 'forbidden':
        return 403;
      case 'conflict':
        return 409;
      case 'rate_limited':
        return 429;
      case 'unavailable':
        return 503;
      case 'timeout':
        return 504;
      case 'aborted':
        return 499;
      case 'internal':
        return 500;
    }
  }

  /** Write one structured JSON error if headers have not been flushed. */
  public write(
    response: import('node:http').ServerResponse,
    error: AppError | unknown,
    context: AppRequestContext,
    extraHeaders: Readonly<Record<string, string>> = {},
    statusOverride?: number,
  ): void {
    if (response.destroyed || response.headersSent || response.writableEnded) return;
    const normalized = error instanceof AppError ? error : AppError.fromUnknown(error);
    response.writeHead(statusOverride ?? HttpErrorWriter.httpStatusFor(normalized), {
      [HEADER.contentType]: MIME.jsonPlain,
      [HEADER.cacheControl]: CACHE_CONTROL.noStore,
      ...extraHeaders,
    });
    response.end(JSON.stringify({
      error: { ...normalized.toData(context), message: normalized.message },
    }));
  }

  /** Log only normalized error metadata and a token-redacted URL. */
  public routeFailure(
    request: import('node:http').IncomingMessage,
    response: import('node:http').ServerResponse,
    error: unknown,
    context: AppRequestContext,
    log: { warn(event: string, fields: Record<string, unknown>): void },
    redactUrl: (url: string) => string,
  ): void {
    const normalized = error instanceof AppError
      ? error
      : context.signal.aborted ? AppError.fromUnknown(context.signal.reason) : AppError.fromUnknown(error);
    log.warn('http.route.failed', {
      requestId: context.requestId, method: request.method ?? '',
      url: redactUrl(request.url ?? ''), errorCode: normalized.appCode, category: normalized.category,
    });
    if (!response.headersSent) {
      this.write(response, normalized, context);
      return;
    }
    if (!response.writableEnded) response.destroy();
  }
}

import { ROUTE, HEADER, isFilesPath } from '@attestkern/app-contracts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { log } from '../../../host/kernel/util.ts';
import { AppText } from '../../i18n/AppText.ts';
import { AppError } from '../runtime/AppError.ts';
import { RequestContext, type AppRequestContext } from '../runtime/RequestContext.ts';
import { AuthMiddleware } from './AuthMiddleware.ts';
import { DiagnosticsEndpoint } from './DiagnosticsEndpoint.ts';
import { HealthEndpoint } from './HealthEndpoint.ts';
import { HttpErrorWriter } from './HttpErrorWriter.ts';
import { RpcEndpoint } from './RpcEndpoint.ts';
import { SseEndpoint } from './SseEndpoint.ts';
import { StaticFiles } from './StaticFiles.ts';

export interface RequestPipelineDeps {
  readonly auth: AuthMiddleware;
  readonly diagnostics: DiagnosticsEndpoint;
  readonly health: HealthEndpoint;
  readonly staticFiles: StaticFiles;
  readonly sse: SseEndpoint;
  readonly rpc: RpcEndpoint;
  readonly errors: HttpErrorWriter;
}

/** One HTTP request: correlation headers, admission, routing, and outcome logs. */
export class RequestPipeline {
  public constructor(private readonly deps: RequestPipelineDeps) {}

  public handle(request: IncomingMessage, response: ServerResponse): void {
    response.on('error', () => {});
    const context = this.requestContext(request, response);
    void RequestContext.run(context, () =>
      log.withTrace(context.traceId, () => this.route(request, response, context)),
    ).catch((error: unknown) => this.deps.errors.routeFailure(
      request, response, error, context, log, StaticFiles.redactUrlToken,
    ));
  }

  private requestContext(request: IncomingMessage, response: ServerResponse): AppRequestContext {
    const disconnect = new AbortController();
    const abort = (): void => {
      if (!response.writableEnded) disconnect.abort(AppError.aborted(AppText.t('客户端连接已断开')));
    };
    request.once('aborted', abort);
    response.once('close', abort);
    const context = RequestContext.fromHeaders(request.headers, disconnect.signal);
    response.setHeader(HEADER.requestId, context.requestId);
    response.setHeader(HEADER.traceId, context.traceId);
    if (context.traceparent !== undefined) response.setHeader(HEADER.traceparent, context.traceparent);
    return context;
  }

  private async route(request: IncomingMessage, response: ServerResponse, context: AppRequestContext): Promise<void> {
    const url = request.url ?? '/';
    const path = url.split('?')[0] ?? '/';
    const method = request.method ?? 'GET';
    const started = Date.now();
    const safeUrl = StaticFiles.redactUrlToken(url);
    log.info('http.request.start', { requestId: context.requestId, method, url: safeUrl });
    let failure: unknown;
    try {
      if (!this.deps.auth.admit(request, response, context, path)) return;
      if (method === 'POST' && path === ROUTE.authSession) {
        this.deps.auth.handleAuthSession(request, response, context);
      } else if (method === 'POST' && path === ROUTE.authLogout) {
        this.deps.auth.handleAuthLogout(request, response, context);
      } else if (method === 'GET' && path === ROUTE.events) {
        this.deps.sse.open(request, response);
      } else if (method === 'GET' && path === ROUTE.metrics) {
        this.deps.health.serveMetrics(response);
      } else if (method === 'GET' && path === ROUTE.diagnostics) {
        this.deps.diagnostics.serve(response, context);
      } else if (method === 'GET' && path === ROUTE.healthz) {
        this.deps.health.serveHealth(request, response, 'live');
      } else if (method === 'GET' && path === ROUTE.readyz) {
        this.deps.health.serveHealth(request, response, 'ready');
      } else if (method === 'POST' && path === ROUTE.rpc) {
        await this.deps.rpc.handle(request, response, context);
      } else if (method === 'GET' && isFilesPath(path)) {
        await this.deps.staticFiles.serveWorkspaceFile(url, response, context);
      } else if (method === 'GET') {
        await this.deps.staticFiles.serve(request, url, response);
      } else {
        response.writeHead(405).end('Method Not Allowed');
      }
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      const status = failure === undefined ? response.statusCode : 500;
      const outcome = failure !== undefined ? 'error'
        : context.signal.aborted && !response.writableEnded ? 'aborted'
          : status >= 500 ? 'error' : status >= 400 ? 'rejected' : 'ok';
      log.info('http.request.end', { requestId: context.requestId, method, url: safeUrl, status, outcome, ms: Date.now() - started });
    }
  }
}

import { HttpBridgeTransport } from './HttpBridgeTransport.ts';
import { AuthMiddleware } from './AuthMiddleware.ts';
import { DiagnosticsEndpoint } from './DiagnosticsEndpoint.ts';
import { HealthEndpoint } from './HealthEndpoint.ts';
import { HttpErrorWriter } from './HttpErrorWriter.ts';
import { RequestPipeline } from './RequestPipeline.ts';
import { RpcEndpoint } from './RpcEndpoint.ts';
import { SseEndpoint } from './SseEndpoint.ts';
import { StaticFiles } from './StaticFiles.ts';
import type { HttpLimits, HttpServerOptions } from './HttpTransportTypes.ts';
import { HttpServerRuntime } from './HttpServerRuntime.ts';
import { runtimeLimits } from '../../../host/kernel/util.ts';
import { ServerAuthGuard } from './ServerAuthGuard.ts';

export type { HttpServerOptions } from './HttpTransportTypes.ts';

/**
 * HTTP transport facade: constructs cohesive endpoint components, delegates
 * every request to RequestPipeline, and keeps start/close as its own focus.
 */
export class HttpServer {
  private readonly options: HttpServerOptions;
  private readonly pipeline: RequestPipeline;
  private readonly runtime: HttpServerRuntime;
  private readonly limits: HttpLimits;
  private readonly auth: AuthMiddleware;
  private readonly errors: HttpErrorWriter;
  private readonly staticFiles: StaticFiles;

  public constructor(options: HttpServerOptions) {
    this.options = options;
    this.errors = new HttpErrorWriter();
    this.auth = new AuthMiddleware(options, this.errors);
    ServerAuthGuard.assertBindSafe(options.host ?? ServerAuthGuard.DEFAULT_HOST, options.authToken);
    this.limits = runtimeLimits.resolve(options.limits);
    this.staticFiles = new StaticFiles(options.webDir, options.workspaceRoot, this.limits, this.errors);
    const health = new HealthEndpoint(
      options, this.auth, this.staticFiles, () => this.runtime.accepting, () => this.runtime.previewPort,
    );
    const bridge = options.bridge;
    this.pipeline = new RequestPipeline({
      auth: this.auth, health, staticFiles: this.staticFiles, errors: this.errors,
      diagnostics: new DiagnosticsEndpoint(() => options.app.diagnostics(), this.errors),
      sse: new SseEndpoint(bridge),
      rpc: new RpcEndpoint(bridge, this.auth, this.limits, this.errors, () => this.runtime.accepting),
    });
    this.runtime = new HttpServerRuntime(
      options, this.limits,
      (request, response) => this.pipeline.handle(request, response),
      (connection) => options.bridge.registerWs(connection),
      (request) => this.auth.verifyUpgrade(request),
    );
  }

  public issueBootstrapTicket(): string | undefined {
    return this.auth.issueBootstrapTicket();
  }

  public stopAccepting(): void {
    if (!this.runtime.accepting) return;
    this.runtime.stopAccepting();
    this.options.app.lifecycle.beginDrain('shutdown');
    this.runtime.server.closeIdleConnections?.();
  }

  public start(port: number): Promise<number> {
    this.runtime.startAccepting();
    return this.runtime.start(port);
  }

  public close(): Promise<void> {
    this.stopAccepting();
    return this.runtime.close();
  }
}

export { HttpBridgeTransport };

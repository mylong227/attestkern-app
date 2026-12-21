import { HEADER, MIME } from '@attestkern/app-contracts';
import { existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AuthMiddleware } from './AuthMiddleware.ts';
import type { HealthStatusBody, HttpServerOptions } from './HttpTransportTypes.ts';
import { StaticFiles } from './StaticFiles.ts';

/** Liveness/readiness/metrics projections; readiness follows lifecycle + drain state. */
export class HealthEndpoint {
  private readonly startedAt = Date.now();

  public constructor(
    private readonly options: HttpServerOptions,
    private readonly auth: AuthMiddleware,
    private readonly staticFiles: StaticFiles,
    private readonly accepting: () => boolean,
    private readonly previewPort: () => number,
  ) {}

  public serveMetrics(response: ServerResponse): void {
    const body = this.options.metrics?.toPrometheus() ?? '';
    response.writeHead(200, { [HEADER.contentType]: 'text/plain; version=0.0.4' });
    response.end(body);
  }

  public serveHealth(request: IncomingMessage, response: ServerResponse, mode: 'live' | 'ready'): void {
    const core = { app: this.options.app !== undefined, bridge: this.options.bridge !== undefined };
    const lifecycle = this.options.app.lifecycle.snapshot();
    const accepting = this.accepting();
    const checks: Record<string, boolean> = {
      ...core,
      webDir: existsSync(this.staticFiles.root()),
      metrics: this.options.metrics !== undefined,
      accepting: accepting && lifecycle.accepting,
      storage: lifecycle.readinessComponents['storage'] === true,
      workspaceOwner: lifecycle.readinessComponents['workspaceOwner'] === true,
    };
    const ok = mode === 'live' || (accepting && lifecycle.accepting
      && Object.values(core).every(Boolean) && checks.storage && checks.workspaceOwner);
    const ownership = this.options.app.ownershipStatus();
    const body: HealthStatusBody = {
      status: ok ? 'ok' : 'degraded',
      uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1000),
      pid: process.pid,
      runtimeRole: ownership.role,
      workspaceOwner: ownership.role === 'owner' ? ownership.held : false,
      checks,
      lifecycle,
      ...(this.previewPort() > 0 && this.auth.authorized(request) ? { previewPort: this.previewPort() } : {}),
    };
    if (mode === 'ready' && !accepting) response.setHeader('Connection', 'close');
    response.writeHead(ok ? 200 : 503, { [HEADER.contentType]: MIME.jsonPlain });
    response.end(JSON.stringify(body));
  }
}

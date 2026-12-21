import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import { WsServer } from '../../../host/kernel/runtime.ts';
import { log } from '../../../host/kernel/util.ts';
import { PreviewServer } from './PreviewServer.ts';
import { ServerAuthGuard } from './ServerAuthGuard.ts';
import type { HttpLimits, HttpServerOptions } from './HttpTransportTypes.ts';
import { AppError } from '../runtime/AppError.ts';

/** Socket/preview lifecycle; HTTP request work is delegated to RequestPipeline. */
export class HttpServerRuntime {
  public readonly server: Server;
  private readonly ws: WsServer;
  private readonly limits: HttpLimits;
  private previewServer: PreviewServer | null = null;
  private boundPreviewPort = 0;
  private isAccepting = true;
  private static readonly BROWSER_BLOCKED_PORTS: ReadonlySet<number> = new Set([
    4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
  ]);

  public constructor(
    private readonly options: HttpServerOptions,
    limits: HttpLimits,
    onRequest: (request: IncomingMessage, response: ServerResponse) => void,
    onWebSocket: (connection: import('../../../host/kernel/runtime.ts').WsConnection) => void,
    verifyUpgrade: (request: IncomingMessage) => boolean,
  ) {
    this.limits = limits;
    this.server = createServer(onRequest);
    this.ws = new WsServer(this.server, onWebSocket, verifyUpgrade);
    this.server.headersTimeout = limits.http.headersTimeoutMs;
    this.server.requestTimeout = limits.http.requestTimeoutMs;
    this.server.maxConnections = limits.http.maxConnections;
  }


  public get accepting(): boolean {
    return this.isAccepting;
  }

  public get previewPort(): number {
    return this.boundPreviewPort;
  }

  /** A fresh listener starts accepting; only close/drain transitions the facade gate off. */
  public startAccepting(): void {
    this.isAccepting = true;
  }

  public stopAccepting(): void {
    this.isAccepting = false;
  }

  public async start(port: number): Promise<number> {
    for (let attempt = 0; ; attempt += 1) {
      const actual = await this.listenOnce(port);
      if (port !== 0 || !HttpServerRuntime.BROWSER_BLOCKED_PORTS.has(actual)) {
        await this.startPreview();
        return actual;
      }
      await this.close();
      if (attempt >= 4) {
        throw AppError.unavailable(`连续分配到浏览器禁用端口（最后 ${String(actual)}），拒绝启动`);
      }
    }
  }

  public async close(): Promise<void> {
    const preview = this.previewServer;
    this.previewServer = null;
    this.boundPreviewPort = 0;
    if (preview !== null) await preview.close().catch(() => undefined);
    await new Promise<void>((resolve) => {
      this.ws.closeAll();
      this.server.closeAllConnections?.();
      this.server.close(() => resolve());
    });
  }

  private listenOnce(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      const host = this.options.host ?? ServerAuthGuard.DEFAULT_HOST;
      try {
        ServerAuthGuard.assertBindSafe(host, this.options.authToken);
      } catch (error) {
        reject(error instanceof Error ? error : new AppError({ code: 'unavailable', message: String(error) }));
        return;
      }
      const onError = (error: Error): void => reject(error);
      this.server.once('error', onError);
      this.server.listen(port, host, () => {
        this.server.removeListener('error', onError);
        const address = this.server.address();
        resolve(typeof address === 'object' && address !== null ? address.port : port);
      });
    });
  }

  private async startPreview(): Promise<void> {
    if (this.options.preview === false) return;
    const workspaceRoot = this.options.workspaceRoot;
    if (workspaceRoot === undefined) return;
    const preview = new PreviewServer({ workspaceRoot, limits: this.limits.preview });
    try {
      this.boundPreviewPort = await preview.start(0);
      this.previewServer = preview;
      log.info('http.preview.started', { port: this.boundPreviewPort });
    } catch (error) {
      this.boundPreviewPort = 0;
      await preview.close().catch(() => undefined);
      log.warn('http.preview.start.failed', { error: error instanceof Error ? error.message : String(error) });
    }
  }
}

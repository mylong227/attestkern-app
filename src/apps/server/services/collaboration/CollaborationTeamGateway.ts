import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, realpathSync, existsSync } from 'node:fs';
import { resolve, relative, isAbsolute, extname } from 'node:path';
import type { CollaborationReply } from '../../../../types/delivery/CollaborationReply.ts';
import { SecretRedactor } from '../../../../host/kernel/util.ts';
import { CollaborationAccess } from './CollaborationAccess.ts';
import { CollaborationInput } from './CollaborationInput.ts';
import { AppError } from '../../runtime/AppError.ts';

/** Dedicated member surface; never exposes legacy RPC, event streams or host file routes. */
export class CollaborationTeamGateway {
  private server: Server | undefined;
  private address: string | null = null;
  public constructor(private readonly access: CollaborationAccess, private readonly dispatch: (actor: string, method: string, params: Record<string, unknown>) => Promise<CollaborationReply>, private readonly webhook?: (event: string, delivery: string, signature: string, body: Buffer) => Promise<unknown>) {}
  public url(): string | null { return this.address; }
  public async start(port: number, webRoot?: string): Promise<string> {
    if (this.server) { if (this.address) return this.address; throw AppError.conflict('Member listener is starting; refresh before retrying'); }
    const candidates = webRoot ? [webRoot] : [resolve(import.meta.dirname, '../../../../../web/dist'), resolve(import.meta.dirname, '../../../../../../web/dist'), resolve(process.cwd(), 'web/dist')];
    const root = candidates.find((path) => existsSync(resolve(path, 'index.html')));
    if (!root) throw AppError.unavailable('Build web assets or configure the public webRoot before starting team access');
    const publicRoot = realpathSync(root);
    const server = createServer((request, response) => { void this.handle(publicRoot, request, response); });
    this.server = server;
    try {
      await new Promise<void>((accept, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.removeListener('error', reject); accept(); }); });
      const address = server.address(); if (!address || typeof address === 'string') throw AppError.internal('No team listener address', 'none');
      this.address = 'http://127.0.0.1:' + address.port + '/?team=1'; return this.address;
    } catch (error) { this.server = undefined; throw error; }
  }
  public async close(): Promise<void> {
    const server = this.server; this.server = undefined; this.address = null;
    if (!server) return;
    server.closeAllConnections(); await new Promise<void>((done) => { server.close(() => done()); });
  }
  private async handle(root: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      response.setHeader('X-Content-Type-Options', 'nosniff'); response.setHeader('Referrer-Policy', 'no-referrer'); response.setHeader('Cache-Control', 'no-store');
      const url = new URL(request.url ?? '/', 'http://' + request.headers.host);
      if (request.method === 'POST' && url.pathname === '/webhooks/github') {
        if (!this.webhook) { this.json(response, 404, { error: 'Not found' }); return; }
        const event = request.headers['x-github-event'], delivery = request.headers['x-github-delivery'], signature = request.headers['x-hub-signature-256'];
        if (typeof event !== 'string' || typeof delivery !== 'string' || typeof signature !== 'string') { this.json(response, 401, { error: 'Signed webhook headers required' }); return; }
        const body = await this.body(request, 1_000_000);
        this.json(response, 202, await this.webhook(event, delivery, signature, body)); return;
      }
      if (request.method === 'POST' && url.pathname === '/api') {
        const origin = request.headers.origin;
        const host = request.headers.host;
        if (origin && new URL(origin).host !== host) { this.json(response, 403, { error: 'Origin denied' }); return; }
        const authorization = request.headers.authorization;
        if (!authorization?.startsWith('Bearer ')) { this.json(response, 401, { error: 'Member authentication required' }); return; }
        const actor = this.access.authenticate(authorization.slice(7));
        const envelope = CollaborationInput.jsonObject((await this.body(request, 512000)).toString('utf8'), 'JSON body');
        const method = CollaborationInput.text(envelope['method'], 'method', 100);
        const params = CollaborationInput.record(envelope['params'] ?? {});
        this.json(response, 200, await this.dispatch(actor, method, params)); return;
      }
      if (request.method !== 'GET' || !(url.pathname === '/' || url.pathname.startsWith('/assets/'))) { this.json(response, 404, { error: 'Not found' }); return; }
      if (url.pathname === '/' && url.searchParams.get('team') !== '1') { response.writeHead(302, { Location: '/?team=1' }); response.end(); return; }
      const requested = url.pathname === '/' ? resolve(root, 'index.html') : resolve(root, '.' + decodeURIComponent(url.pathname));
      if (!existsSync(requested)) { this.json(response, 404, { error: 'Not found' }); return; }
      const file = realpathSync(requested), offset = relative(root, file);
      if (offset.startsWith('..') || isAbsolute(offset)) throw AppError.forbidden('Asset path denied');
      const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
      const type = types[extname(file)]; if (!type) { this.json(response, 404, { error: 'Not found' }); return; }
      response.writeHead(200, { 'Content-Type': type }); response.end(readFileSync(file));
    } catch (error) {
      if (!response.headersSent) {
        const normalized = AppError.fromUnknown(error);
        const status = normalized.appCode === 'validation_failed' ? 400
          : normalized.appCode === 'unauthorized' ? 403
            : normalized.appCode === 'forbidden' ? 403
              : normalized.appCode === 'not_found' ? 404
                : normalized.appCode === 'conflict' ? 409
                  : normalized.appCode === 'unavailable' ? 503
                    : 500;
        this.json(response, status, {
          error: { ...normalized.toData(), message: SecretRedactor.redactText(normalized.message) },
        });
      } else {
        response.end();
      }
    }
  }
  private json(response: ServerResponse, status: number, body: unknown): void { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(body)); }
  private async body(request: IncomingMessage, max: number): Promise<Buffer> {
    const chunks: Buffer[] = []; let size = 0;
    for await (const raw of request) { const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw)); size += chunk.length; if (size > max) throw AppError.validation('Request too large'); chunks.push(chunk); }
    return Buffer.concat(chunks);
  }
}

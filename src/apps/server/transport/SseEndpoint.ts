import { AUTH, CACHE_CONTROL, HEADER, MIME } from '@attestkern/app-contracts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { HttpBridgeTransport } from './HttpBridgeTransport.ts';

/** SSE stream registration (reconnect watermark via header or query). */
export class SseEndpoint {
  public constructor(private readonly bridge: HttpBridgeTransport) {}

  public open(request: IncomingMessage, response: ServerResponse): void {
    response.on('error', () => {});
    response.writeHead(200, {
      [HEADER.contentType]: MIME.eventStream,
      [HEADER.cacheControl]: CACHE_CONTROL.noCache,
      Connection: 'keep-alive',
    });
    response.write('retry: 1000\n\n');
    const raw = request.headers[AUTH.lastEventIdHeader.toLowerCase()];
    let lastEventId = typeof raw === 'string' ? Number(raw) : NaN;
    if (!Number.isFinite(lastEventId)) {
      const queryStart = request.url?.indexOf('?') ?? -1;
      if (queryStart >= 0) {
        const fromQuery = new URLSearchParams(request.url!.slice(queryStart + 1)).get('lastEventId');
        if (fromQuery !== null) lastEventId = Number(fromQuery);
      }
    }
    this.bridge.sse.register(response, Number.isFinite(lastEventId) ? lastEventId : undefined);
  }
}

import { AppText } from '../../i18n/AppText.ts';
import { HEADER, MIME } from '@attestkern/app-contracts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AppError } from '../runtime/AppError.ts';
import type { AppRequestContext } from '../runtime/RequestContext.ts';
import { HttpErrorWriter } from './HttpErrorWriter.ts';
import type { HttpBridgeTransport } from './HttpBridgeTransport.ts';
import type { HttpLimits } from './HttpTransportTypes.ts';
import type { AuthMiddleware } from './AuthMiddleware.ts';

/** POST /rpc adapter: bounded body reader, auth cookie handoff, and bridge call. */
export class RpcEndpoint {
  public constructor(
    private readonly bridge: HttpBridgeTransport,
    private readonly auth: AuthMiddleware,
    private readonly limits: HttpLimits,
    private readonly errors: HttpErrorWriter,
    private readonly accepting: () => boolean,
  ) {}

  public async handle(request: IncomingMessage, response: ServerResponse, context: AppRequestContext): Promise<void> {
    if (!this.accepting()) {
      this.errors.write(response, AppError.unavailable(AppText.t('服务正在关闭，不再接收新的请求')), context);
      return;
    }
    const body = await this.readBody(request);
    const authHeader = typeof request.headers['authorization'] === 'string'
      ? request.headers['authorization'] : undefined;
    const result = await this.bridge.handlePost(body, authHeader, (subject) => {
      response.setHeader('Set-Cookie', this.auth.enterpriseCookie(subject));
    }, {
      requestId: context.requestId, traceId: context.traceId, traceparent: context.traceparent, signal: context.signal,
      ...(context.deadlineAt === undefined ? {} : { deadlineAt: context.deadlineAt }),
    });
    if (response.destroyed || response.writableEnded) return;
    response.writeHead(200, { [HEADER.contentType]: MIME.jsonPlain });
    response.end(JSON.stringify(result));
  }

  private readBody(request: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      request.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > this.limits.http.maxBodyBytes) {
          request.destroy();
          reject(AppError.validation(
            AppText.t('请求体超过上限 {limit} 字节', { limit: this.limits.http.maxBodyBytes }),
            { limitBytes: this.limits.http.maxBodyBytes },
          ));
          return;
        }
        chunks.push(chunk);
      });
      request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      request.on('error', reject);
    });
  }
}

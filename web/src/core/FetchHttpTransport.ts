import type { HttpTransport } from './RequestManager.ts';

/** 默认浏览器 HTTP 传输。 */
export class FetchHttpTransport implements HttpTransport {
  public send(
    url: string,
    init: { readonly method: string; readonly headers: Readonly<Record<string, string>>; readonly body?: string; readonly signal?: AbortSignal },
  ): Promise<Response> {
    return fetch(url, {
      method: init.method,
      headers: init.headers,
      ...(init.body === undefined ? {} : { body: init.body }),
      credentials: 'same-origin',
      cache: 'no-store',
      ...(init.signal === undefined ? {} : { signal: init.signal }),
    });
  }
}

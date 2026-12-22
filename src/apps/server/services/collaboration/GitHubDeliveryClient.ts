import { CollaborationInput } from './CollaborationInput.ts';
import { AppError } from '../../runtime/AppError.ts';

/** GitHub REST adapter. Tokens never enter persisted records, URLs or error bodies. */
export class GitHubDeliveryClient {
  private readonly shutdown = new AbortController();
  public constructor(private readonly request: typeof fetch = fetch) {}
  public close(): void { this.shutdown.abort('host shutdown'); }
  public async call(token: string, path: string, method = 'GET', body?: Record<string, unknown>, allowMissing = false): Promise<unknown> {
    if (!path.startsWith('/repos/') || path.includes('..')) throw AppError.validation('Invalid GitHub resource');
    const result = await this.request('https://api.github.com' + path, { method, headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token, 'X-GitHub-Api-Version': '2026-03-10', 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(30000)]), redirect: 'error' });
    if (allowMissing && result.status === 404) return undefined;
    if (!result.ok) {
      const message = 'GitHub request rejected (' + result.status + '); review permissions, branch rules or rate limits';
      if (result.status === 401) throw AppError.unauthorized(message);
      if (result.status === 403) throw AppError.forbidden(message);
      if (result.status === 404) throw AppError.notFound(message);
      if (result.status === 429 || result.status >= 500) throw AppError.unavailable(message);
      throw AppError.conflict(message);
    }
    const length = result.headers.get('content-length');
    if (length && Number(length) > 4_000_000) throw AppError.internal('GitHub response too large', 'none');
    const text = await result.text(); if (text.length > 4_000_000) throw AppError.internal('GitHub response too large', 'none');
    return text ? CollaborationInput.jsonValue(text, 'GitHub JSON response') : {};
  }
  public async list(token: string, path: string, key?: string): Promise<Record<string, unknown>[]> {
    const result: Record<string, unknown>[] = [];
    for (let page = 1; page <= 10; page++) {
      const value = await this.call(token, path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
      const rows = key ? CollaborationInput.record(value)[key] : value;
      if (!Array.isArray(rows)) throw AppError.internal('Invalid GitHub collection', 'none');
      result.push(...rows.map((item) => CollaborationInput.record(item)));
      if (rows.length < 100) return result;
    }
    throw AppError.conflict('GitHub collection exceeds safe synchronization limit');
  }
}

import { CACHE_CONTROL, EXT_MIME, HEADER, MIME } from '@attestkern/app-contracts';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { AppText } from '../../i18n/AppText.ts';
import { AppError } from '../runtime/AppError.ts';
import type { AppRequestContext } from '../runtime/RequestContext.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../services/DigestAlgorithm.ts';
import { SafeFs } from '../services/SafeFs.ts';
import { HttpErrorWriter } from './HttpErrorWriter.ts';
import type { HttpLimits } from './HttpTransportTypes.ts';
import { StaticAssetCache } from './StaticAssetCache.ts';

/** Read-only workbench assets and guarded workspace file downloads. */
export class StaticFiles {
  private readonly cache: StaticAssetCache;

  public constructor(
    private readonly webDir: string,
    private readonly workspaceRoot: (() => string) | undefined,
    limits: HttpLimits,
    private readonly errors: HttpErrorWriter,
  ) {
    this.cache = new StaticAssetCache(limits.http);
  }

  public static contentType(file: string): string {
    return EXT_MIME[extname(file)] ?? MIME.octetStream;
  }

  public static redactUrlToken(url: string): string {
    return url.replace(/([?&]token=)[^&\s]+/gu, '$1***');
  }

  public static attachmentDisposition(fileName: string): string {
    const fallback = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
    const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (character) =>
      '%' + character.charCodeAt(0).toString(16).toUpperCase());
    return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
  }

  /**
   * 静态产物根：优先 `web/dist`（开发构建，绝不把源码 index.html 当产物），
   * 其次 `webDir` 自身（桌面打包阶段把 web/dist 铺成同级的 `web/`）。
   * 两者都不存在时仍返回 `web/dist`，让 health/静态请求按原路径判缺失。
   */
  public root(): string {
    const base = resolve(this.webDir);
    const dist = join(base, 'dist');
    if (existsSync(join(dist, 'index.html'))) return dist;
    if (existsSync(join(base, 'index.html'))) return base;
    return dist;
  }

  public async serve(request: IncomingMessage, url: string, response: ServerResponse): Promise<void> {
    const cleanUrl = url.split('?')[0] ?? url;
    const relativePath = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\//, '');
    const root = this.root();
    const file = normalize(join(root, relativePath));
    const rel = relative(root, file);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    try {
      const info = await stat(file);
      if (!info.isFile()) {
        response.writeHead(404).end('Not Found');
        return;
      }
      const key = `${String(info.mtimeMs)}:${String(info.size)}`;
      let asset = this.cache.get(file);
      if (asset === undefined || asset.key !== key) {
        const raw = await readFile(file);
        asset = {
          key,
          etag: `"${createHash(DIGEST_ALGORITHM.sha1).update(raw).digest(DIGEST_ENCODING.base64)}"`,
          contentType: StaticFiles.contentType(file),
          raw,
        };
        this.cache.remember(file, asset);
      }
      const headers: Record<string, string> = {
        [HEADER.contentType]: asset.contentType,
        [HEADER.cacheControl]: relativePath.startsWith('assets/') ? CACHE_CONTROL.immutable : CACHE_CONTROL.noCache,
        ETag: asset.etag,
      };
      if (relativePath === 'index.html') {
        headers[HEADER.frameOptions] = 'DENY';
        headers['Content-Security-Policy'] = "frame-ancestors 'none'";
        headers['Referrer-Policy'] = 'no-referrer';
      }
      if (StaticAssetCache.compressible(asset)) headers.Vary = 'Accept-Encoding';
      const ifNoneMatch = request.headers['if-none-match'];
      if (typeof ifNoneMatch === 'string' && StaticAssetCache.matchesEtag(ifNoneMatch, asset.etag)) {
        response.writeHead(304, headers);
        response.end();
        return;
      }
      const encoding = StaticAssetCache.encodingFor(request, asset);
      if (encoding !== undefined) headers['Content-Encoding'] = encoding;
      const body = encoding === undefined ? asset.raw : this.cache.compressedOf(asset, encoding);
      headers['Content-Length'] = String(body.length);
      response.writeHead(200, headers);
      response.end(body);
    } catch {
      response.writeHead(404).end('Not Found');
    }
  }

  /** Stream GET /files with SafeFs path checks and no-store headers. */
  public async serveWorkspaceFile(url: string, response: ServerResponse, context: AppRequestContext): Promise<void> {
    const ws = this.workspaceRoot?.();
    if (ws === undefined || ws === '') {
      this.errors.write(response, new AppError({ code: 'unavailable', message: AppText.t('工作区未配置') }), context);
      return;
    }
    const queryStart = url.indexOf('?');
    const params = queryStart === -1 ? new URLSearchParams() : new URLSearchParams(url.slice(queryStart + 1));
    const rel = params.get('path');
    if (rel === null || rel === '') {
      this.errors.write(response, AppError.validation(AppText.t('缺少 path 查询参数')), context);
      return;
    }
    const resolved = SafeFs.safeResolve(ws, rel);
    if (!resolved.ok) {
      if (resolved.reason === 'too_large') {
        this.errors.write(response, AppError.validation(resolved.error, { reason: resolved.reason }), context, {}, 413);
        return;
      }
      const error = resolved.reason === 'outside_workspace'
        ? AppError.forbidden(resolved.error)
        : resolved.reason === 'workspace_unconfigured'
          ? new AppError({ code: 'unavailable', message: resolved.error })
          : resolved.reason === 'not_found' || resolved.reason === 'not_file'
            ? new AppError({ code: 'not_found', message: resolved.error })
            : AppError.validation(resolved.error, { reason: resolved.reason });
      this.errors.write(response, error, context);
      return;
    }
    const fileName = rel.split(/[\\/]/).pop() || 'download';
    response.writeHead(200, {
      [HEADER.contentType]: StaticFiles.contentType(rel) || MIME.octetStream,
      'Content-Length': String(resolved.size),
      'Content-Disposition': StaticFiles.attachmentDisposition(fileName),
      [HEADER.cacheControl]: CACHE_CONTROL.noStore,
    });
    try {
      await pipeline(createReadStream(resolved.target), response);
    } catch {
      response.destroy();
    }
  }
}

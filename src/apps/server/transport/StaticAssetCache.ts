import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import type { IncomingMessage } from 'node:http';
import type { HttpLimits } from './HttpTransportTypes.ts';
import type { StaticAsset } from './StaticAsset.ts';

/** Bounded asset cache (mtime:size key, lazy compression, oldest-first eviction). */
export class StaticAssetCache {
  private readonly assets = new Map<string, StaticAsset>();
  private bytes = 0;

  public constructor(private readonly limits: HttpLimits['http']) {}

  public get(file: string): StaticAsset | undefined {
    return this.assets.get(file);
  }

  public remember(file: string, asset: StaticAsset): void {
    const previous = this.assets.get(file);
    if (previous !== undefined) this.bytes -= StaticAssetCache.assetBytes(previous);
    this.assets.delete(file);
    this.assets.set(file, asset);
    this.bytes += StaticAssetCache.assetBytes(asset);
    while (
      this.assets.size > this.limits.staticCacheMaxEntries
      || this.bytes > this.limits.staticCacheMaxBytes
    ) {
      const oldest = this.assets.keys().next();
      if (oldest.done === true) break;
      const evicted = this.assets.get(oldest.value);
      if (evicted !== undefined) this.bytes -= StaticAssetCache.assetBytes(evicted);
      this.assets.delete(oldest.value);
    }
  }

  public compressedOf(asset: StaticAsset, encoding: 'br' | 'gzip'): Buffer {
    if (encoding === 'gzip') {
      if (asset.gzip === undefined) {
        asset.gzip = gzipSync(asset.raw);
        this.bytes += asset.gzip.length;
      }
      return asset.gzip;
    }
    if (asset.br === undefined) {
      asset.br = brotliCompressSync(asset.raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } });
      this.bytes += asset.br.length;
    }
    return asset.br;
  }

  public static compressible(asset: StaticAsset): boolean {
    return asset.raw.length >= 1024
      && /^(?:text\/|application\/(?:javascript|json|xml)|image\/svg\+xml)/u.test(asset.contentType);
  }

  public static encodingFor(request: IncomingMessage, asset: StaticAsset): 'br' | 'gzip' | undefined {
    if (!StaticAssetCache.compressible(asset)) return undefined;
    const accept = String(request.headers['accept-encoding'] ?? '');
    if (/\bbr\b/u.test(accept)) return 'br';
    if (/\bgzip\b/u.test(accept)) return 'gzip';
    return undefined;
  }

  public static matchesEtag(header: string, etag: string): boolean {
    return header.split(',').some((item) => item.trim().replace(/^W\//u, '') === etag);
  }

  private static assetBytes(asset: StaticAsset): number {
    return asset.raw.length + (asset.gzip?.length ?? 0) + (asset.br?.length ?? 0);
  }
}

/** Static asset bytes plus lazy gzip/brotli transforms, keyed by mtime:size. */
export interface StaticAsset {
  readonly key: string;
  readonly etag: string;
  readonly contentType: string;
  readonly raw: Buffer;
  gzip?: Buffer;
  br?: Buffer;
}

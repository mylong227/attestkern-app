import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AppError } from '../runtime/AppError.ts';

export interface BlobRef {
  readonly digest: string;
  readonly size: number;
  readonly mediaType: string;
}

/** 不可变内容寻址对象：写入后读回摘要与大小一致才算提交。 */
export class BlobStore {
  public constructor(private readonly root: string) { mkdirSync(root, { recursive: true }); }

  public put(bytes: Uint8Array, mediaType = 'application/octet-stream'): BlobRef {
    const buffer = Buffer.from(bytes);
    const digest = createHash('sha256').update(buffer).digest('hex');
    const target = this.pathOf(digest);
    if (existsSync(target)) {
      this.get({ digest, size: buffer.length, mediaType });
      return { digest, size: buffer.length, mediaType };
    }
    mkdirSync(dirname(target), { recursive: true });
    const temporary = `${target}.${String(process.pid)}.${randomUUID()}.tmp`;
    const fd = openSync(temporary, 'wx', 0o600);
    try {
      writeSync(fd, buffer, 0, buffer.length, 0);
      fsyncSync(fd);
    } catch (error) {
      try { unlinkSync(temporary); } catch { /* 保留原始失败 */ }
      throw error;
    } finally {
      closeSync(fd);
    }
    try {
      renameSync(temporary, target);
    } catch (error) {
      if (!existsSync(target)) throw error;
      try { unlinkSync(temporary); } catch { /* Windows 句柄延迟释放时保留临时文件 */ }
    }
    const ref = { digest, size: buffer.length, mediaType };
    this.get(ref);
    return ref;
  }

  public get(ref: BlobRef): Buffer {
    const target = this.pathOf(ref.digest);
    if (!existsSync(target)) throw AppError.notFound(`Blob not found: ${ref.digest}`);
    if (statSync(target).size !== ref.size) throw AppError.internal('Blob size mismatch', 'none');
    const bytes = readFileSync(target);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== ref.digest) throw AppError.internal('Blob digest mismatch', 'none');
    return bytes;
  }

  public has(digest: string): boolean { return existsSync(this.pathOf(digest)); }

  private pathOf(digest: string): string {
    if (!/^[a-f0-9]{64}$/u.test(digest)) throw AppError.validation('Invalid blob digest');
    return join(this.root, 'sha256', digest.slice(0, 2), digest.slice(2, 4), `${digest}.blob`);
  }
}

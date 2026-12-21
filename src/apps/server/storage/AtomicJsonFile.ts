import { mkdirSync, readFileSync } from 'node:fs';
import { ENV } from '@attestkern/app-contracts';
import { dirname } from 'node:path';
import { DurableFileWriter, StorageFailureInjector } from './StorageFailureInjector.ts';

/** 兼容期独立小文件适配：临时文件写入、fsync 后原子 rename；损坏文件不自动覆盖。 */
export class AtomicJsonFile {
  private static readonly writer = new DurableFileWriter(StorageFailureInjector.fromEnvironment(process.env[ENV.storageFailure]));
  public static read(path: string): unknown {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as unknown;
    } catch {
      return undefined;
    }
  }

  public static write(path: string, value: unknown): void {
    mkdirSync(dirname(path), { recursive: true });
    AtomicJsonFile.writer.write(path, `${JSON.stringify(value, null, 2)}\n`);
  }
}

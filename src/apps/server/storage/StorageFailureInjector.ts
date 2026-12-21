import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { AppError } from '../runtime/AppError.ts';

/** 故障注入点；只在显式测试/运维开关下生效，默认完全不触发。 */
export type StorageFailurePoint = 'before_write' | 'after_fsync' | 'before_rename' | 'after_commit' | 'before_outbox_publish' | 'disk_full';

/** 为存储边界提供可控故障点；没有开关时零副作用。 */
export class StorageFailureInjector {
  public constructor(private readonly point: StorageFailurePoint | undefined) {}

  public hit(point: StorageFailurePoint): void {
    if (this.point !== point) return;
    if (point === 'disk_full') throw AppError.unavailable('存储空间不足（故障注入）');
    throw AppError.aborted(`存储故障注入：${point}`);
  }

  public static fromEnvironment(value: string | undefined): StorageFailureInjector {
    const points: readonly string[] = ['before_write', 'after_fsync', 'before_rename', 'after_commit', 'before_outbox_publish', 'disk_full'];
    return new StorageFailureInjector(points.find((point) => point === value) as StorageFailurePoint | undefined);
  }
}

/**
 * 原子写协议的可故障注入实现：写临时文件 → fsync → 可选故障点 → rename。
 * 写入前故障不产生文件；rename 前故障留下临时文件但目标文件仍是旧内容。
 */
export class DurableFileWriter {
  public constructor(private readonly injector?: StorageFailureInjector) {}

  public write(path: string, content: string): void {
    this.injector?.hit('disk_full');
    this.injector?.hit('before_write');
    const temp = `${path}.${randomUUID()}.tmp`;
    let fd: number | undefined;
    try {
      fd = openSync(temp, 'wx', 0o600);
      writeFileSync(fd, content, 'utf8');
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
    } catch (error) {
      if (fd !== undefined) { try { closeSync(fd); } catch { /* preserve original */ } }
      if (existsSync(temp)) { try { unlinkSync(temp); } catch { /* preserve original */ } }
      throw error;
    }
    this.injector?.hit('after_fsync');
    this.injector?.hit('before_rename');
    renameSync(temp, path);
  }
}

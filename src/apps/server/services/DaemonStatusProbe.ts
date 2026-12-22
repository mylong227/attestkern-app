import { join } from 'node:path';
import { AttestHome } from '../../../host/kernel/util.ts';
import { DaemonPidRecord } from './DaemonPidRecord.ts';

/** Filesystem-only daemon liveness probe shared by daemon.status and CLI daemon facade. */
export class DaemonStatusProbe {
  private readonly pidFile: string;

  public constructor(opts?: { readonly pidFile?: string }) {
    this.pidFile = opts?.pidFile ?? join(AttestHome.dir(), 'daemon.pid');
  }

  public status(): { readonly running: boolean; readonly pid?: number | undefined } {
    const record = this.readRecord();
    if (record === undefined) return { running: false };
    const alive = this.isAlive(record.pid);
    return { running: alive, ...(alive ? { pid: record.pid } : {}) };
  }

  private readRecord(): { readonly pid: number } | undefined {
    return DaemonPidRecord.read(this.pidFile);
  }

  private isAlive(pid: number): boolean {
    try { process.kill(pid, 0); return true; } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  }
}

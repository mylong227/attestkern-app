import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AttestHome } from '../../../host/kernel/util.ts';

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
    if (!existsSync(this.pidFile)) return undefined;
    const raw = readFileSync(this.pidFile, 'utf8').trim();
    if (raw.startsWith('{')) {
      try {
        const parsed = JSON.parse(raw) as { pid?: unknown };
        return typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0 ? { pid: parsed.pid } : undefined;
      } catch { return undefined; }
    }
    const pid = Number.parseInt(raw, 10);
    return Number.isInteger(pid) && pid > 0 ? { pid } : undefined;
  }

  private isAlive(pid: number): boolean {
    try { process.kill(pid, 0); return true; } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  }
}

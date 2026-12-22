import { existsSync, readFileSync } from 'node:fs';

/** Validated content of the local daemon PID record. */
interface DaemonPidRecordValue {
  readonly pid: number;
  readonly startedAt?: number;
}

/** Reads canonical legacy PID text and timestamped JSON records without guessing. */
export class DaemonPidRecord {
  /** Largest positive PID accepted by Node's process.kill integer range. */
  private static readonly MAX_PID = 2_147_483_647;

  public static read(file: string): DaemonPidRecordValue | undefined {
    let raw: string;
    try {
      if (!existsSync(file)) return undefined;
      raw = readFileSync(file, 'utf8').trim();
    } catch {
      return undefined;
    }
    return raw.startsWith('{') ? this.fromJson(raw) : this.fromPlain(raw);
  }

  private static fromPlain(raw: string): DaemonPidRecordValue | undefined {
    if (!/^[1-9][0-9]*$/u.test(raw)) return undefined;
    const pid = Number(raw);
    return Number.isSafeInteger(pid) && pid <= this.MAX_PID ? { pid } : undefined;
  }

  private static fromJson(raw: string): DaemonPidRecordValue | undefined {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return undefined;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const fields = parsed as Record<string, unknown>;
    const pid = this.pidOf(fields['pid']);
    if (pid === undefined) return undefined;
    if (!Object.hasOwn(fields, 'startedAt')) return { pid };
    const startedAt = fields['startedAt'];
    if (typeof startedAt !== 'number' || !Number.isSafeInteger(startedAt) || startedAt <= 0) return undefined;
    return { pid, startedAt };
  }

  private static pidOf(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= this.MAX_PID
      ? value
      : undefined;
  }
}

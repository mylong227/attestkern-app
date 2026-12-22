import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { SecretRedactor } from '../../../../host/kernel/util.ts';
import { CorrelationContext, type CorrelationFields } from './CorrelationContext.ts';

/** 结构化日志级别（与内核 log 的 stderr 级别一致）。 */
export type RuntimeLogLevel = 'debug' | 'info' | 'warn' | 'error';

/** 可写入日志的扁平安全字段：只接受标量，避免把原始 payload/错误对象写进日志。 */
export interface RuntimeLogFields {
  readonly [key: string]: string | number | boolean | null | undefined;
}

/** 日志文件轮转与脱敏参数；非法值回落到安全默认。 */
export interface RuntimeLogWriterOptions {
  /** 日志目录（应在 ATTESTKERN_HOME 下，不写用户工作区）。 */
  readonly directory: string;
  /** 活跃日志文件名（不含路径；自动追加 `.log`）。 */
  readonly fileName?: string;
  /** 单文件大小上限（字节，缺省 4 MiB）；写满即轮转。 */
  readonly maxBytes?: number;
  /** 活跃文件 + 归档文件的总保留数（缺省 5）；超出删最旧。 */
  readonly maxFiles?: number;
  /** 归档最长保留时长（毫秒，缺省 7 天）；超过在轮转时清除。 */
  readonly maxAgeMs?: number;
  /** 事件名最大长度（字符，缺省 120）。 */
  readonly maxEventChars?: number;
  /** 单个字段值最大长度（字符，缺省 200）。 */
  readonly maxFieldChars?: number;
  /** 单条日志最多保留的扩展字段数（缺省 16）。 */
  readonly maxFields?: number;
  /** 最低写入级别（缺省 info）。 */
  readonly minLevel?: RuntimeLogLevel;
  readonly now?: () => number;
}

/** 单次写入结果；失败不向调用方抛错（日志不能拖垮业务）。 */
export interface RuntimeLogWriteResult {
  readonly written: boolean;
  readonly rotated: boolean;
  readonly reason?: 'closed' | 'below-level' | 'empty-event' | 'oversized' | 'write-failed';
}

/** 写入器当前状态摘要（诊断使用；不含日志正文）。 */
export interface RuntimeLogWriterStats {
  readonly closed: boolean;
  readonly droppedWrites: number;
  readonly rotations: number;
  readonly activePath: string;
}

interface ResolvedLogOptions {
  readonly directory: string;
  readonly activePath: string;
  readonly archivePrefix: string;
  readonly maxBytes: number;
  readonly maxFiles: number;
  readonly maxAgeMs: number;
  readonly maxEventChars: number;
  readonly maxFieldChars: number;
  readonly maxFields: number;
  readonly minLevel: RuntimeLogLevel;
}

/**
 * 有界结构化日志写入器：每行一条 JSON（NDJSON），自动按单文件大小与 UTC 日轮转，
 * 保留文件数量与归档时长均有上界。写前只接受扁平标量字段，统一脱敏并去除控制字符；
 * 原始 session/payload/错误对象不在这里落盘。写失败被吞并只返回结果，绝不抛出到业务。
 */
export class RuntimeLogWriter {
  private static readonly LEVEL_WEIGHT: Readonly<Record<RuntimeLogLevel, number>> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3,
  };
  private static readonly DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
  private static readonly DEFAULT_MAX_FILES = 5;
  private static readonly DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
  private static readonly DEFAULT_MAX_EVENT_CHARS = 120;
  private static readonly DEFAULT_MAX_FIELD_CHARS = 200;
  private static readonly DEFAULT_MAX_FIELDS = 16;
  private static readonly FORBIDDEN_FIELD_TOKENS: readonly string[] = [
    'token', 'secret', 'password', 'passwd', 'credential', 'authorization', 'cookie', 'header',
    'payload', 'body', 'prompt', 'content', 'stack', 'apikey', 'auth', 'sessiondata',
  ];
  private static readonly RESERVED_KEYS: ReadonlySet<string> = new Set([
    'ts', 'level', 'event', 'requestId', 'traceId', 'operationId', 'workspaceId',
  ]);
  private static readonly SAFE_FIELD_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/u;
  private static readonly SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

  private readonly options: ResolvedLogOptions;
  private readonly now: () => number;
  private closed = false;
  private droppedWrites = 0;
  private rotationCount = 0;
  private period: string | undefined;

  public constructor(options: RuntimeLogWriterOptions) {
    const fileName = RuntimeLogWriter.safeFileName(options.fileName ?? 'runtime');
    const directory = options.directory;
    this.options = {
      directory,
      activePath: join(directory, `${fileName}.log`),
      archivePrefix: `${fileName}-`,
      maxBytes: RuntimeLogWriter.positiveInt(options.maxBytes, RuntimeLogWriter.DEFAULT_MAX_BYTES),
      maxFiles: RuntimeLogWriter.positiveInt(options.maxFiles, RuntimeLogWriter.DEFAULT_MAX_FILES),
      maxAgeMs: RuntimeLogWriter.positiveInt(options.maxAgeMs, RuntimeLogWriter.DEFAULT_MAX_AGE_MS),
      maxEventChars: RuntimeLogWriter.bounded(
        options.maxEventChars,
        RuntimeLogWriter.DEFAULT_MAX_EVENT_CHARS,
        1_000,
      ),
      maxFieldChars: RuntimeLogWriter.bounded(
        options.maxFieldChars,
        RuntimeLogWriter.DEFAULT_MAX_FIELD_CHARS,
        2_000,
      ),
      maxFields: RuntimeLogWriter.bounded(options.maxFields, RuntimeLogWriter.DEFAULT_MAX_FIELDS, 64),
      minLevel: options.minLevel ?? 'info',
    };
    this.now = options.now ?? Date.now;
  }

  /** 写一条结构化事件；关联字段自动从 CorrelationContext 补齐。 */
  public log(level: RuntimeLogLevel, event: string, fields: RuntimeLogFields = {}): RuntimeLogWriteResult {
    try {
      return this.write(level, event, fields);
    } catch {
      // 包含注入时钟、字段枚举/读取等写前失败：日志永远不能拖垮业务。
      this.droppedWrites += 1;
      return { written: false, rotated: false, reason: 'write-failed' };
    }
  }

  /** 单次写入预检与落盘；失败统一由 log 的边界计数并转成结果。 */
  private write(level: RuntimeLogLevel, event: string, fields: RuntimeLogFields): RuntimeLogWriteResult {
    if (this.closed) return { written: false, rotated: false, reason: 'closed' };
    if (RuntimeLogWriter.LEVEL_WEIGHT[level] < RuntimeLogWriter.LEVEL_WEIGHT[this.options.minLevel]) {
      return { written: false, rotated: false, reason: 'below-level' };
    }
    const now = this.now();
    const safeEvent = RuntimeLogWriter.sanitizeText(event, this.options.maxEventChars);
    if (safeEvent === '') return { written: false, rotated: false, reason: 'empty-event' };
    const correlation = RuntimeLogWriter.safeCorrelation(CorrelationContext.current());
    const entry: Record<string, unknown> = {
      ts: new Date(now).toISOString(),
      level,
      event: safeEvent,
      ...correlation,
    };
    let accepted = 0;
    for (const [key, raw] of Object.entries(fields)) {
      if (accepted >= this.options.maxFields) break;
      if (RuntimeLogWriter.RESERVED_KEYS.has(key) || !RuntimeLogWriter.isAllowedFieldKey(key)) continue;
      const value = RuntimeLogWriter.sanitizeFieldValue(raw, this.options.maxFieldChars);
      if (value === undefined) continue;
      entry[key] = value;
      accepted += 1;
    }
    // 最后一道出口脱敏：即使调用方传入形如 `reason: 'key=...'` 的文本也不明文落盘。
    const line = `${SecretRedactor.redactText(JSON.stringify(entry))}\n`;
    const bytes = Buffer.byteLength(line, 'utf8');
    if (bytes > this.options.maxBytes) return { written: false, rotated: false, reason: 'oversized' };
    try {
      const rotated = this.rotateIfNeeded(now, bytes);
      appendFileSync(this.options.activePath, line, { encoding: 'utf8', mode: 0o600 });
      this.period = RuntimeLogWriter.dayKey(now);
      return { written: true, rotated };
    } catch {
      this.droppedWrites += 1;
      return { written: false, rotated: false, reason: 'write-failed' };
    }
  }

  /** 活跃日志路径（诊断只报路径名与计数，不读取会话内容）。 */
  public get activePath(): string {
    return this.options.activePath;
  }

  public get stats(): RuntimeLogWriterStats {
    return {
      closed: this.closed,
      droppedWrites: this.droppedWrites,
      rotations: this.rotationCount,
      activePath: this.options.activePath,
    };
  }

  /** 关闭后拒绝后续写入；同步无持久句柄，因此无定时器/文件描述符需要清理。 */
  public close(): void {
    this.closed = true;
  }

  private rotateIfNeeded(now: number, incomingBytes: number): boolean {
    const today = RuntimeLogWriter.dayKey(now);
    let size = this.currentSize();
    let existingPeriod: string | undefined;
    if (existsSync(this.options.activePath)) {
      const active = statSync(this.options.activePath);
      size = active.size;
      // An existing active file's last write identifies its period, so a fresh process rotates stale logs on its first write.
      existingPeriod = RuntimeLogWriter.dayKey(active.mtimeMs);
    }
    this.period ??= existingPeriod;
    const dayChanged = this.period !== undefined && today !== this.period;
    const sizeExceeded = size > 0 && size + incomingBytes > this.options.maxBytes;
    let rotated = false;
    if (size > 0 && (dayChanged || sizeExceeded)) {
      mkdirSync(this.options.directory, { recursive: true });
      const stamp = `${this.options.archivePrefix}${new Date(now).toISOString().replace(/[:.]/gu, '-')}`;
      // Allocate monotonically: pruning frees old suffixes, so the lowest free suffix could be pruned as "oldest".
      let lastSuffix = -1n;
      for (const name of readdirSync(this.options.directory)) {
        if (!name.startsWith(stamp) || !name.endsWith('.log')) continue;
        const tail = name.slice(stamp.length, -4);
        if (tail === '') lastSuffix = lastSuffix < 0n ? 0n : lastSuffix;
        else if (/^-[1-9]\d*$/u.test(tail)) {
          const value = BigInt(tail.slice(1));
          if (value > lastSuffix) lastSuffix = value;
        }
      }
      const target = lastSuffix < 0n
        ? join(this.options.directory, `${stamp}.log`)
        : join(this.options.directory, `${stamp}-${String(lastSuffix + 1n)}.log`);
      renameSync(this.options.activePath, target);
      rotated = true;
      this.rotationCount += 1;
      this.period = today;
      this.pruneArchives(now);
      return rotated;
    }
    if (!existsSync(this.options.activePath)) mkdirSync(this.options.directory, { recursive: true });
    return rotated;
  }

  private pruneArchives(now: number): void {
    const entries: { readonly name: string; readonly path: string; readonly mtimeMs: number }[] = [];
    for (const name of readdirSync(this.options.directory)) {
      if (!name.startsWith(this.options.archivePrefix) || !name.endsWith('.log')) continue;
      const path = join(this.options.directory, name);
      try { entries.push({ name, path, mtimeMs: statSync(path).mtimeMs }); } catch { /* concurrently removed */ }
    }
    // Old writers reused the lowest free suffix, so suffix alone cannot identify history's oldest same-stamp file.
    entries.sort((left, right) => left.mtimeMs !== right.mtimeMs
      ? right.mtimeMs - left.mtimeMs
      : RuntimeLogWriter.compareArchives(left.name, right.name, this.options.archivePrefix));
    const allowedArchives = Math.max(0, this.options.maxFiles - 1);
    let kept = 0;
    for (const { path, mtimeMs } of entries) {
      const tooOld = now - mtimeMs > this.options.maxAgeMs;
      if (tooOld || kept >= allowedArchives) {
        try {
          unlinkSync(path);
        } catch {
          // 并发清理/权限失败不影响主写入。
        }
      } else {
        kept += 1;
      }
    }
  }

  /** Newest archive first: rotation timestamps sort chronologically, collisions use numeric (not lexical) suffixes. */
  private static compareArchives(left: string, right: string, prefix: string): number {
    const parse = (name: string): readonly [string, bigint | undefined] => {
      const body = name.slice(prefix.length, -4);
      const match = /^(.*Z)(?:-([1-9]\d*))?$/u.exec(body);
      return match === null ? [body, undefined] : [match[1]!, match[2] === undefined ? 0n : BigInt(match[2])];
    };
    const [leftStamp, leftSuffix] = parse(left);
    const [rightStamp, rightSuffix] = parse(right);
    if (leftStamp !== rightStamp) return leftStamp < rightStamp ? 1 : -1;
    if (leftSuffix === undefined || rightSuffix === undefined) return left.localeCompare(right);
    return leftSuffix > rightSuffix ? -1 : leftSuffix < rightSuffix ? 1 : 0;
  }

  private static safeCorrelation(fields: CorrelationFields): CorrelationFields {
    const safe: { requestId?: string; traceId?: string; operationId?: string; workspaceId?: string } = {};
    for (const key of ['requestId', 'traceId', 'operationId', 'workspaceId'] as const) {
      const value = fields[key];
      if (typeof value === 'string' && RuntimeLogWriter.SAFE_ID.test(value)) safe[key] = value;
    }
    return safe;
  }

  private static isAllowedFieldKey(key: string): boolean {
    if (!RuntimeLogWriter.SAFE_FIELD_KEY.test(key)) return false;
    const normalized = key.toLowerCase().replace(/[_.-]/gu, '');
    return !RuntimeLogWriter.FORBIDDEN_FIELD_TOKENS.some((token) => normalized.includes(token));
  }

  private static sanitizeFieldValue(
    value: string | number | boolean | null | undefined,
    maxChars: number,
  ): string | number | boolean | null | undefined {
    if (value === undefined) return undefined;
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
    return RuntimeLogWriter.sanitizeText(value, maxChars);
  }

  private static sanitizeText(raw: string, maxChars: number): string {
    const clean = raw.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim();
    if (clean === '') return '';
    const redacted = SecretRedactor.redactText(clean);
    return redacted.length > maxChars ? redacted.slice(0, maxChars) : redacted;
  }

  private static safeFileName(raw: string): string {
    const base = basename(raw).replace(/\.log$/iu, '');
    return /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/u.test(base) ? base : 'runtime';
  }

  private currentSize(): number {
    try { return existsSync(this.options.activePath) ? statSync(this.options.activePath).size : 0; } catch { return 0; }
  }

  private static dayKey(epochMs: number): string {
    return new Date(epochMs).toISOString().slice(0, 10);
  }

  private static positiveInt(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
  }

  private static bounded(value: number | undefined, fallback: number, max: number): number {
    return Math.min(max, RuntimeLogWriter.positiveInt(value, fallback));
  }
}

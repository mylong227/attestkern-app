import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { arch, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { API_VERSION } from '../../../../Version.ts';
import type { LifecycleSnapshot } from '../../runtime/LifecycleController.ts';
import type { MetricsSnapshot } from '../Metrics.ts';
import type { RuntimeErrorRecord } from './RecentErrorBuffer.ts';
import type { RuntimeLogWriter, RuntimeLogWriterStats } from './RuntimeLogWriter.ts';

/** 配置来源与生效摘要；凭据只报是否设有，不输出值。 */
export interface DiagnosticsConfigSummary {
  readonly sources: readonly string[];
  readonly userConfigPresent: boolean;
  readonly projectConfigPresent: boolean;
  readonly autoApprove: boolean;
  readonly model: string;
  readonly providerConfigured: boolean;
  /** 凭据只报存在性；条目只含安全名称与 present/missing，不含任何凭据值。 */
  readonly access: {
    readonly api: 'present' | 'missing';
    readonly providers: readonly { readonly name: string; readonly status: 'present' | 'missing' }[];
  };
  readonly sandbox: string;
  readonly policy: Readonly<Record<string, string | boolean | number>>;
}

export interface DiagnosticsStorageSummary {
  readonly closed: boolean;
  readonly verify: {
    readonly ok: boolean;
    readonly integrity: readonly string[];
    readonly foreignKeyViolations: number;
  };
}

/** 诊断包只包含摘要与计数，不包含原始会话事件、凭据、环境变量全文或文件正文。 */
export interface DiagnosticsReport {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly version: {
    readonly app: string;
    readonly apiVersion: string;
    readonly kernel: string;
    readonly node: string;
    readonly platform: string;
    readonly arch: string;
  };
  readonly lifecycle: LifecycleSnapshot;
  readonly components: Readonly<Record<string, boolean>>;
  readonly storage: DiagnosticsStorageSummary;
  readonly config: DiagnosticsConfigSummary;
  readonly metrics: MetricsSnapshot | undefined;
  readonly observability: {
    readonly logDirectory: string;
    readonly activeLog: string | undefined;
    readonly logFiles: readonly { readonly name: string; readonly bytes: number }[];
    readonly logWriter: RuntimeLogWriterStats | undefined;
    readonly recentErrors: readonly RuntimeErrorRecord[];
    readonly errorCount: number;
    readonly otlp: 'disabled';
  };
}

/** 诊断构建时的已解析可选输入；全部经现有对象读取，不创建监听、不改存储。 */
export interface DiagnosticsInput {
  readonly runtimeHome?: string | undefined;
  readonly logsDirectory?: string | undefined;
  readonly lifecycle: LifecycleSnapshot;
  readonly storage: {
    readonly closed: boolean;
    verify(): {
      readonly ok: boolean;
      readonly integrity: readonly string[];
      readonly foreignKeyViolations: readonly unknown[];
    };
  };
  readonly config: Omit<DiagnosticsConfigSummary, 'sources'> & { readonly sources: readonly string[] };
  readonly metrics?: MetricsSnapshot | undefined;
  readonly logWriter?: RuntimeLogWriter | undefined;
  readonly recentErrors: readonly RuntimeErrorRecord[];
  readonly errorCount: number;
  readonly now?: () => number;
}

/** 汇总本地诊断数据；只读、无定时器、无外部网络导出。 */
export class DiagnosticsReportBuilder {
  private static readonly MAX_LOG_FILES = 128;
  private static readonly VERSION_FALLBACK = 'unknown';
  private static readonly DEFAULT_LOG_DIR = 'logs';

  public build(input: DiagnosticsInput): DiagnosticsReport {
    const logDirectory = input.logsDirectory ?? resolve(input.runtimeHome ?? '.', DiagnosticsReportBuilder.DEFAULT_LOG_DIR);
    const components = DiagnosticsReportBuilder.readonlyFlags(input.lifecycle.readinessComponents);
    const logWriter = input.logWriter?.stats;
    return {
      schemaVersion: 1,
      generatedAt: new Date((input.now ?? Date.now)()).toISOString(),
      version: DiagnosticsReportBuilder.versions(),
      lifecycle: { ...input.lifecycle, readinessComponents: components },
      components,
      storage: DiagnosticsReportBuilder.storage(input.storage),
      config: DiagnosticsReportBuilder.config(input.config),
      metrics: input.metrics,
      observability: {
        logDirectory,
        activeLog: input.logWriter?.activePath,
        logFiles: DiagnosticsReportBuilder.logFiles(logDirectory),
        logWriter,
        recentErrors: input.recentErrors.map((record) => ({ ...record })),
        errorCount: input.errorCount,
        otlp: 'disabled',
      },
    };
  }

  private static versions(): DiagnosticsReport['version'] {
    return {
      app: DiagnosticsReportBuilder.readVersion('@attestkern/app') ?? DiagnosticsReportBuilder.VERSION_FALLBACK,
      apiVersion: API_VERSION,
      kernel: DiagnosticsReportBuilder.readVersion('@attestkern/kernel') ?? DiagnosticsReportBuilder.VERSION_FALLBACK,
      node: process.version,
      platform: platform(),
      arch: arch(),
    };
  }

  private static readVersion(name: string): string | undefined {
    try {
      const require = createRequire(import.meta.url);
      const manifest = require.resolve(`${name}/package.json`) as string;
      const raw = JSON.parse(readFileSync(manifest, 'utf8')) as { readonly version?: unknown };
      return typeof raw.version === 'string' && raw.version.length > 0 ? raw.version : undefined;
    } catch {
      return undefined;
    }
  }

  private static storage(storage: DiagnosticsInput['storage']): DiagnosticsStorageSummary {
    try {
      const verified = storage.verify();
      return {
        closed: storage.closed,
        verify: {
          ok: verified.ok === true,
          integrity: verified.integrity.slice(0, 16).map((line) => line.slice(0, 120)),
          foreignKeyViolations: verified.foreignKeyViolations.length,
        },
      };
    } catch {
      return { closed: storage.closed, verify: { ok: false, integrity: ['verify_failed'], foreignKeyViolations: 0 } };
    }
  }

  private static config(config: DiagnosticsInput['config']): DiagnosticsConfigSummary {
    return { ...config, sources: config.sources.map((source) => source.slice(0, 120)) };
  }

  private static readonlyFlags(components: Readonly<Record<string, boolean>>): Readonly<Record<string, boolean>> {
    const out: Record<string, boolean> = {};
    for (const [name, value] of Object.entries(components)) {
      Object.defineProperty(out, name, {
        value: value === true, enumerable: true, writable: true, configurable: true,
      });
    }
    return out;
  }

  private static logFiles(directory: string): readonly { readonly name: string; readonly bytes: number }[] {
    try {
      if (!existsSync(directory)) return [];
      return readdirSync(directory)
        .filter((name) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}\.log$/u.test(name))
        .sort()
        .slice(0, DiagnosticsReportBuilder.MAX_LOG_FILES)
        .map((name) => ({ name, bytes: statSync(join(directory, name)).size }));
    } catch {
      return [];
    }
  }
}

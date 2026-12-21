import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AttestHome, SecretRedactor } from '../../../../host/kernel/util.ts';
import type { FileConfig } from '../../../../host/kernel/config.ts';
import type { LifecycleController } from '../../runtime/LifecycleController.ts';
import type { Metrics } from '../Metrics.ts';
import { DiagnosticsReportBuilder, type DiagnosticsReport } from './DiagnosticsReportBuilder.ts';
import type { RecentErrorBuffer } from './RecentErrorBuffer.ts';
import type { RuntimeLogWriter } from './RuntimeLogWriter.ts';

/** 运行中诊断所需的只读依赖；由组合根注入现有实例。 */
export interface DiagnosticsServiceDeps {
  readonly lifecycle: LifecycleController;
  readonly storage: {
    readonly closed: boolean;
    verify(): {
      readonly ok: boolean;
      readonly integrity: readonly string[];
      readonly foreignKeyViolations: readonly unknown[];
    };
  };
  readonly metrics?: Metrics | undefined;
  readonly logWriter?: RuntimeLogWriter | undefined;
  readonly errors: RecentErrorBuffer;
  readonly runtimeHome?: string | undefined;
  readonly logsDirectory?: string | undefined;
  /** 配置快照来源：files 列出配置源路径，config 为已分层加载的生效配置（只读）。 */
  readonly config: {
    readonly sources: readonly string[];
    readonly userConfigPath: string;
    readonly projectConfig?: string | undefined;
    readonly autoApprove: boolean;
    readonly load: () => FileConfig;
  };
  readonly now?: () => number;
}

/**
 * 诊断生成服务：汇总版本、组件健康、存储校验摘要、脱敏后的配置源和最近错误。
 * 不读取会话原文，不创建存储/网络连接，不导出凭据；输出由 SecretRedactor 最后再过一遍。
 */
export class DiagnosticsService {
  private readonly builder = new DiagnosticsReportBuilder();

  public constructor(private readonly deps: DiagnosticsServiceDeps) {}

  /** 为当前进程生成一份脱敏诊断报告（只读）。 */
  public generate(): DiagnosticsReport {
    const config = this.configSummary();
    const native = this.builder.build({
      ...(this.deps.runtimeHome !== undefined ? { runtimeHome: this.deps.runtimeHome } : {}),
      logsDirectory: this.deps.logsDirectory ?? this.logsDirectory(),
      lifecycle: this.deps.lifecycle.snapshot(),
      storage: this.deps.storage,
      config,
      ...(this.deps.metrics === undefined ? {} : { metrics: this.deps.metrics.snapshot() }),
      ...(this.deps.logWriter === undefined ? {} : { logWriter: this.deps.logWriter }),
      recentErrors: this.deps.errors.list(),
      errorCount: this.deps.errors.count,
      ...(this.deps.now === undefined ? {} : { now: this.deps.now }),
    });
    // 最终出口只做文本形态脱敏（不按字段名整块遮盖 metrics.tokens 等计量读数）。
    return JSON.parse(SecretRedactor.redactText(JSON.stringify(native))) as DiagnosticsReport;
  }

  /** 绑定本进程当前 AppServer 的观测依赖（缺失项由组合根按需补齐）。 */
  public static forRuntime(deps: {
    readonly lifecycle: LifecycleController;
    readonly storage: DiagnosticsServiceDeps['storage'];
    readonly metrics?: Metrics | undefined;
    readonly logWriter?: RuntimeLogWriter | undefined;
    readonly errors: RecentErrorBuffer;
    readonly runtimeHome?: string | undefined;
    readonly logsDirectory?: string | undefined;
    readonly config: DiagnosticsServiceDeps['config'];
    readonly now?: () => number;
  }): DiagnosticsService {
    return new DiagnosticsService(deps);
  }

  /** 日志目录跟随运行时归属根；显式注入的 runtimeHome 优先于环境变量。 */
  private logsDirectory(): string {
    const root = this.deps.runtimeHome === undefined ? AttestHome.dir() : resolve(this.deps.runtimeHome);
    return join(root, 'logs');
  }

  private configSummary(): {
    readonly sources: readonly string[];
    readonly userConfigPresent: boolean;
    readonly projectConfigPresent: boolean;
    readonly autoApprove: boolean;
    readonly model: string;
    readonly providerConfigured: boolean;
    readonly access: DiagnosticsReport['config']['access'];
    readonly sandbox: string;
    readonly policy: Readonly<Record<string, string | boolean | number>>;
  } {
    const paths = [this.deps.config.userConfigPath, this.deps.config.projectConfig]
      .filter((path): path is string => path !== undefined && path.trim() !== '')
      .map((path) => resolve(path));
    const sources: string[] = [...this.deps.config.sources];
    const userConfigPresent = DiagnosticsService.exists(this.deps.config.userConfigPath);
    const projectConfigPresent =
      this.deps.config.projectConfig !== undefined && DiagnosticsService.exists(this.deps.config.projectConfig);
    const file = this.loadConfig();
    const providerKeys = file.providerKeys ?? {};
    const hasKey = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';
    const api = hasKey(file.apiKey) ? ('present' as const) : ('missing' as const);
    const providers = Object.keys(providerKeys)
      .sort()
      .map((vendor) => ({
        name: DiagnosticsService.safeLabel(vendor),
        status: hasKey(providerKeys[vendor]) ? ('present' as const) : ('missing' as const),
      }));
    for (const path of paths) {
      if (sources.length >= 16) break;
      if (!sources.includes(path)) sources.push(path);
    }
    return {
      sources,
      userConfigPresent,
      projectConfigPresent,
      autoApprove: this.deps.config.autoApprove,
      model: DiagnosticsService.safeLabel(file.model ?? 'unknown'),
      providerConfigured: api === 'present' || providers.length > 0,
      access: { api, providers },
      sandbox: DiagnosticsService.safeLabel(file.sandbox ?? 'default'),
      policy: {
        reasoning: DiagnosticsService.safeLabel(file.reasoning ?? 'default'),
        locale: DiagnosticsService.safeLabel(file.locale ?? 'default'),
        hasPermissionRules: (file.permission?.rules?.length ?? 0) > 0,
        customProviderCount: file.providerPresets?.length ?? 0,
      },
    };
  }

  private loadConfig(): FileConfig {
    try {
      return this.deps.config.load();
    } catch {
      return {};
    }
  }

  private static exists(path: string | undefined): boolean {
    if (path === undefined || path.trim() === '') return false;
    try {
      return existsSync(resolve(path));
    } catch {
      return false;
    }
  }

  private static safeLabel(raw: unknown): string {
    if (typeof raw !== 'string' || raw.trim() === '') return 'unknown';
    return raw.trim().slice(0, 80).replace(/[^A-Za-z0-9_.:/@-]/gu, '_');
  }
}

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { configFile, type FileConfig } from '../../../../host/kernel/config.ts';
import { AttestHome, SecretRedactor } from '../../../../host/kernel/util.ts';
import { StorageMaintenance } from '../../storage/StorageMaintenance.ts';
import { LifecycleController } from '../../runtime/LifecycleController.ts';
import { Metrics } from '../Metrics.ts';
import type { DiagnosticsReport } from './DiagnosticsReportBuilder.ts';
import { DiagnosticsReportBuilder } from './DiagnosticsReportBuilder.ts';
import { RecentErrorBuffer } from './RecentErrorBuffer.ts';

/**
 * 无活动服务实例时的本地诊断材料：只读校验存储、读取分层配置摘要与日志文件列表。
 * 用于 CLI `diagnostics` 与仅注入运行参数的嵌入方；不创建服务器、不启动定时器。
 */
export class DiagnosticsMaterial {
  public static collect(options: {
    readonly home?: string | undefined;
    readonly workspace?: string | undefined;
    readonly configPath?: string | undefined;
  } = {}): DiagnosticsReport {
    const explicitHome = options.home === undefined ? undefined : resolve(options.home);
    const home = explicitHome ?? AttestHome.dir();
    const workspace = options.workspace !== undefined ? resolve(options.workspace) : process.cwd();
    const maintenance = new StorageMaintenance(explicitHome);
    const errors = new RecentErrorBuffer();
    const metrics = new Metrics();
    const lifecycle = new LifecycleController();
    lifecycle.markStarting();
    lifecycle.registerComponent('storage', () => {
      const inspected = maintenance.inspect();
      return inspected.exists && inspected.compatible && inspected.integrity?.ok === true;
    });
    lifecycle.markReady();
    return new DiagnosticsReportBuilder().build({
      logsDirectory: resolve(home, 'logs'),
      lifecycle: lifecycle.snapshot(),
      storage: {
        closed: false,
        verify: () => {
          const inspected = maintenance.inspect();
          const integrity = inspected.integrity;
          return {
            ok: inspected.compatible && integrity?.ok === true && integrity.foreignKeyViolations.length === 0,
            integrity: integrity?.ok === true ? integrity.integrity : [inspected.reason ?? 'verify_failed'],
            foreignKeyViolations: integrity?.foreignKeyViolations ?? [],
          };
        },
      },
      config: DiagnosticsMaterial.configOf(home, workspace, options.configPath),
      metrics: metrics.snapshot(),
      recentErrors: errors.list(),
      errorCount: errors.count,
    });
  }

  private static configOf(
    home: string,
    workspace: string,
    explicitConfig: string | undefined,
  ): {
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
    const userConfigPath = resolve(home, configFile.FILE_NAME);
    const projectCandidate = explicitConfig !== undefined ? resolve(explicitConfig) : resolve(workspace, configFile.FILE_NAME);
    const userFile = DiagnosticsMaterial.readIfPresent(userConfigPath);
    const projectFile = DiagnosticsMaterial.readIfPresent(projectCandidate);
    const file: FileConfig = { ...userFile, ...projectFile };
    const providerKeys = file.providerKeys ?? {};
    const hasKey = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';
    const api = hasKey(file.apiKey) ? ('present' as const) : ('missing' as const);
    const providers = Object.keys(providerKeys)
      .sort()
      .map((vendor) => ({
        name: DiagnosticsMaterial.safeLabel(vendor),
        status: hasKey(providerKeys[vendor]) ? ('present' as const) : ('missing' as const),
      }));
    return {
      sources: [userConfigPath, projectCandidate],
      userConfigPresent: existsSync(userConfigPath),
      projectConfigPresent: existsSync(projectCandidate),
      autoApprove: file.approval === 'auto',
      model: DiagnosticsMaterial.safeLabel(file.model ?? 'unknown'),
      providerConfigured: api === 'present' || providers.length > 0,
      access: { api, providers },
      sandbox: DiagnosticsMaterial.safeLabel(file.sandbox ?? 'default'),
      policy: {
        reasoning: DiagnosticsMaterial.safeLabel(file.reasoning ?? 'default'),
        locale: DiagnosticsMaterial.safeLabel(file.locale ?? 'default'),
        hasPermissionRules: (file.permission?.rules?.length ?? 0) > 0,
        customProviderCount: file.providerPresets?.length ?? 0,
      },
    };
  }

  private static safeLabel(raw: unknown): string {
    if (typeof raw !== 'string' || raw.trim() === '') return 'unknown';
    // Redact the full label first; a key beginning near the 80-char cutoff must not
    // be truncated into an unrecognizable prefix before reaching the redactor.
    return SecretRedactor.redactText(raw.trim()).slice(0, 80).replace(/[^A-Za-z0-9_.:/@-]/gu, '_');
  }

  private static readIfPresent(path: string): FileConfig {
    if (!existsSync(path)) return {};
    try {
      return configFile.load(path);
    } catch {
      return {};
    }
  }
}

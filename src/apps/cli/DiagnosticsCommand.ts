import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { ENV } from '@attestkern/app-contracts';
import { SecretRedactor } from '../../host/kernel/util.ts';
import { AppText } from '../i18n/AppText.ts';
import { AppError } from '../server/runtime/AppError.ts';
import { DiagnosticsMaterial } from '../server/services/observability/DiagnosticsMaterial.ts';
import type { DiagnosticsReport } from '../server/services/observability/DiagnosticsReportBuilder.ts';
import { OtlpDiagnosticsExporter } from '../server/services/observability/OtlpDiagnosticsExporter.ts';
import { DurableFileWriter, StorageFailureInjector } from '../server/storage/StorageFailureInjector.ts';
import { CliArgReader } from './CliArgReader.ts';

interface PreparedDiagnostics {
  readonly report: DiagnosticsReport;
  readonly text: string;
  readonly out: string | undefined;
  readonly otlpEndpoint: string | null;
}

/** `diagnostics` 子命令：输出脱敏本地诊断 JSON；显式 `--otlp-endpoint` 时可选 OTLP 导出。 */
export class DiagnosticsCommand {
  private static readonly USAGE = [
    '用法: attestkern diagnostics [--home DIR] [--workspace DIR] [--config FILE] [--out FILE] [--otlp-endpoint URL]',
    '  输出版本、组件健康、存储校验摘要、脱敏配置来源与最近错误。',
    '  --home DIR       指定 ATTESTKERN_HOME 归属根（隔离测试/运维）',
    '  --workspace DIR  配置摘要使用的工作区根（缺省当前目录）',
    '  --config FILE    显式项目配置文件（只读）',
    '  --out FILE       原子写入诊断 JSON（缺省输出到 stdout）；父目录按需创建',
    '  --otlp-endpoint URL  显式启用 OTLP/HTTP JSON 导出（POST <URL>/v1/logs）；默认不联网',
    '  服务端不写用户工作区。',
  ].join('\n');

  /**
   * 同步本地诊断入口（兼容既有调用方）。OTLP 是异步网络操作，显式要求
   * `--otlp-endpoint` 时由 CLI 的 `runWithOtlp` 执行，避免同步路径静默忽略导出请求。
   */
  public run(args: readonly string[]): number {
    const [action] = args;
    if (action === '--help' || action === '-h') {
      process.stdout.write(`${DiagnosticsCommand.USAGE}\n`);
      return 0;
    }
    try {
      const prepared = this.prepare(args);
      if (prepared.otlpEndpoint !== null) {
        throw AppError.validation('OTLP export requires the asynchronous CLI runner');
      }
      this.emitLocal(prepared);
      return 0;
    } catch (error) {
      return DiagnosticsCommand.fail(error);
    }
  }

  /**
   * CLI 诊断入口：无 `--otlp-endpoint` 时与 `run` 完全一致；显式给出时先校验
   * endpoint（拒绝非 HTTP(S)、凭据、查询串、片段），再生成并（可选）落盘报告，
   * 最后向 collector POST 脱敏 OTLP JSON。导出失败退出码 1，已落盘报告仍保留。
   */
  public async runWithOtlp(args: readonly string[]): Promise<number> {
    const [action] = args;
    if (action === '--help' || action === '-h') {
      process.stdout.write(`${DiagnosticsCommand.USAGE}\n`);
      return 0;
    }
    if (!args.includes('--otlp-endpoint')) return this.run(args);
    try {
      const prepared = this.prepare(args);
      if (prepared.otlpEndpoint === null) {
        throw AppError.validation('OTLP endpoint is required');
      }
      const out = prepared.out === undefined ? undefined : this.writeReportFile(prepared.out, prepared.text);
      const exported = await new OtlpDiagnosticsExporter().export(prepared.report, prepared.otlpEndpoint);
      process.stdout.write(`${JSON.stringify({
        ok: true,
        ...(out === undefined ? {} : { out }),
        otlp: { status: exported.status, bytes: exported.bytes, endpoint: exported.endpoint },
      })}\n`);
      return 0;
    } catch (error) {
      return DiagnosticsCommand.fail(error);
    }
  }

  private prepare(args: readonly string[]): PreparedDiagnostics {
    const reader = new CliArgReader(args);
    const home = reader.value('--home');
    const workspace = reader.value('--workspace');
    const configPath = reader.value('--config');
    const outFlag = args.includes('--out');
    const out = reader.value('--out');
    if ((outFlag && out === undefined) || (out !== undefined && out.trim() === '')) {
      throw AppError.validation(AppText.t('路径不能为空'));
    }
    const otlpFlag = args.includes('--otlp-endpoint');
    const rawOtlp = reader.value('--otlp-endpoint');
    if (otlpFlag && (rawOtlp === undefined || rawOtlp.trim() === '')) {
      throw AppError.validation('OTLP endpoint is required');
    }
    const otlpEndpoint = rawOtlp === undefined || rawOtlp.trim() === ''
      ? null
      : OtlpDiagnosticsExporter.endpointOf(rawOtlp).toString();
    const report = DiagnosticsMaterial.collect({
      ...(home === undefined ? {} : { home: resolve(home) }),
      ...(workspace === undefined ? {} : { workspace: resolve(workspace) }),
      ...(configPath === undefined ? {} : { configPath: resolve(configPath) }),
    });
    const text = `${SecretRedactor.redactText(JSON.stringify(report, null, 2))}\n`;
    return { report, text, out: out === undefined ? undefined : out.trim(), otlpEndpoint };
  }

  private emitLocal(prepared: PreparedDiagnostics): void {
    if (prepared.out === undefined) {
      process.stdout.write(prepared.text);
      return;
    }
    const out = this.writeReportFile(prepared.out, prepared.text);
    process.stdout.write(`${JSON.stringify({ ok: true, out })}\n`);
  }

  private writeReportFile(out: string, text: string): string {
    const outputPath = resolve(out);
    mkdirSync(dirname(outputPath), { recursive: true });
    const injector = StorageFailureInjector.fromEnvironment(process.env[ENV.storageFailure]);
    new DurableFileWriter(injector).write(outputPath, text);
    return outputPath;
  }

  private static fail(error: unknown): number {
    const normalized = AppError.fromUnknown(error);
    process.stderr.write(`${JSON.stringify({ ok: false, code: normalized.appCode, message: SecretRedactor.redactText(normalized.message) })}\n`);
    return 1;
  }
}

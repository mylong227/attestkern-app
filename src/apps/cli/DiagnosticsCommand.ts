import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { ENV } from '@attestkern/app-contracts';
import { SecretRedactor } from '../../host/kernel/util.ts';
import { AppText } from '../i18n/AppText.ts';
import { AppError } from '../server/runtime/AppError.ts';
import { DiagnosticsMaterial } from '../server/services/observability/DiagnosticsMaterial.ts';
import { DurableFileWriter, StorageFailureInjector } from '../server/storage/StorageFailureInjector.ts';
import { CliArgReader } from './CliArgReader.ts';

/** `diagnostics` 子命令：输出脱敏本地诊断 JSON，不连接网络、不读取会话内容。 */
export class DiagnosticsCommand {
  private static readonly USAGE = [
    '用法: attestkern diagnostics [--home DIR] [--workspace DIR] [--config FILE] [--out FILE]',
    '  输出版本、组件健康、存储校验摘要、脱敏配置来源与最近错误。',
    '  --home DIR       指定 ATTESTKERN_HOME 归属根（隔离测试/运维）',
    '  --workspace DIR  配置摘要使用的工作区根（缺省当前目录）',
    '  --config FILE    显式项目配置文件（只读）',
    '  --out FILE       原子写入诊断 JSON（缺省输出到 stdout）；父目录按需创建',
    '  服务端不写用户工作区。',
  ].join('\n');

  public run(args: readonly string[]): number {
    const [action] = args;
    if (action === '--help' || action === '-h') {
      process.stdout.write(`${DiagnosticsCommand.USAGE}\n`);
      return 0;
    }
    const reader = new CliArgReader(args);
    const home = reader.value('--home');
    const workspace = reader.value('--workspace');
    const configPath = reader.value('--config');
    const out = reader.value('--out');
    try {
      if ((args.includes('--out') && out === undefined) || (out !== undefined && out.trim() === '')) {
        throw AppError.validation(AppText.t('路径不能为空'));
      }
      const report = DiagnosticsMaterial.collect({
        ...(home === undefined ? {} : { home: resolve(home) }),
        ...(workspace === undefined ? {} : { workspace: resolve(workspace) }),
        ...(configPath === undefined ? {} : { configPath: resolve(configPath) }),
      });
      const text = `${SecretRedactor.redactText(JSON.stringify(report, null, 2))}\n`;
      if (out === undefined) {
        process.stdout.write(text);
      } else {
        const outputPath = resolve(out);
        mkdirSync(dirname(outputPath), { recursive: true });
        const injector = StorageFailureInjector.fromEnvironment(process.env[ENV.storageFailure]);
        new DurableFileWriter(injector).write(outputPath, text);
        process.stdout.write(`${JSON.stringify({ ok: true, out: outputPath })}\n`);
      }
      return 0;
    } catch (error) {
      const normalized = AppError.fromUnknown(error);
      process.stderr.write(`${JSON.stringify({ ok: false, code: normalized.appCode, message: SecretRedactor.redactText(normalized.message) })}\n`);
      return 1;
    }
  }
}

import { resolve } from 'node:path';
import { SecretRedactor } from '../../host/kernel/util.ts';
import { AppError } from '../server/runtime/AppError.ts';
import { DiagnosticsMaterial } from '../server/services/observability/DiagnosticsMaterial.ts';
import { CliArgReader } from './CliArgReader.ts';

/** `diagnostics` 子命令：输出脱敏本地诊断 JSON，不连接网络、不读取会话内容。 */
export class DiagnosticsCommand {
  private static readonly USAGE = [
    '用法: attestkern diagnostics [--home DIR] [--workspace DIR] [--config FILE] [--out FILE]',
    '  输出版本、组件健康、存储校验摘要、脱敏配置来源与最近错误。',
    '  --home DIR       指定 ATTESTKERN_HOME 归属根（隔离测试/运维）',
    '  --workspace DIR  配置摘要使用的工作区根（缺省当前目录）',
    '  --config FILE    显式项目配置文件（只读）',
    '  诊断 JSON 输出到 stdout；重定向到文件即可留存，服务端不写用户工作区。',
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
    try {
      const report = DiagnosticsMaterial.collect({
        ...(home === undefined ? {} : { home: resolve(home) }),
        ...(workspace === undefined ? {} : { workspace: resolve(workspace) }),
        ...(configPath === undefined ? {} : { configPath: resolve(configPath) }),
      });
      const text = `${SecretRedactor.redactText(JSON.stringify(report, null, 2))}\n`;
      process.stdout.write(text);
      return 0;
    } catch (error) {
      const normalized = AppError.fromUnknown(error);
      process.stderr.write(`${JSON.stringify({ ok: false, code: normalized.appCode, message: SecretRedactor.redactText(normalized.message) })}\n`);
      return 1;
    }
  }
}

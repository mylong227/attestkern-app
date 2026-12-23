import { resolve } from 'node:path';
import { AppError } from '../server/runtime/AppError.ts';
import { StorageMaintenance } from '../server/storage/StorageMaintenance.ts';
import { CliArgReader } from './CliArgReader.ts';
import { AppText } from '../i18n/AppText.ts';

/**
 * storage 子命令：status / verify / backup / migrate / restore / prune。
 * 路径经 --home 显式隔离；缺省使用 ATTESTKERN_HOME 的归属根。
 */
export class StorageCommand {
  private static readonly USAGE = [
    '用法: attestkern storage <status|verify|backup|migrate|restore|prune> [选项]',
    '  status   只读查看 schema 版本、迁移摘要和待执行迁移',
    '  verify   只读校验数据库完整性与外键',
    '  backup   [--to PATH] 在线备份当前存储',
    '  migrate  [--dry-run] 前向迁移（真实迁移前自动快照）',
    '  restore  --from PATH 无活跃所有者时校验并恢复',
    '  prune    无活跃所有者时按保留策略清理已发布 outbox、过期幂等键与终态操作事件',
    '  公共选项: --home DIR 指定 ATTESTKERN_HOME（隔离测试/运维）',
  ].join('\n');

  public async run(args: readonly string[]): Promise<number> {
    const [action, ...rest] = args;
    if (action === undefined || action === '--help' || action === '-h') {
      process.stdout.write(`${StorageCommand.USAGE}\n`);
      return action === undefined ? 2 : 0;
    }
    const reader = new CliArgReader(rest);
    const home = reader.value('--home');
    const maintenance = new StorageMaintenance(home === undefined ? undefined : resolve(home));
    try {
      if (action === 'status') {
        const status = maintenance.status();
        process.stdout.write(
          `${JSON.stringify({ ok: true, status: { ...status, pendingMigrations: status.pendingMigrations.map((item) => ({ version: item.version, name: item.name, checksum: item.checksum })) } }, null, 2)}\n`,
        );
        return 0;
      }
      if (action === 'verify') {
        const result = maintenance.verify();
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return result.ok ? 0 : 1;
      }
      if (action === 'backup') {
        const to = reader.value('--to');
        const result = await maintenance.backup(to === undefined ? undefined : resolve(to));
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return result.ok ? 0 : 1;
      }
      if (action === 'migrate') {
        const result = maintenance.migrate({ dryRun: reader.has('--dry-run') });
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return result.ok ? 0 : 1;
      }
      if (action === 'restore') {
        const from = reader.value('--from');
        if (from === undefined) {
          process.stderr.write(AppText.t('restore 需要 --from PATH') + '\n');
          return 2;
        }
        const result = await maintenance.restore(resolve(from));
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return result.ok ? 0 : 1;
      }
      if (action === 'prune') {
        const result = maintenance.prune();
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return result.ok ? 0 : 1;
      }
      process.stderr.write(`未知 storage 操作：${action}\n${StorageCommand.USAGE}\n`);
      return 2;
    } catch (error) {
      const normalized = AppError.fromUnknown(error);
      process.stderr.write(`${JSON.stringify({ ok: false, code: normalized.appCode, message: normalized.message })}\n`);
      return 1;
    }
  }
}

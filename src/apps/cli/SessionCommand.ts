import { AppText } from '../i18n/AppText.ts';
/**
 * session 子命令（SessionCommand）——列出工作区会话日志（session list）+
 * 跨机器搬运（session export / import，U3 平台互操作，2026-10-31）。
 *
 * 从原 CliDataCmds 抽出，行为逐字节等价；只依赖 CliArgReader，不依赖命令继承链，可单测。
 */

import { join } from 'node:path';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { CliArgReader } from './CliArgReader.ts';
import { SessionStorageLocation } from '../../host/kernel/maintenance.ts';
import { SessionTransfer } from './SessionTransfer.ts';
import { JsonlStorage } from '../../host/kernel/adapters-misc.ts';
import { SessionArchive } from '../server/services/session/SessionArchive.ts';
import { log } from '../../host/kernel/util.ts';

/** session 子命令：列出工作区会话日志文件（session list），输出 id / 事件数 / 修改时间摘要。 */
export class SessionCommand {
  /**
   * 执行 session 子命令。
   * @param args 子命令参数（已去掉 `session`，首元素为子命令名）。
   * @returns 进程退出码（0 成功 / 2 用法错误 / 1 执行失败）。
   */
  public async run(args: readonly string[]): Promise<number> {
    const sub = args[0];
    if (sub !== 'list' && sub !== 'export' && sub !== 'import') {
      process.stdout.write(
        AppText.t('用法:\n') +
          '  attestkern session list [--storage-dir DIR]\n' +
          '  attestkern session export <sessionId> [--storage-dir DIR] [--out FILE] [--format attestkern|claude-code]\n' +
          '  attestkern session import <FILE> [--storage-dir DIR]\n',
      );
      return 2;
    }
    if (sub === 'export') return await this.runExport(args.slice(1));
    if (sub === 'import') return await this.runImport(args.slice(1));
    // 与写入方同源（不再自己写一份 `homedir()` 拼接；见 SessionStorageLocation 的实测事故说明）。
    const dir = SessionStorageLocation.resolve(
      process.cwd(),
      new CliArgReader(args).value('--storage-dir'),
    );
    // 检查点快照不是会话（合成 id，拷贝了源会话的 session_meta 会混进列表）——与
    // sessions.list 同一份判定（SessionArchive.isSyntheticId）。
    const names = (await readdir(dir)).filter(
      (name) =>
        name.endsWith('.jsonl') && !SessionArchive.isSyntheticId(name.replace(/\.jsonl$/, '')),
    );
    if (names.length === 0) {
      process.stdout.write(AppText.t('（无会话文件）\n'));
      return 0;
    }
    for (const name of names) {
      await this.describe(join(dir, name), name);
    }
    return 0;
  }

  /**
   * `session export <id> [--out FILE] [--format attestkern|claude-code]`：
   * 把会话事件导出为可搬运文件（attestkern 信封无损 / claude-code 最小文本投影）。
   * @param args 子命令参数（不含 `export`）。
   * @returns 进程退出码：缺会话 id 为 2；会话不存在或写盘失败为 1。
   */
  private async runExport(args: readonly string[]): Promise<number> {
    const reader = new CliArgReader(args);
    const sessionId = reader.at(0);
    if (sessionId === undefined || sessionId.trim() === '') {
      process.stdout.write(
        AppText.t('用法: attestkern session export <sessionId> [--out FILE] [--format attestkern|claude-code]\n'),
      );
      return 2;
    }
    const format = reader.value('--format') ?? 'attestkern';
    if (format !== 'attestkern' && format !== 'claude-code') {
      process.stderr.write(`✗ 未知导出格式 "${format}"（只支持 attestkern / claude-code）\n`);
      return 2;
    }
    const dir = SessionStorageLocation.resolve(process.cwd(), reader.value('--storage-dir'));
    const storage = new JsonlStorage(dir);
    let envelope;
    try {
      envelope = await SessionTransfer.exportSession(storage, sessionId.trim());
    } catch (error) {
      process.stderr.write(
        `✗ 导出失败：${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    }
    const body =
      format === 'claude-code'
        ? SessionTransfer.renderClaudeCode(envelope)
        : `${JSON.stringify(envelope, null, 2)}\n`;
    if (body.trim() === '') {
      process.stderr.write(AppText.t('✗ 会话没有可导出的文本事件（空会话或全为工具事件）\n'));
      return 1;
    }
    const out = reader.value('--out');
    if (out !== undefined && out.trim() !== '') {
      await writeFile(out.trim(), body, 'utf8');
      process.stdout.write(`已导出 ${sessionId}（${format}）→ ${out.trim()}\n`);
    } else {
      process.stdout.write(body);
    }
    return 0;
  }

  /**
   * `session import <FILE>`：导入可搬运会话文件为**新会话**（自动识别 attestkern / claude-code 形态）。
   * @param args 子命令参数（不含 `import`）。
   * @returns 进程退出码：缺文件参数为 2；读文件/解析/落盘失败为 1。
   */
  private async runImport(args: readonly string[]): Promise<number> {
    const reader = new CliArgReader(args);
    const file = reader.at(0);
    if (file === undefined || file.trim() === '') {
      process.stdout.write(AppText.t('用法: attestkern session import <FILE> [--storage-dir DIR]\n'));
      return 2;
    }
    let text: string;
    try {
      text = await readFile(file.trim(), 'utf8');
    } catch (error) {
      process.stderr.write(
        `✗ 读不到导入文件：${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    }
    const dir = SessionStorageLocation.resolve(process.cwd(), reader.value('--storage-dir'));
    const newSessionId = `sess_imp${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
    let parsed;
    try {
      parsed = SessionTransfer.parseImport(text, {
        workspace: process.cwd(),
        sessionId: newSessionId,
      });
    } catch (error) {
      process.stderr.write(
        `✗ 导入失败：${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    }
    const storage = new JsonlStorage(dir);
    try {
      await SessionTransfer.importSession(storage, parsed.events, newSessionId);
    } catch (error) {
      process.stderr.write(
        `✗ 落盘失败：${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    }
    log.info('session.import.done', {
      sessionId: newSessionId,
      source: parsed.source,
      skipped: parsed.skipped,
    });
    process.stdout.write(
      `已导入 ${parsed.events.length} 个事件（来源 ${parsed.source}` +
        (parsed.skipped > 0 ? `，跳过 ${String(parsed.skipped)} 行非文本/未知行` : '') +
        `）→ 新会话 ${newSessionId}\n`,
    );
    return 0;
  }

  /**
   * 输出单个会话文件的摘要行（会话 id / 事件数 / 修改时间）。
   * @param file 会话文件绝对路径。
   * @param name 文件名（会话 id 兜底用）。
   * @returns 无返回值。
   */
  private async describe(file: string, name: string): Promise<void> {
    const content = await readFile(file, 'utf8');
    const lines = content.split('\n').filter((line) => line.trim() !== '');
    // 单个坏文件（首行半截写入 / 手工损坏）不应拖垮整批 session list：
    // 与 SessionFileScanner 的坏行跳过策略一致：语法损坏或首行非对象记录／无效 sessionId
    // 都退回文件名并标注，不把数组或对象强转成终端标识。
    let sessionId: string | undefined;
    let rawId: unknown;
    let unreadable = false;
    if (lines[0] !== undefined) {
      try {
        const first: unknown = JSON.parse(lines[0]);
        if (first === null || typeof first !== 'object' || Array.isArray(first)) {
          unreadable = true;
        } else {
          rawId = (first as Record<string, unknown>)['sessionId'];
        }
      } catch {
        unreadable = true;
      }
    }
    if (typeof rawId === 'string' && rawId.trim() !== '') sessionId = rawId;
    else if (rawId !== undefined) unreadable = true;
    const displayId = sessionId ?? name.replace('.jsonl', '');
    const info = await stat(file);
    const mark = unreadable ? AppText.t('(首行无法解析)') : '';
    process.stdout.write(
      `${displayId}\t${lines.length} 事件\t${info.mtime.toISOString()}${mark ? `\t${mark}` : ''}\n`,
    );
  }
}

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it, vi } from 'vitest';
import { SessionCommand } from '../src/apps/cli/SessionCommand.ts';

describe('session list 对损坏会话文件的健壮性', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('单个首行损坏的会话文件不应中断整批列表，正常文件仍能列出', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'attestkern-session-list-'));
    const corruptName = 'corrupt-session.jsonl';
    const goodName = 'good-session.jsonl';
    // 半截写入的首行：JSON.parse 会抛错。
    writeFileSync(join(dir, corruptName), '{"sessionId":"broken"\n', 'utf8');
    // 正常首行 + 一个事件行。
    writeFileSync(
      join(dir, goodName),
      '{"type":"session_meta","sessionId":"good-id"}\n{"type":"message"}\n',
      'utf8',
    );

    const chunks: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      chunks.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);

    const code = await new SessionCommand().run(['list', '--storage-dir', dir]);
    const output = chunks.join('');

    assert.equal(code, 0, '坏文件不应拖垮整个命令');
    assert.ok(spy.mock.calls.length > 0, '应有摘要输出');
    assert.ok(output.includes('good-id'), '正常会话的 id 应被列出');
    assert.ok(output.includes('(首行无法解析)'), '损坏文件应带可读标注而非静默跳过');
    assert.ok(output.includes(corruptName.replace('.jsonl', '')), '损坏文件用文件名兜底显示');
  });
});

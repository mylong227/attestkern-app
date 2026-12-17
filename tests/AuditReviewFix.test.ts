// audit 模块 review 修复回归（模块 9 的 6 条 Info 中可测的 4 条）。
// 钉住 4 项修复：①报告原子写 + 往返 verify；②超限文件读入前 stat 拒绝；
// ③detector 对普通 JSONL 的预筛（不误判信封）；④ClaudeCode tool_result 文件路径真去重。
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AuditReportStore } from '../src/apps/audit/AuditReportStore.ts';
import { AuditReportBuilder } from '../src/apps/audit/AuditReportBuilder.ts';
import { AuditReportVerifier } from '../src/apps/audit/AuditReportVerifier.ts';
import { AuditSourceLoader } from '../src/apps/audit/AuditSourceLoader.ts';
import { AuditSourceDetector } from '../src/apps/audit/AuditSourceDetector.ts';
import { ClaudeCodeParser } from '../src/apps/audit/ClaudeCodeParser.ts';
import type { AuditLoadedSource, AuditReport } from '../src/apps/audit/AuditTypes.ts';

/** 构造一份最小但结构完整的报告（经真实 builder 上链，可被 verifier 复核）。 */
function makeReport(): AuditReport {
  const source = {
    path: 'session.jsonl',
    sha256: 'a'.repeat(64),
    result: {
      format: 'attestkern',
      sessionId: 's-review-fix',
      workspace: '/work',
      model: null,
      startedAt: '2026-12-17T00:00:00.000Z',
      endedAt: '2026-12-17T00:00:01.000Z',
      records: [
        {
          ts: '2026-12-17T00:00:00.000Z',
          kind: 'user',
          title: 'user',
          text: 'hello',
        },
      ],
      tokens: null,
      unrecognized: 0,
    },
  } as unknown as AuditLoadedSource;
  return new AuditReportBuilder().build(source, { generatorVersion: 'test' });
}

test('Info-1 报告原子写：落盘无 .tmp 残留，read 往返一致且链可复核', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-atomic-'));
  try {
    const store = new AuditReportStore();
    const report = makeReport();
    const path = join(dir, 'nested', 'report.json');
    store.write(report, 'json', path);
    // 原子写完成后临时文件应已被 rename，不残留。
    assert.deepEqual(readdirSync(join(dir, 'nested')), ['report.json']);
    const back = store.read(path);
    assert.equal(back.format, 'json');
    assert.equal(back.report.schema, report.schema);
    assert.equal(back.report.records.length, report.records.length);
    assert.equal(new AuditReportVerifier().verify(back.report).ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Info-2 超限文件在读入前被 stat 拒绝（不把 GB 级文件读进内存）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-limit-'));
  try {
    const loader = new AuditSourceLoader();
    // 造一个仅 1024 字节的文件，但把上限临时压到 16 字节，验证 stat 预检先于 read 触发。
    const path = join(dir, 'big.jsonl');
    writeFileSync(path, 'x'.repeat(1024), 'utf8');
    const original = AuditSourceLoader.MAX_BYTES;
    (AuditSourceLoader as unknown as { MAX_BYTES: number }).MAX_BYTES = 16;
    try {
      assert.throws(() => loader.load(path), (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        return message.includes('超过 16 字节上限');
      });
    } finally {
      (AuditSourceLoader as unknown as { MAX_BYTES: number }).MAX_BYTES = original;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Info-3 detector 预筛：普通 JSONL 不误判为信封，真信封仍识别为 attestkern', () => {
  const detector = new AuditSourceDetector();
  // 普通 JSONL：以 `{` 开头但不含 session.v1 标记 → 不应被 envelopeOf 当成信封。
  const plain = '{"type":"summary","summary":"a"}\n{"type":"user","payload":{"text":"hi"}}\n';
  const plainFormat = detector.detect(plain);
  assert.equal(plainFormat, 'claude-code'); // 走逐行识别，summary 行命中 claude-code
  // 真信封：含标记 → 识别为 attestkern。
  const envelope = JSON.stringify({
    format: 'attestkern.session.v1',
    events: [{ type: 'session_meta', payload: { workspace: '/work' } }],
  });
  assert.equal(detector.detect(envelope), 'attestkern');
});

test('Info-4 ClaudeCode tool_result 文件路径真去重：同一路径多字段只记一次', () => {
  const line = {
    type: 'user',
    sessionId: 's-dedup',
    cwd: '/work',
    timestamp: '2026-12-17T00:00:00.000Z',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'ok' }],
    },
    toolUseResult: {
      filePath: 'src/a.ts',
      path: 'src/a.ts',
      file_path: './src/a.ts',
    },
  };
  const result = new ClaudeCodeParser().parse(JSON.stringify(line) + '\n');
  const toolResult = result.records.find((r) => r.kind === 'tool_result');
  assert.ok(toolResult !== undefined, '应产出 tool_result 记录');
  const files = (toolResult as unknown as { files?: readonly string[] }).files;
  assert.ok(files !== undefined, 'tool_result 应带 files');
  assert.equal(files.length, 1, '同一路径经 filePath/path/file_path 规范化后只记一次');
});

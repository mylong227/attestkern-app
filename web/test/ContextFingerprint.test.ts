// 上下文快照内容指纹判据（2026-11-28 S-2 稳定化）：
//  · 同内容 ⇒ 同指纹（tick 重取的新对象不影响 memo 复用）；
//  · 面板渲染的任一字段变化 ⇒ 指纹变（构成/来源/缓存命中/内核策略/压缩切点/便签/错误）；
//  · 面板不渲染的字段变化 ⇒ 指纹不变（collectedAt / threadId / handoff.source）；
//  · 2026-12-26 新版渲染全部便签 + 摘要正文 + 审计计数 + 触发信号，指纹必须同步覆盖这些字段。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { contextFingerprintOf } from '../src/ui/models/ContextFingerprint.ts';
import type { ContextStudioSnapshotLike, HandoffNoteLike } from '../src/types/Models.ts';

/** 造一份基线快照（形状对齐 types/models.ts 的 Like 接口）。 */
function snapshotOf(overrides: Partial<ContextStudioSnapshotLike> = {}): ContextStudioSnapshotLike {
  return {
    threadId: 's1',
    report: {
      threadId: 's1',
      windowTokens: 100000,
      usedTokens: 40000,
      percent: 40,
      rows: [
        { key: 'systemPrompt', label: '系统', tokens: 12000, percent: 30 },
        { key: 'messages', label: '对话', tokens: 20000, percent: 50 },
        { key: 'systemTools', label: '工具', tokens: 8000, percent: 20 },
      ],
      mcpToolCount: 2,
      systemToolCount: 12,
      source: 'measured',
      cache: { promptTokens: 90000, cachedPromptTokens: 45000, calls: 20, hitRate: 50 },
      collectedAt: '2026-11-28T00:00:00.000Z',
    },
    kernel: {
      retrievalContext: { mode: 'bm25', rewriter: 'off', rerank: 'off' },
      semanticRecall: { requested: false, active: false, degraded: false },
      contextPolicy: { shapersAggressive: false, compactionForce: false },
    },
    compactions: [],
    handoff: [],
    handoffAvailable: true,
    collectedAt: '2026-11-28T00:00:00.000Z',
    ...overrides,
  };
}

test('指纹：同内容（不同引用、不同 collectedAt）⇒ 同指纹', () => {
  const a = contextFingerprintOf(snapshotOf());
  const b = contextFingerprintOf(
    snapshotOf({ collectedAt: '2026-11-28T00:01:00.000Z', report: { ...snapshotOf().report, collectedAt: '2026-11-28T00:01:00.000Z' } }),
  );
  assert.strictEqual(a, b, '内容没变（哪怕引用与采集时间变了）必须同指纹');
});

test('指纹：面板渲染字段变化 ⇒ 指纹变（逐字段抽样）', () => {
  const base = contextFingerprintOf(snapshotOf());
  const cases: Partial<ContextStudioSnapshotLike>[] = [
    { report: { ...snapshotOf().report, usedTokens: 40001 } },
    { report: { ...snapshotOf().report, percent: 41 } },
    { report: { ...snapshotOf().report, source: 'estimated' } },
    { report: { ...snapshotOf().report, cache: { ...snapshotOf().report.cache, hitRate: 51 } } },
    { report: { ...snapshotOf().report, rows: [{ key: 'systemPrompt', label: '系统', tokens: 12001, percent: 30 }, ...snapshotOf().report.rows.slice(1)] } },
    { report: { ...snapshotOf().report, rows: [{ key: 'systemPrompt', label: '系统提示词', tokens: 12000, percent: 30 }, ...snapshotOf().report.rows.slice(1)] } },
    { kernel: { ...snapshotOf().kernel, semanticRecall: { ...snapshotOf().kernel.semanticRecall, degraded: true } } },
    { kernel: { ...snapshotOf().kernel, retrievalContext: { ...snapshotOf().kernel.retrievalContext, rerank: 'model' } } },
    { kernel: { ...snapshotOf().kernel, retrievalContext: { ...snapshotOf().kernel.retrievalContext, maxTokens: 601 } } },
    { compactions: [{ at: '2026-11-28T01:00:00.000Z', turnIndex: 3, compactedUpTo: 20, headHash: 'aa', summary: '摘要', auditRecorded: false }] },
    { handoff: [{ id: 'h1', text: '下一步 B', tags: [], createdAt: '2026-11-28T01:00:00.000Z', source: 'agent' }] },
    { handoffAvailable: false },
    { error: '事件流不可读' },
  ];
  for (let i = 0; i < cases.length; i++) {
    assert.notEqual(
      contextFingerprintOf(snapshotOf(cases[i]!)),
      base,
      `第 ${String(i)} 组渲染字段变化必须改变指纹`,
    );
  }
});

test('指纹：面板不渲染的字段变化 ⇒ 指纹不变（threadId / collectedAt / 便签来源）', () => {
  const base = contextFingerprintOf(snapshotOf());
  const thread = contextFingerprintOf(snapshotOf({ threadId: 'OTHER' }));
  assert.strictEqual(thread, base, 'threadId 不在面板渲染面，不进指纹');
  const sourceChanged = contextFingerprintOf(
    snapshotOf({
      handoff: [
        { id: 'h1', text: '下一步 B', tags: [], createdAt: '2026-11-28T01:00:00.000Z', source: 'user' },
      ],
    }),
  );
  const sourceBase = contextFingerprintOf(
    snapshotOf({
      handoff: [
        { id: 'h1', text: '下一步 B', tags: [], createdAt: '2026-11-28T01:00:00.000Z', source: 'agent' },
      ],
    }),
  );
  assert.strictEqual(sourceChanged, sourceBase, '便签来源未渲染，不进指纹');
});

test('指纹：JSON 元组序列化，便签文本 / 标签里的分隔符不会制造碰撞', () => {
  const d1 = '2026-12-26T01:00:00.000Z';
  const d2 = '2026-12-26T02:00:00.000Z';
  const twoNotes: HandoffNoteLike[] = [
    { id: 'a', text: 'x', tags: [], createdAt: d1, source: 'user' },
    { id: 'b', text: 'y', tags: [], createdAt: d2, source: 'agent' },
  ];
  const oneNoteWithSeparators: HandoffNoteLike[] = [
    { id: 'a', text: `x~~${d1}|b~y`, tags: [], createdAt: d2, source: 'user' },
  ];
  assert.notEqual(
    contextFingerprintOf(snapshotOf({ handoff: oneNoteWithSeparators })),
    contextFingerprintOf(snapshotOf({ handoff: twoNotes })),
    '正文里的 | 和 ~ 不能拼出与两条便签相同的指纹',
  );
  assert.notEqual(
    contextFingerprintOf(
      snapshotOf({ handoff: [{ id: 'a', text: 'x', tags: ['a,b'], createdAt: d1, source: 'user' }] }),
    ),
    contextFingerprintOf(
      snapshotOf({ handoff: [{ id: 'a', text: 'x', tags: ['a', 'b'], createdAt: d1, source: 'user' }] }),
    ),
    '单个含 comma 的标签不能与两个标签的数组碰撞',
  );
});

test('指纹：全量便签与压缩证据都是渲染面（旧条目、标签、摘要同长替换、审计计数、信号）', () => {
  const older: HandoffNoteLike = { id: 'h0', text: '旧便签', tags: ['handoff'], createdAt: '2026-11-27T00:00:00.000Z', source: 'user' };
  const newer: HandoffNoteLike = { id: 'h1', text: '下一步 B', tags: [], createdAt: '2026-11-28T01:00:00.000Z', source: 'agent' };
  const handoffBase = contextFingerprintOf(snapshotOf({ handoff: [older, newer] }));
  const changedOlder = contextFingerprintOf(
    snapshotOf({ handoff: [{ ...older, text: '换了内容的旧便签' }, newer] }),
  );
  const changedTags = contextFingerprintOf(
    snapshotOf({ handoff: [{ ...older, tags: ['handoff', 'focus'] }, newer] }),
  );
  assert.notStrictEqual(changedOlder, handoffBase, '更旧便签现在也渲染，正文变化必须更新');
  assert.notStrictEqual(changedTags, handoffBase, '便签标签现在也渲染，标签变化必须更新');

  const mark = {
    at: '2026-11-28T01:00:00.000Z',
    turnIndex: 3,
    compactedUpTo: 20,
    headHash: 'blake3:aa',
    summary: '摘要甲',
    auditRecorded: true,
    audit: { ok: true, missing: [] as string[], checked: { editedFiles: 2, commands: 3, openTodos: 1 } },
    signals: { budgetRatio: 0.8, turns: 10, toolResultShare: 0.5, repetitionRate: 0.1, combinedWouldTrigger: true },
  };
  const evidenceBase = contextFingerprintOf(snapshotOf({ compactions: [mark] }));
  const variants = [
    { ...mark, summary: '摘要乙' },
    { ...mark, audit: { ...mark.audit, missing: ['缺少待办'], checked: { editedFiles: 2, commands: 3, openTodos: 1 } } },
    { ...mark, audit: { ...mark.audit, checked: { editedFiles: 3, commands: 3, openTodos: 1 } } },
    { ...mark, signals: { ...mark.signals, budgetRatio: 0.81 } },
    { ...mark, signals: { ...mark.signals, turns: 11 } },
    { ...mark, signals: { ...mark.signals, combinedWouldTrigger: false } },
  ];
  for (let i = 0; i < variants.length; i += 1) {
    assert.notEqual(
      contextFingerprintOf(snapshotOf({ compactions: [variants[i]!] })),
      evidenceBase,
      `压缩证据变体 ${String(i)} 属于渲染面，必须更新指纹`,
    );
  }
});

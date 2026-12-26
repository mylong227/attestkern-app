// 上下文快照数据等价比较判据（S-2 稳定化；取代旧的内容指纹串）：
//  · 同内容（新引用、不同 collectedAt / threadId）⇒ 视为等价，上游复用旧快照；
//  · 面板渲染的任一字段变化 ⇒ 不等价（构成/来源/缓存命中/内核策略/压缩切点/便签/错误）；
//  · 不渲染的字段变化 ⇒ 仍视为等价（collectedAt / threadId / handoff.source / cache.calls）；
//  · 逐字段对比不会像分隔符拼接那样碰撞，也不产生整段序列化副本。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { isSameContextSnapshotData } from '../src/ui/models/ContextSnapshotStability.ts';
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

test('同内容（新引用、不同 collectedAt / threadId）⇒ 复用旧引用', () => {
  assert.equal(isSameContextSnapshotData(snapshotOf(), snapshotOf()), true);
  const base = snapshotOf();
  const same = snapshotOf({
    threadId: 'OTHER',
    collectedAt: '2026-11-28T00:01:00.000Z',
    report: { ...base.report, collectedAt: '2026-11-28T00:01:00.000Z' },
  });
  assert.equal(isSameContextSnapshotData(base, same), true, '内容没变，新对象与采集时间不能打穿引用稳定');
});

test('面板渲染字段变化 ⇒ 不等价（逐字段抽样）', () => {
  const base = snapshotOf();
  const cases: Partial<ContextStudioSnapshotLike>[] = [
    { report: { ...base.report, usedTokens: 40001 } },
    { report: { ...base.report, percent: 41 } },
    { report: { ...base.report, source: 'estimated' } },
    { report: { ...base.report, cache: { ...base.report.cache, hitRate: 51 } } },
    { report: { ...base.report, rows: [{ ...base.report.rows[0]!, tokens: 12001 }, ...base.report.rows.slice(1)] } },
    { report: { ...base.report, rows: [{ ...base.report.rows[0]!, label: '系统提示词' }, ...base.report.rows.slice(1)] } },
    { kernel: { ...base.kernel, semanticRecall: { ...base.kernel.semanticRecall, degraded: true } } },
    { kernel: { ...base.kernel, retrievalContext: { ...base.kernel.retrievalContext, rerank: 'model' } } },
    { kernel: { ...base.kernel, retrievalContext: { ...base.kernel.retrievalContext, maxTokens: 601 } } },
    { compactions: [{ at: '2026-11-28T01:00:00.000Z', turnIndex: 3, compactedUpTo: 20, headHash: 'aa', summary: '摘要', auditRecorded: false }] },
    { handoff: [{ id: 'h1', text: '下一步 B', tags: [], createdAt: '2026-11-28T01:00:00.000Z', source: 'agent' }] },
    { handoffAvailable: false },
    { error: '事件流不可读' },
  ];
  for (let index = 0; index < cases.length; index += 1) {
    assert.equal(
      isSameContextSnapshotData(base, snapshotOf(cases[index]!)),
      false,
      `第 ${String(index)} 组渲染字段变化必须判为不等价`,
    );
  }
});

test('面板不渲染的字段变化 ⇒ 仍等价（threadId / collectedAt / 便签来源）', () => {
  const base = snapshotOf();
  assert.equal(isSameContextSnapshotData(base, snapshotOf({ threadId: 'OTHER' })), true);
  const note: HandoffNoteLike = {
    id: 'h1',
    text: '下一步 B',
    tags: [],
    createdAt: '2026-11-28T01:00:00.000Z',
    source: 'agent',
  };
  assert.equal(
    isSameContextSnapshotData(
      snapshotOf({ handoff: [note] }),
      snapshotOf({ handoff: [{ ...note, source: 'user' }] }),
    ),
    true,
    '便签来源未渲染，不参与等价比较',
  );
});

test('逐字段比较：正文 / 标签里的分隔符不会制造碰撞', () => {
  const d1 = '2026-12-26T01:00:00.000Z';
  const d2 = '2026-12-26T02:00:00.000Z';
  const twoNotes: HandoffNoteLike[] = [
    { id: 'a', text: 'x', tags: [], createdAt: d1, source: 'user' },
    { id: 'b', text: 'y', tags: [], createdAt: d2, source: 'agent' },
  ];
  const oneNoteWithSeparators: HandoffNoteLike[] = [
    { id: 'a', text: `x~~${d1}|b~y`, tags: [], createdAt: d2, source: 'user' },
  ];
  assert.equal(
    isSameContextSnapshotData(
      snapshotOf({ handoff: oneNoteWithSeparators }),
      snapshotOf({ handoff: twoNotes }),
    ),
    false,
    '正文里的 | 和 ~ 不能让一条便签与两条便签判为等价',
  );
  assert.equal(
    isSameContextSnapshotData(
      snapshotOf({ handoff: [{ id: 'a', text: 'x', tags: ['a,b'], createdAt: d1, source: 'user' }] }),
      snapshotOf({ handoff: [{ id: 'a', text: 'x', tags: ['a', 'b'], createdAt: d1, source: 'user' }] }),
    ),
    false,
    '标签按数组逐项比较，不按逗号拼接',
  );
});

test('全量便签与压缩证据都是渲染面（旧条目、标签、摘要同长替换、审计计数、信号）', () => {
  const older: HandoffNoteLike = { id: 'h0', text: '旧便签', tags: ['handoff'], createdAt: '2026-11-27T00:00:00.000Z', source: 'user' };
  const newer: HandoffNoteLike = { id: 'h1', text: '下一步 B', tags: [], createdAt: '2026-11-28T01:00:00.000Z', source: 'agent' };
  const handoffBase = snapshotOf({ handoff: [older, newer] });
  assert.equal(
    isSameContextSnapshotData(handoffBase, snapshotOf({ handoff: [{ ...older, text: '换了内容的旧便签' }, newer] })),
    false,
    '更旧便签现在也渲染，正文变化必须判为不等价',
  );
  assert.equal(
    isSameContextSnapshotData(handoffBase, snapshotOf({ handoff: [{ ...older, tags: ['handoff', 'focus'] }, newer] })),
    false,
    '便签标签现在也渲染，标签变化必须判为不等价',
  );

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
  const evidenceBase = snapshotOf({ compactions: [mark] });
  const variants = [
    { ...mark, summary: '摘要乙' },
    { ...mark, audit: { ...mark.audit, missing: ['缺少待办'], checked: { editedFiles: 2, commands: 3, openTodos: 1 } } },
    { ...mark, audit: { ...mark.audit, checked: { editedFiles: 3, commands: 3, openTodos: 1 } } },
    { ...mark, signals: { ...mark.signals, budgetRatio: 0.81 } },
    { ...mark, signals: { ...mark.signals, turns: 11 } },
    { ...mark, signals: { ...mark.signals, combinedWouldTrigger: false } },
  ];
  for (let index = 0; index < variants.length; index += 1) {
    assert.equal(
      isSameContextSnapshotData(evidenceBase, snapshotOf({ compactions: [variants[index]!] })),
      false,
      `压缩证据变体 ${String(index)} 属于渲染面，必须判为不等价`,
    );
  }
});

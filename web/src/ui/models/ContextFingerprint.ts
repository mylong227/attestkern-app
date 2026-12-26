// 上下文快照的内容指纹（2026-11-28 S-2 稳定化）。
//
// 为什么需要：ContextMode 的快照每 300ms tick 重取一次，服务端每次都回**新对象**——
// 内容没变引用也变，面板整树陪跑重渲染（构成条/数字每 tick 跳变一次）。
// 指纹把「内容是否真的变了」变成一个可比较的字符串：内容没变 ⇒ 上游可以复用旧引用，
// 下游 memo 分区天然跳过。指纹覆盖的是**会影响面板数据内容的渲染字段**——渲染读不到的
// 字段不进指纹（否则无关字段会压住真实变化）。
//
// 2026-12-26：新版上下文页把「全部便签 / 摘要正文 / 审计计数 / 触发信号 / 检索预算」都渲染出来，
// 指纹同步补齐这些字段；threadId 不参与。collectedAt 虽然显示在「更新于」，但每 tick 都会换新值，
// 故意不进指纹：UI 从 stable 快照读它，只有内容变化时一起更新，避免时间戳抖动打穿 memo。
// 纯函数、零 React：node 直测（web/test/ContextFingerprint.test.ts）。

import type { ContextStudioSnapshotLike } from '../../types/Models.ts';

/**
 * 计算上下文快照的内容指纹：覆盖全部数据渲染字段（构成/缓存命中/内核策略/压缩切点/便签）；
 * 纯采集时间戳 collectedAt 故意排除（见文件头）。
 * @param snapshot 上下文快照
 * @returns 指纹串（同内容恒同串；任一渲染字段变化即变）
 */
export function contextFingerprintOf(snapshot: ContextStudioSnapshotLike): string {
  const parts: string[] = [
    snapshot.error ?? '',
    snapshot.report.source,
    String(snapshot.report.usedTokens),
    String(snapshot.report.windowTokens),
    String(snapshot.report.percent),
    ...snapshot.report.rows.map((row) => `${row.key ?? 'other'}:${row.label}:${row.tokens}:${row.percent}`),
    String(snapshot.report.cache.calls),
    snapshot.report.cache.hitRate === undefined ? '-' : String(snapshot.report.cache.hitRate),
    snapshot.kernel.retrievalContext.mode,
    snapshot.kernel.retrievalContext.rewriter,
    snapshot.kernel.retrievalContext.rerank,
    String(snapshot.kernel.retrievalContext.maxSnippets ?? '-'),
    String(snapshot.kernel.retrievalContext.maxTokens ?? '-'),
    snapshot.kernel.semanticRecall.requested ? 'r1' : 'r0',
    snapshot.kernel.semanticRecall.active ? 'a1' : 'a0',
    snapshot.kernel.semanticRecall.degraded ? 'd1' : 'd0',
    snapshot.kernel.contextPolicy.shapersAggressive ? 's1' : 's0',
    snapshot.kernel.contextPolicy.compactionForce ? 'c1' : 'c0',
    snapshot.kernel.contextPolicy.cacheGuardFloor === undefined
      ? '-'
      : String(snapshot.kernel.contextPolicy.cacheGuardFloor),
    snapshot.handoffAvailable ? 'h1' : 'h0',
    ...snapshot.handoff.map((note) =>
      [note.id, note.text, note.tags.join(','), note.createdAt].join('~'),
    ),
    String(snapshot.compactions.length),
    ...snapshot.compactions.map((mark) =>
      [
        mark.at,
        String(mark.turnIndex),
        String(mark.compactedUpTo),
        mark.headHash,
        mark.summary,
        mark.audit === undefined
          ? 'no-audit'
          : [
              String(mark.audit.ok),
              mark.audit.missing.join(','),
              String(mark.audit.checked.editedFiles),
              String(mark.audit.checked.commands),
              String(mark.audit.checked.openTodos),
            ].join('~'),
        mark.signals === undefined
          ? 'no-signals'
          : [
              String(mark.signals.budgetRatio),
              String(mark.signals.turns),
              String(mark.signals.toolResultShare),
              String(mark.signals.repetitionRate),
              String(mark.signals.combinedWouldTrigger),
            ].join('~'),
      ].join('~'),
    ),
  ];
  return parts.join('|');
}

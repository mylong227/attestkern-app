// 上下文快照的内容指纹（2026-11-28 S-2 稳定化）。
//
// 为什么需要：ContextMode 的快照会在会话 tick 后重取，服务端每次都回**新对象**——
// 内容没变引用也变，面板整树陪跑重渲染（构成条/数字每 tick 跳变一次）。
// 指纹把「内容是否真的变了」变成一个可比较的字符串：内容没变 ⇒ 上游可以复用旧引用，
// 下游 memo 分区天然跳过。指纹覆盖的是**会影响面板数据内容的渲染字段**——渲染读不到的
// 字段不进指纹（否则无关字段会压住真实变化）。
//
// 2026-12-26：新版上下文页渲染「全部便签 / 摘要正文 / 审计计数 / 触发信号 / 检索预算」，
// 指纹同步补齐这些字段；threadId 不参与。collectedAt 故意不进指纹：ContextMode 取当前
// 原始快照的 collectedAt 格式化为本地时分（HH:mm）传给主卡；同分钟内字符串不变，跨分钟才
// 刷新「更新于」，不让秒级采集时间打穿内容区 memo。
//
// 2026-12-26 CR：所有片段用 JSON 数组序列化，正文 / 标签 / 摘要中的 `|`、`~`、`,` 等
// 分隔符不再制造碰撞（内容未变才复用旧快照，正是本指纹存在的意义）。
// 纯函数、零 React：node 直测（web/test/ContextFingerprint.test.ts）。

import type { ContextStudioSnapshotLike } from '../../types/Models.ts';

/**
 * 计算上下文快照的内容指纹：覆盖全部数据渲染字段（构成/缓存命中/内核策略/压缩切点/便签）；
 * 纯采集时间戳 collectedAt 故意排除（见文件头）。
 * @param snapshot 上下文快照
 * @returns 指纹串（同内容恒同串；任一渲染字段变化即变）
 */
export function contextFingerprintOf(snapshot: ContextStudioSnapshotLike): string {
  const material = [
    snapshot.error ?? '',
    snapshot.report.source,
    snapshot.report.usedTokens,
    snapshot.report.windowTokens,
    snapshot.report.percent,
    snapshot.report.rows.map((row) => [row.key ?? 'other', row.label, row.tokens, row.percent]),
    snapshot.report.cache.calls,
    snapshot.report.cache.hitRate ?? null,
    snapshot.kernel.retrievalContext.mode,
    snapshot.kernel.retrievalContext.rewriter,
    snapshot.kernel.retrievalContext.rerank,
    snapshot.kernel.retrievalContext.maxSnippets ?? null,
    snapshot.kernel.retrievalContext.maxTokens ?? null,
    snapshot.kernel.semanticRecall.requested,
    snapshot.kernel.semanticRecall.active,
    snapshot.kernel.semanticRecall.degraded,
    snapshot.kernel.contextPolicy.shapersAggressive,
    snapshot.kernel.contextPolicy.compactionForce,
    snapshot.kernel.contextPolicy.cacheGuardFloor ?? null,
    snapshot.handoffAvailable,
    snapshot.handoff.map((note) => [note.id, note.text, note.tags, note.createdAt]),
    snapshot.compactions.map((mark) => [
      mark.at,
      mark.turnIndex,
      mark.compactedUpTo,
      mark.headHash,
      mark.summary,
      mark.audit === undefined
        ? null
        : [
            mark.audit.ok,
            mark.audit.missing,
            mark.audit.checked.editedFiles,
            mark.audit.checked.commands,
            mark.audit.checked.openTodos,
          ],
      mark.signals === undefined
        ? null
        : [
            mark.signals.budgetRatio,
            mark.signals.turns,
            mark.signals.toolResultShare,
            mark.signals.repetitionRate,
            mark.signals.combinedWouldTrigger,
          ],
    ]),
  ];
  return JSON.stringify(material);
}

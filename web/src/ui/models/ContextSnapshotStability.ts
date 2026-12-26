// 上下文快照的内容等价比较（替代旧的内容指纹串，2026-12-26 CR 性能修复）。
//
// 为什么不再拼指纹：旧实现每次快照都要把全部便签正文、摘要、审计计数和信号拼成一个长串
// （JSON.stringify 后约 0.4MB 文本的微基准比旧拼接慢约 3 倍）。现在直接逐字段比较：
// 相同内容 ⇒ 复用旧引用，让四个 React.memo 分区跳过重渲染；有差异时在第一个差异处短路。
// 纯数据比较、零 React：node 直测（web/test/ContextSnapshotStability.test.ts）。
//
// 只比较会影响面板渲染的数据字段：threadId / collectedAt 不参与（时间另由最新原始快照计算），
// 便签 source、压缩 auditRecorded 等不渲染字段也不参与；这与旧指纹一样保证内容不变即稳定。
// 2026-12-26 CR：字段一一对比，不存在正文 / 标签分隔符碰撞，也不产生整段序列化副本。

import type {
  CompactionMarkLike,
  ContextCacheStat,
  ContextStudioSnapshotLike,
  ContextUsageReport,
  HandoffNoteLike,
  KernelContextViewLike,
} from '../../types/Models.ts';

/** 字符串数组逐项相等（tags / missing 列表）。 */
function isSameStringList(previous: readonly string[], next: readonly string[]): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    if (previous[index] !== next[index]) return false;
  }
  return true;
}

/** 缓存统计只有命中率参与渲染（缓存守卫行与徽标语义）；calls / promptTokens 不参与。 */
function isSameCache(previous: ContextCacheStat, next: ContextCacheStat): boolean {
  return Object.is(previous.hitRate, next.hitRate);
}

/** 用量报告与六类明细逐字段相等（source / used / window / percent / 行标签与数值 / hitRate）。 */
function isSameReport(previous: ContextUsageReport, next: ContextUsageReport): boolean {
  if (
    previous.source !== next.source ||
    !Object.is(previous.usedTokens, next.usedTokens) ||
    !Object.is(previous.windowTokens, next.windowTokens) ||
    !Object.is(previous.percent, next.percent) ||
    !isSameCache(previous.cache, next.cache) ||
    previous.rows.length !== next.rows.length
  ) {
    return false;
  }
  for (let index = 0; index < previous.rows.length; index += 1) {
    const a = previous.rows[index]!;
    const b = next.rows[index]!;
    if (
      a.key !== b.key ||
      a.label !== b.label ||
      !Object.is(a.tokens, b.tokens) ||
      !Object.is(a.percent, b.percent)
    ) {
      return false;
    }
  }
  return true;
}

/** 内核上下文策略视图逐字段相等（检索供给 / 语义召回 / 降档阶梯 / 缓存守卫）。 */
function isSameKernel(previous: KernelContextViewLike, next: KernelContextViewLike): boolean {
  const a = previous.retrievalContext;
  const b = next.retrievalContext;
  if (
    a.mode !== b.mode ||
    a.rewriter !== b.rewriter ||
    a.rerank !== b.rerank ||
    !Object.is(a.maxSnippets, b.maxSnippets) ||
    !Object.is(a.maxTokens, b.maxTokens) ||
    previous.semanticRecall.requested !== next.semanticRecall.requested ||
    previous.semanticRecall.active !== next.semanticRecall.active ||
    previous.semanticRecall.degraded !== next.semanticRecall.degraded ||
    previous.contextPolicy.shapersAggressive !== next.contextPolicy.shapersAggressive ||
    previous.contextPolicy.compactionForce !== next.contextPolicy.compactionForce ||
    !Object.is(previous.contextPolicy.cacheGuardFloor, next.contextPolicy.cacheGuardFloor)
  ) {
    return false;
  }
  return true;
}

/** 一条交接便签的渲染字段相等（id 是 React key；来源字段不渲染，不参与）。 */
function isSameHandoff(previous: HandoffNoteLike, next: HandoffNoteLike): boolean {
  return (
    previous.id === next.id &&
    previous.text === next.text &&
    previous.createdAt === next.createdAt &&
    isSameStringList(previous.tags, next.tags)
  );
}

/** 一条压缩记录的渲染字段相等（摘要正文、审计证据与触发信号都参与）。 */
function isSameCompaction(previous: CompactionMarkLike, next: CompactionMarkLike): boolean {
  if (
    previous.at !== next.at ||
    previous.turnIndex !== next.turnIndex ||
    previous.compactedUpTo !== next.compactedUpTo ||
    previous.headHash !== next.headHash ||
    previous.summary !== next.summary
  ) {
    return false;
  }
  if (previous.audit === undefined || next.audit === undefined) {
    if (previous.audit !== next.audit) return false;
  } else if (
    previous.audit.ok !== next.audit.ok ||
    !isSameStringList(previous.audit.missing, next.audit.missing) ||
    previous.audit.checked.editedFiles !== next.audit.checked.editedFiles ||
    previous.audit.checked.commands !== next.audit.checked.commands ||
    previous.audit.checked.openTodos !== next.audit.checked.openTodos
  ) {
    return false;
  }
  if (previous.signals === undefined || next.signals === undefined) {
    if (previous.signals !== next.signals) return false;
  } else if (
    !Object.is(previous.signals.budgetRatio, next.signals.budgetRatio) ||
    previous.signals.turns !== next.signals.turns ||
    !Object.is(previous.signals.toolResultShare, next.signals.toolResultShare) ||
    !Object.is(previous.signals.repetitionRate, next.signals.repetitionRate) ||
    previous.signals.combinedWouldTrigger !== next.signals.combinedWouldTrigger
  ) {
    return false;
  }
  return true;
}

/**
 * 判断两份上下文快照的数据渲染面是否等价；等价即复用旧引用，避免 tick 刷新带动整树重渲染。
 * @param previous 上一次稳定的快照
 * @param next 本次 RPC 返回的新快照
 * @returns 所有渲染字段相等时为 true
 */
export function isSameContextSnapshotData(
  previous: ContextStudioSnapshotLike,
  next: ContextStudioSnapshotLike,
): boolean {
  if (previous === next) return true;
  if (
    (previous.error ?? '') !== (next.error ?? '') ||
    previous.handoffAvailable !== next.handoffAvailable ||
    !isSameReport(previous.report, next.report) ||
    !isSameKernel(previous.kernel, next.kernel) ||
    previous.handoff.length !== next.handoff.length ||
    previous.compactions.length !== next.compactions.length
  ) {
    return false;
  }
  for (let index = 0; index < previous.handoff.length; index += 1) {
    if (!isSameHandoff(previous.handoff[index]!, next.handoff[index]!)) return false;
  }
  for (let index = 0; index < previous.compactions.length; index += 1) {
    if (!isSameCompaction(previous.compactions[index]!, next.compactions[index]!)) return false;
  }
  return true;
}

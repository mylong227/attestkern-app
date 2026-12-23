import { AppText } from '../../../i18n/AppText.ts';
import { invalidateEventsCache } from '../session/SessionEventsCache.ts';
import { ContextAssembler, ContextCompactor } from '../../../../host/kernel/context.ts';
import type { SessionEvent, ToolDefinition } from '../../../../host/kernel/contracts.ts';
import { Id } from '../../../../host/kernel/util.ts';
import { CompactionStateCodec } from '../../../../host/kernel/context.ts';
import { COMPACTION_FAILURE } from '@attestkern/app-contracts';
import type { CompactionFailureCode } from '@attestkern/app-contracts';

/** 单次手动压缩的结果。 */
interface ContextCompactionResult {
  readonly ok: true;
  /** 被折叠的消息数（内核游标）。 */
  readonly compactedUpTo: number;
  /** 写入事件流的压缩摘要（人类可读）。 */
  readonly summary: string;
  /** 追加压缩游标后的事件总数。 */
  readonly eventCount: number;
}

/** 手动压缩失败。 */
export interface ContextCompactionFailure {
  readonly ok: false;
  readonly code: CompactionFailureCode;
  readonly message: string;
}

/** 手动压缩结果联合。 */
export type ContextCompactionOutcome = ContextCompactionResult | ContextCompactionFailure;

/** 手动压缩依赖。 */
export interface ContextCompactionDeps {
  /** 会话事件纯读入口。 */
  readonly events: (threadId: string) => Promise<readonly SessionEvent[]>;
  /** 会话事件全量保存入口（写回压缩游标）。 */
  readonly save: (threadId: string, events: readonly SessionEvent[]) => Promise<void>;
  /** 取得与回合执行共用的会话锁，失败表示会话正忙。 */
  readonly tryAcquire: (threadId: string) => boolean | Promise<boolean>;
  /** 写回前核对跨进程 fencing；缺省兼容纯单测。 */
  readonly guard?: ((threadId: string) => void) | undefined;
  /** 释放本次压缩持有的会话执行锁。 */
  readonly release: (threadId: string) => void;
  /** 基础常驻系统片段。 */
  readonly fragments: () => readonly string[];
  /** 当前可见工具（固定开销口径与真实请求一致）。 */
  readonly tools: () => readonly ToolDefinition[];
  /** 当前模型窗口 token。 */
  readonly windowTokens: () => number;
  /** 显式压缩预算（配置 compactionMaxTokens；未配置时按窗口自动）。 */
  readonly maxTokens?: number | undefined;
  /** 保留最近消息数（配置 compactionKeepRecent；缺省 6）。 */
  readonly keepRecent?: number | undefined;
  /** 确定性无损收缩（配置 compactionDeterministicShrink；缺省 true）。 */
  readonly deterministicShrink?: boolean | undefined;
  /** 便签端口（压缩摘要自动带上最新一条）。 */
  readonly scratchpad?:
    | {
        readonly name: string;
        recent(k?: number): readonly { id: string; at: string; text: string; tags?: readonly string[] }[];
        latest(): { id: string; at: string; text: string; tags?: readonly string[] } | undefined;
        append(
          text: string,
          tags?: readonly string[],
        ): { id: string; at: string; text: string; tags?: readonly string[] } | undefined;
        clear(): void;
      }
    | undefined;
  /** 存储物理位置（附件水合根；可选）。 */
  readonly storageLocation?: string | undefined;
}

/**
 * 手动压缩服务（`context.compact` RPC 后端）。
 *
 * 只在**空闲会话**上执行：用内核 `ContextAssembler` 把事件投影成消息，调用
 * `ContextCompactor.compact(..., force=true)`（确定性摘要，零模型调用），再把
 * `ATTESTKERN_COMPACTION_V1` 游标作为 system 事件写回存档。下一次续跑由 `StepContextBuilder`
 * 恢复游标并复用摘要——因此这不是「只改 UI 的假压缩」。
 *
 * 边界：运行中的回合禁止压缩（会与 write-behind / 内存事件流竞争）；不压缩空会话；
 * 保存失败时不留下半条事件（全量 save 是原子写）。
 */
export class ContextCompactionService {
  /** 依赖。 */
  private readonly deps: ContextCompactionDeps;

  /**
   * @param deps 事件 / 保存 / 工具 / 窗口 / 便签
   */
  public constructor(deps: ContextCompactionDeps) {
    this.deps = deps;
  }

  /**
   * 强制压缩一个空闲会话。
   * @param threadId 会话 id。
   * @returns 压缩结果或判别失败；不抛异常。
   */
  public async compactOf(threadId: string): Promise<ContextCompactionOutcome> {
    if (threadId === '') {
      return ContextCompactionService.fail(COMPACTION_FAILURE.noSession, AppText.t('先选择一个会话，再执行压缩。'));
    }
    if (!(await this.deps.tryAcquire(threadId))) {
      return ContextCompactionService.fail(
        COMPACTION_FAILURE.sessionRunning,
        AppText.t('会话正在运行，不能手动压缩；等本轮结束后再试。'),
      );
    }
    try {
      return await this.compactLocked(threadId);
    } finally {
      this.deps.release(threadId);
    }
  }

  /** 整个读、压缩、写回过程必须持有与回合执行相同的会话锁。 */
  private async compactLocked(threadId: string): Promise<ContextCompactionOutcome> {
    let events: readonly SessionEvent[];
    try {
      events = await this.deps.events(threadId);
    } catch (error) {
      return ContextCompactionService.fail(
        COMPACTION_FAILURE.failed,
        `事件流不可读：${error instanceof Error ? error.message : String(error)}。`,
      );
    }
    if (events.length === 0) {
      return ContextCompactionService.fail(COMPACTION_FAILURE.noop, AppText.t('会话没有可压缩的事件。'));
    }
    const windowTokens = this.deps.windowTokens();
    const compactor = new ContextCompactor({
      maxTokens: this.deps.maxTokens ?? 8000,
      keepRecent: this.deps.keepRecent ?? 6,
      deterministicShrink: this.deps.deterministicShrink ?? true,
      ...(this.deps.maxTokens === undefined ? { contextWindowTokens: windowTokens } : {}),
      ...(this.deps.scratchpad !== undefined ? { scratchpad: this.deps.scratchpad } : {}),
    });
    const messages = new ContextAssembler(
      this.deps.fragments(),
      this.deps.storageLocation,
      windowTokens,
    ).build(events);
    let result;
    try {
      result = await compactor.compact(
        messages,
        undefined,
        { tools: this.deps.tools() },
        true,
      );
    } catch (error) {
      return ContextCompactionService.fail(
        COMPACTION_FAILURE.failed,
        `压缩失败：${error instanceof Error ? error.message : String(error)}。`,
      );
    }
    if (result.compacted !== true || result.state === undefined) {
      return ContextCompactionService.fail(
        COMPACTION_FAILURE.noop,
        result.degraded === true
          ? AppText.t('压缩摘要降级，未写入游标；请稍后重试。')
          : AppText.t('内核没有产生可写入的压缩游标（可能没有可折叠历史）。'),
      );
    }
    const state = result.state;
    const next = ContextCompactionService.nextSeq(events);
    if (next === undefined) {
      return ContextCompactionService.fail(
        COMPACTION_FAILURE.failed,
        AppText.t('事件序号无效或已到上限，未写入压缩游标。'),
      );
    }
    const marker: SessionEvent = {
      id: Id.id('evt'),
      sessionId: threadId,
      type: 'system',
      timestamp: new Date().toISOString(),
      ...(next.seq === undefined ? {} : { seq: next.seq }),
      payload: { content: CompactionStateCodec.encode(state) },
    };
    try {
      this.deps.guard?.(threadId);
      await this.deps.save(threadId, [...events, marker]);
    } catch (error) {
      return ContextCompactionService.fail(
        COMPACTION_FAILURE.persistFailed,
        `压缩游标写回失败：${error instanceof Error ? error.message : String(error)}。`,
      );
    }
    // 写回成功即失效读档缓存：否则 30s TTL 内 threads.get/搜索仍读旧帧，UI 看不到压缩游标。
    invalidateEventsCache(threadId);
    return {
      ok: true,
      compactedUpTo: state.compactedUpTo,
      summary: state.summary,
      eventCount: events.length + 1,
    };
  }

  /**
   * 下一条事件序号。
   * @param events 现有事件。
   * @returns 有编号的合法历史返回 next= max(seq)+1；全缺省时返回无 seq 的空标记；非法或到上限为 undefined。
   */
  private static nextSeq(events: readonly SessionEvent[]): { readonly seq?: number } | undefined {
    let max = 0;
    let numbered = false;
    for (const event of events) {
      if (event.seq === undefined) continue;
      if (!Number.isSafeInteger(event.seq) || event.seq < 0) return undefined;
      numbered = true;
      if (event.seq > max) max = event.seq;
    }
    if (!numbered) return {};
    return max < Number.MAX_SAFE_INTEGER ? { seq: max + 1 } : undefined;
  }

  /**
   * 构造失败。
   * @param code 错误码
   * @param message 可读原因
   * @returns 失败
   */
  private static fail(
    code: ContextCompactionFailure['code'],
    message: string,
  ): ContextCompactionFailure {
    return { ok: false, code, message };
  }
}

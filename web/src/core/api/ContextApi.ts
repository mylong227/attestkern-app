// context 域 API（W4 域拆分，2026-11-21）：方法自 ApiClient 原样迁移，宿主从 ApiClient 换成 transport 注入。
// this.rpc 字面量形态保留（apiClientParity 判据按字面量提取，提取源已同步改为 core/api/ 目录）。
import { RPC } from '@attestkern/app-contracts';
import type { ApiTransport } from './RpcTransport.ts';

/** context 域的 RPC 面。 */
export class ContextApi {
  /** 共享传输（ApiClient 本体：统一 JSON-RPC 入口 + 错误分类 + 鉴权头）。 */
  private readonly rpc: ApiTransport;

  /** @param rpc 共享传输。 */
  public constructor(rpc: ApiTransport) {
    this.rpc = rpc;
  }

  /**
   * 上下文容量报告：六类 token 分解 + 窗口占比 + 提示缓存命中率。
   * @param threadId 当前会话 id；未选会话时省略，由服务端回落到正在跑的会话。
   */
  public contextUsage(threadId?: string): Promise<import('../../types/Models.ts').ContextUsageReport> {
    return this.rpc(RPC.context.usage, threadId === undefined || threadId === '' ? {} : { threadId });
  }
  /** 上下文工作室快照：六类构成 + 压缩记录 + 便签（v1 便签未接线如实标注）。 */
  public contextStudio(threadId: string): Promise<import('../../types/Models.ts').ContextStudioSnapshotLike> {
    return this.rpc(RPC.context.studio, { threadId });
  }
  /** 追加一条跨重置交接便签（工作区级）。 */
  public contextHandoffAdd(
    text: string,
    tags?: readonly string[],
  ): Promise<import('../../types/Models.ts').HandoffNoteLike | null> {
    return this.rpc(RPC.context.handoff.add, tags === undefined ? { text } : { text, tags: [...tags] });
  }
  /** 清空交接便签（破坏性；UI 必须二次确认）。 */
  public contextHandoffClear(): Promise<{ ok: boolean }> {
    return this.rpc(RPC.context.handoff.clear, {});
  }
  /** 强制压缩一个空闲会话（写回压缩游标；UI 必须二次确认）。 */
  public contextCompact(
    threadId: string,
  ): Promise<import('../../types/Models.ts').ContextCompactionResultLike> {
    return this.rpc(RPC.context.compact, { threadId, confirm: true });
  }
}

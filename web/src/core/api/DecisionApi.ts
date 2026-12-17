// decision 域 API（W4 域拆分，2026-11-21）：方法自 ApiClient 原样迁移，宿主从 ApiClient 换成 transport 注入。
// this.rpc 字面量形态保留（apiClientParity 判据按字面量提取，提取源已同步改为 core/api/ 目录）。
import { RPC } from '@attestkern/app-contracts';
import type { ApiTransport } from './RpcTransport.ts';

/** decision 域的 RPC 面。 */
export class DecisionApi {
  /** 共享传输（ApiClient 本体：统一 JSON-RPC 入口 + 错误分类 + 鉴权头）。 */
  private readonly rpc: ApiTransport;

  /** @param rpc 共享传输。 */
  public constructor(rpc: ApiTransport) {
    this.rpc = rpc;
  }

  /** 决策账本会话视图（列表 + 摘要 + 结构/共形复核）。 */
  public decisionSession(
    threadId: string,
  ): Promise<import('../../types/Models.ts').DecisionResultLike<import('../../types/Models.ts').DecisionSessionViewLike>> {
    return this.rpc(RPC.decision.session, { threadId });
  }

  /** 单条决策详情。 */
  public decisionDetail(
    threadId: string,
    recordId: string,
  ): Promise<import('../../types/Models.ts').DecisionResultLike<import('../../types/Models.ts').DecisionDetailViewLike>> {
    return this.rpc(RPC.decision.detail, { threadId, recordId });
  }

  /** 导出标准 AAT（JSON + sha256 由前端下载；确认由 UI 承担、RPC 再校验）。 */
  public decisionExport(
    threadId: string,
  ): Promise<import('../../types/Models.ts').DecisionResultLike<import('../../types/Models.ts').DecisionExportResultLike>> {
    return this.rpc(RPC.decision.export, { threadId, confirm: true });
  }

  /** 保存决策审计设置（用户级；开启前的回合不补造）。 */
  public decisionConfigure(
    enabled: boolean,
    principal: string | undefined,
  ): Promise<import('../../types/Models.ts').DecisionConfigureResultLike | import('../../types/Models.ts').DecisionFailureLike> {
    return this.rpc(RPC.decision.configure, {
      enabled,
      ...(principal !== undefined ? { principal } : {}),
      confirm: true,
    });
  }

}

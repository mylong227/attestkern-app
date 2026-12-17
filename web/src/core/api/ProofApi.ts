// proof 域 API（W4 域拆分，2026-11-21）：方法自 ApiClient 原样迁移，宿主从 ApiClient 换成 transport 注入。
// this.rpc 字面量形态保留（apiClientParity 判据按字面量提取，提取源已同步改为 core/api/ 目录）。
import { RPC } from '@attestkern/app-contracts';
import type { ApiTransport } from './RpcTransport.ts';

/** proof 域的 RPC 面。 */
export class ProofApi {
  /** 共享传输（ApiClient 本体：统一 JSON-RPC 入口 + 错误分类 + 鉴权头）。 */
  private readonly rpc: ApiTransport;

  /** @param rpc 共享传输。 */
  public constructor(rpc: ApiTransport) {
    this.rpc = rpc;
  }

  /** 凭证回合列表：按 user 事件切分的回合摘要（系统回合单独标注）。 */
  public proofTurns(threadId: string): Promise<import('../../types/Models.ts').ProofResult<readonly import('../../types/Models.ts').ProofTurnSummaryLike[]>> {
    return this.rpc(RPC.proof.turns, { threadId });
  }
  /** 构造一回合执行证书并复核（六项矩阵一次返回；不导出文件）。 */
  public proofBuild(
    threadId: string,
    turnIndex: number,
  ): Promise<import('../../types/Models.ts').ProofResult<import('../../types/Models.ts').ProofBundleViewLike>> {
    return this.rpc(RPC.proof.build, { threadId, turnIndex });
  }
  /** 导出一回合证据包（JSON 文本由前端下载；超过 2 MB 返回 export_too_large）。 */
  public proofExport(
    threadId: string,
    turnIndex: number,
  ): Promise<import('../../types/Models.ts').ProofResult<import('../../types/Models.ts').ProofExportResultLike>> {
    return this.rpc(RPC.proof.export, { threadId, turnIndex });
  }
  /** 离线复核外部 AuditBundle（只读；不自动信任签名）。 */
  public proofVerify(
    bundle: unknown,
  ): Promise<import('../../types/Models.ts').ProofVerifyResultLike> {
    return this.rpc(RPC.proof.verify, { bundle: bundle as Record<string, unknown> });
  }
}

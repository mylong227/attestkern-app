// governance 域 API（W4 域拆分，2026-11-21）：方法自 ApiClient 原样迁移，宿主从 ApiClient 换成 transport 注入。
// this.rpc 字面量形态保留（apiClientParity 判据按字面量提取，提取源已同步改为 core/api/ 目录）。
import { RPC } from '@attestkern/app-contracts';
import type { ApiTransport } from './RpcTransport.ts';

/** governance 域的 RPC 面。 */
export class GovernanceApi {
  /** 共享传输（ApiClient 本体：统一 JSON-RPC 入口 + 错误分类 + 鉴权头）。 */
  private readonly rpc: ApiTransport;

  /** @param rpc 共享传输。 */
  public constructor(rpc: ApiTransport) {
    this.rpc = rpc;
  }

  /**
   * 治理台台账（F2：进化晋升历史 + 回滚锚点视图；组件层统一走本封装，不直发 rpc）。
   * 返回形状（GovernanceHistory 联合类型）由调用方给出——它依赖组件本地的 GovernanceRow，
   * 不上提到 models（避免为单个面板污染公共类型面）。
   */
  public governanceHistory<T>(): Promise<T> {
    return this.rpc(RPC.governance.history, {});
  }
}

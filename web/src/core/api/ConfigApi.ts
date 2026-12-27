// config 域 API（W4 域拆分，2026-11-21）：方法自 ApiClient 原样迁移，宿主从 ApiClient 换成 transport 注入。
// this.rpc 字面量形态保留（apiClientParity 判据按字面量提取，提取源已同步改为 core/api/ 目录）。
import { RPC } from '@attestkern/app-contracts';
import type { RpcParamsOf } from '@attestkern/app-contracts';
import type {
  Config,
  ProviderTemplate,
  ProviderConfig,
} from '../../types/Models.ts';
import type { ApiTransport } from './RpcTransport.ts';

/** config 域的 RPC 面。 */
export class ConfigApi {
  /** 共享传输（ApiClient 本体：统一 JSON-RPC 入口 + 错误分类 + 鉴权头）。 */
  private readonly rpc: ApiTransport;

  /** @param rpc 共享传输。 */
  public constructor(rpc: ApiTransport) {
    this.rpc = rpc;
  }

  public getConfig(): Promise<Config> {
    return this.rpc(RPC.config.get, {});
  }
  /**
   * 写配置补丁：键级类型受 contracts 的 `config.update` schema 约束（标量/枚举/对象段；
   * `null` = 显式清除该键）。返回 `{ ok, saved, autoApprove }`。
   * @param patch 配置补丁
   * @returns 落盘结果
   */
  public updateConfig(
    patch: RpcParamsOf[typeof RPC.config.update],
  ): Promise<{ ok: boolean; saved?: string; autoApprove: boolean }> {
    return this.rpc(RPC.config.update, patch);
  }
  /** 厂商目录（#模型接入页）：服务端单一下发，含当前厂商与其可用模型 + 该厂商合法 reasoning_effort 档位。 */
  public modelCatalog(): Promise<{
    providers: import('../../types/Models.ts').ProviderPreset[];
    /** 标准接入模板（只读），供「添加配置」面板渲染模板选项卡。 */
    templates?: readonly ProviderTemplate[];
    /** 用户已添加的接入配置（打码 Key + 实测状态），供配置列表渲染。 */
    configs?: readonly ProviderConfig[];
    active?: {
      id: string;
      label: string;
      defaultModel: string;
      model?: string;
      models: string[];
      /** 当前厂商合法 reasoning_effort 档位（#B6 扩展，2026-09-08）：undefined/[] 用 UI 兜底。 */
      reasoningEffort?: string[];
      /** 每模型推理档位：优先于厂商档；空数组/缺字段由 UI 兜底为四档，不隐藏强度。 */
      effortsByModel?: Record<string, string[]>;
    };
    /**
     * 当前生效配置是否含受管凭据引用（`modelcred.*`）：内核路由适配器只接收构造期
     * 明文，含受管凭据时启用 modelRouter 会在下次 serve 启动期 fail-closed。
     */
    routerBlockedByManagedCredentials?: boolean;
  }> {
    return this.rpc(RPC.model.catalog, {});
  }
  /** 单价表下发（#9）：服务端参考价单一真源；ModelPricing 服务端表优先、内置表兜底。 */
  public modelPricing(): Promise<import('../../types/Models.ts').ModelPricingTable> {
    return this.rpc(RPC.model.pricing, {});
  }
  /** 适配器凭据面（P2 预检）：服务端 env 实测的 credentialReady；只回布尔与 env 名，不回凭据值。 */
  public modelAdapters(): Promise<{ adapters: import('../../types/Models.ts').AdapterCredentialInfo[] }> {
    return this.rpc(RPC.model.adapters, {});
  }
  /** 厂商连通探测：真实请求 /models，返回实测状态与模型清单。 */
  public probeModels(provider?: string): Promise<{ providers: import('../../types/Models.ts').ProviderProbeResult[] }> {
    return this.rpc(RPC.model.probe, provider === undefined ? undefined : { provider });
  }
  /** 一条查询同时搜工作区文件与历史会话。 */
  public searchAll(
    query: string,
    limit?: number,
  ): Promise<{
    files: import('../../types/Models.ts').SearchHit[];
    chats: import('../../types/Models.ts').SearchHit[];
    messages?: import('../../types/Models.ts').SearchHit[];
    contents?: import('../../types/Models.ts').SearchHit[];
    contentsTruncated?: boolean;
  }> {
    return this.rpc(RPC.search.all, limit === undefined ? { query } : { query, limit });
  }
}

import { DeliveryApi } from './api/DeliveryApi.ts';
// 面向对象的服务层：封装与后端的所有 JSON-RPC 2.0 通信与 /metrics 拉取。
// 组件层只依赖本类，不直接 fetch，便于替换与单测。

import { errorMessageOf } from './ErrorText.ts';
import { authToken } from './AuthToken.ts';
import { AUTH, HEADER, JSONRPC_VERSION, MIME, ROUTE } from '@attestkern/app-contracts';
import type { RpcMethod, RpcParamsOf } from '@attestkern/app-contracts';
// 错误分类与错误码在 `RpcError.ts`（变化原因不同：那是被渲染层消费的稳定契约）；
// 本文件是传输本体 + 域组合根。re-export 保留既有 import 路径。
import { RpcError } from './RpcError.ts';
export {
  SERVER_WAIT_TIMEOUT_CODE,
  INVALID_PARAMS_CODE,
} from './RpcError.ts';
export type { RpcErrorCode, RpcErrorKind } from './RpcError.ts';
import {
  AutomationsApi,
  ConfigApi,
  ContextApi,
  ControlApi,
  DecisionApi,
  FleetApi,
  GovernanceApi,
  ImpactApi,
  GraphApi,
  MemoryApi,
  ObservabilityApi,
  PluginsApi,
  ProfileApi,
  ProofApi,
  ReviewApi,
  SessionsApi,
  SkillsApi,
  ThreadsApi,
  VaultApi,
  WorkspaceApi,
} from './api/index.ts';
import type { Metrics } from '../types/Models.ts';
import { L } from './Localize.ts';
import { DOM_EVENT } from './DomEvents.ts';

interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

interface JsonRpcResponse<T> {
  jsonrpc: string;
  id: number;
  result?: T;
  error?: JsonRpcError;
}

/**
 * ApiClient（W4 域拆分后 = **传输本体 + 域组合根**）：
 *  - 传输本体：统一 JSON-RPC 2.0 入口 `rpc()`（错误分类 RpcError / 鉴权头 / nextId）
 *    与两个非 RPC 面（`/healthz` 预览端口探针、`/metrics` 拉取解析）；
 *  - 域组合根：19 个域对象（threads/control/config/observability/workspace/sessions/review/
 *    profile/memory/plugins/skills/automations/vault/governance/graph/context/fleet/proof/decision），
 *    方法自本类原样迁移到 `core/api/<domain>Api.ts`（`this.rpc` 字面量形态保留，
 *    apiClientParity 提取源已同步扩到 core/api/ 目录）。
 *
 * 组件层只依赖本类，不直接 fetch；调用形态从 `api.listSessions(...)` 变为
 * `api.sessions.listSessions(...)`（与服务端模块域对齐，W4 一次性改写）。
 */
export class ApiClient {
  public readonly delivery = new DeliveryApi((method, params) => this.rpc(method, params));
  private nextId = 0;
  /** 401 全局通知钩子（P2-10）：缺省派发 `attestkern:auth-required` DOM 事件；非浏览器宿主可注入。 */
  private authNotifier: () => void = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(DOM_EVENT.authRequired));
    }
  };

  /**
   * 注入 401 通知行为（非浏览器宿主 / 测试替换；不传恢复缺省 DOM 事件派发）。
   * @param notifier 通知实现
   * @returns 无返回值。
   */
  public setAuthNotifier(notifier?: () => void): void {
    const fallback = (): void => {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(DOM_EVENT.authRequired));
      }
    };
    this.authNotifier = notifier ?? fallback;
  }

  // ---- 域组合（W4）----
  /** threads 域 RPC 面（W4 域拆分）。 */
  public readonly threads = new ThreadsApi(
    (method, params) => this.rpc(method, params),
  );
  /** control 域 RPC 面（W4 域拆分）。 */
  public readonly control = new ControlApi(
    (method, params) => this.rpc(method, params),
  );
  /** config 域 RPC 面（W4 域拆分）。 */
  public readonly config = new ConfigApi(
    (method, params) => this.rpc(method, params),
  );
  /** observability 域 RPC 面（W4 域拆分）。 */
  public readonly observability = new ObservabilityApi(
    (method, params) => this.rpc(method, params),
  );
  /** workspace 域 RPC 面（W4 域拆分）。 */
  public readonly workspace = new WorkspaceApi(
    (method, params) => this.rpc(method, params),
  );
  /** sessions 域 RPC 面（W4 域拆分）。 */
  public readonly sessions = new SessionsApi(
    (method, params) => this.rpc(method, params),
  );
  /** review 域 RPC 面（W4 域拆分）。 */
  public readonly review = new ReviewApi(
    (method, params) => this.rpc(method, params),
  );
  /** profile 域 RPC 面（W4 域拆分）。 */
  public readonly profile = new ProfileApi(
    (method, params) => this.rpc(method, params),
  );
  /** memory 域 RPC 面（W4 域拆分）。 */
  public readonly memory = new MemoryApi(
    (method, params) => this.rpc(method, params),
  );
  /** plugins 域 RPC 面（W4 域拆分）。 */
  public readonly plugins = new PluginsApi(
    (method, params) => this.rpc(method, params),
  );
  /** skills 域 RPC 面（W4 域拆分）。 */
  public readonly skills = new SkillsApi(
    (method, params) => this.rpc(method, params),
  );
  /** automations 域 RPC 面（W4 域拆分）。 */
  public readonly automations = new AutomationsApi(
    (method, params) => this.rpc(method, params),
  );
  /** vault 域 RPC 面（W4 域拆分）。 */
  public readonly vault = new VaultApi(
    (method, params) => this.rpc(method, params),
  );
  /** governance 域 RPC 面（W4 域拆分）。 */
  public readonly governance = new GovernanceApi(
    (method, params) => this.rpc(method, params),
  );
  /** graph 域 RPC 面（W4 域拆分）。 */
  public readonly graph = new GraphApi(
    (method, params) => this.rpc(method, params),
  );
  /** context 域 RPC 面（W4 域拆分）。 */
  public readonly context = new ContextApi(
    (method, params) => this.rpc(method, params),
  );
  /** fleet 域 RPC 面（W4 域拆分）。 */
  public readonly fleet = new FleetApi(
    (method, params) => this.rpc(method, params),
  );
  /** proof 域 RPC 面（W4 域拆分）。 */
  public readonly proof = new ProofApi(
    (method, params) => this.rpc(method, params),
  );
  /** decision 域 RPC 面（W4 域拆分）。 */
  public readonly decision = new DecisionApi(
    (method, params) => this.rpc(method, params),
  );
  /** impact 域 RPC 面（影响分析）。 */
  public readonly impact = new ImpactApi((method, params) => this.rpc(method, params));


  /**
   * 构造请求头：基础 Content-Type 之外，当配置了访问令牌时附带 `Authorization: Bearer <token>`，
   * 使服务端启用 ATTESTKERN_SERVE_TOKEN 门禁后前端仍能正常通信（#A10 修复）。
   * @returns 合并后的请求头。
   */
  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = { [HEADER.contentType]: MIME.jsonPlain };
    const token = authToken.resolve();
    if (token !== '') {
      headers[AUTH.header] = `${AUTH.bearerPrefix}${token}`;
    }
    return headers;
  }

  /** 统一的 JSON-RPC 2.0 调用入口；失败时抛出带稳定 kind 的 RpcError（见 RpcErrorKind）。
   * 泛型 `T` 由域 API 层标注（域组合箭头透传，域方法内 as 收窄具体返回形状）。 */
  public async rpc<M extends RpcMethod, T = unknown>(method: M, params: RpcParamsOf[M] = {} as RpcParamsOf[M]): Promise<T> {
    const id = ++this.nextId;
    let res: Response;
    try {
      res = await fetch(ROUTE.rpc, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({ jsonrpc: JSONRPC_VERSION, id, method, params }),
      });
    } catch (error) {
      // fetch 自身失败 = 传输层不可达（服务未运行 / 断网 / 代理拒答）。此前落进通用
      // 「检查 API Key」提示是误导（2026-11-18 硬编码清理批次：网络失败首次可分类）。
      const reason = errorMessageOf(error);
      throw new RpcError('network', L('无法连接服务端（服务未运行或网络不可达）：{reason}', { reason }));
    }
    // 归因必须保住：只有「JSON-RPC error **对象**」才当作协议错误读它的 message。
    // 曾经无条件 `data.error.message || 'RPC 错误'`，而 HTTP 500 的兜底体是 `{"error":"internal"}`
    // ——`error` 是字符串，`.message` 为 undefined，于是任何服务端异常在界面上都退化成同一句
    // 无归因的「RPC 错误」（2026-09-27 用户报的那句就是这么来的）。此处按「协议层 → 传输层」顺序
    // 逐级报出真实原因；`res.ok === false` 才判传输失败，以便轻量桩（只给 json()）继续可用。
    const data = (await Promise.resolve(res.json()).catch(() => undefined)) as
      | JsonRpcResponse<T>
      | undefined;
    if (data !== undefined && typeof data.error === 'object' && data.error !== null) {
      throw new RpcError(
        'rpc-error',
        data.error.message || L('RPC 错误（code {code}）', { code: data.error.code }),
        undefined,
        data.error.code,
      );
    }
    if (res.ok === false) {
      // 401 单列（2026-11-06 审计 P2）：令牌失效/服务端重启换令牌时，用户需要的不是
      // 一面板「HTTP 401」报错，而是一句「重新用带 token 的地址打开」。发全局事件供
      // App 挂授权提示横幅；SSE 的 EventSource 不暴露状态码，401 提示只能由 RPC 路径触发。
      // P2-10：全局事件经 notifier 注入（core 不直接引用 window；缺省实现走 globalThis）。
      if (res.status === 401) {
        this.authNotifier();
        throw new RpcError(
          'auth',
          L('需要授权：令牌缺失或已失效——请重新用服务端打印的带 token 地址打开'),
          res.status,
        );
      }
      throw new RpcError('http-status', L('RPC 请求失败：HTTP {status}', { status: res.status }), res.status);
    }
    if (data === undefined) {
      throw new RpcError('bad-json', L('RPC 响应不是合法 JSON'));
    }
    return data.result as T;
  }

  /**
   * 取服务端「工作区网页预览源」的端口（`/healthz` 的可选字段 `previewPort`）。
   *
   * 为什么走探针而不是 RPC：预览源由 HTTP 层在绑定主端口之后启动，它的端口是**运行时事实**；
   * `/healthz` 本来就是公开的运行时自述，加一个可选字段即可，不必为一个只读端口新增 RPC 方法
   * （新增 RPC 要改协议面、SDK 与稳定性基线）。
   * @returns 有效端口；未启用 / 探针不可达 / 字段非法时 null（调用方按"本地预览不可用"处理）
   */
  public async getPreviewPort(): Promise<number | null> {
    let res: Response;
    try {
      res = await fetch(ROUTE.healthz, { headers: this.buildHeaders() });
    } catch {
      return null;
    }
    if (!res.ok) return null;
    const body = (await Promise.resolve(res.json()).catch(() => undefined)) as
      | { previewPort?: unknown }
      | undefined;
    const port = body?.previewPort;
    return typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535
      ? port
      : null;
  }

  /**
   * 拉取 /metrics 并解析。服务端返回 Prometheus 文本格式（# HELP / metric lines），
   * 此处做轻量解析：attestkern_sessions gauge → sessions；attestkern_events_total{type="x"} → eventsByType。
   * 早期版本误用 res.json() 解析必挂，导致指标面板永远停在「读取中…」。
   */
  public async fetchMetrics(): Promise<Metrics> {
    let res: Response;
    try {
      res = await fetch(ROUTE.metrics, { headers: this.buildHeaders() });
    } catch (error) {
      // 传输层不可达与其他 rpc() 路径同一分类口径（kind=network），消费方据此给
      // 「服务端不可达」类建议而不是误导性的换模型/查 Key（2026-11-18 硬编码清理批次延续）。
      const reason = errorMessageOf(error);
      throw new RpcError('network', L('无法连接服务端（服务未运行或网络不可达）：{reason}', { reason }));
    }
    if (!res.ok) throw new RpcError('http-status', L('metrics 请求失败：{status}', { status: res.status }), res.status);
    const text = await res.text();
    const metrics: Metrics = { sessions: 0, eventsByType: {} };
    const labelOf = (line: string, key: string): string | undefined => {
      const m = line.match(new RegExp(key + '="([^"]*)"'));
      return m?.[1];
    };
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (line === '' || line.startsWith('#')) continue;
      const sp = line.lastIndexOf(' ');
      if (sp <= 0) continue;
      const name = line.slice(0, sp).replace(/\{.*\}$/, '').trim();
      const value = Number(line.slice(sp + 1).trim());
      if (!Number.isFinite(value)) continue;
      if (name === 'attestkern_sessions') {
        metrics.sessions = Math.round(value);
      } else if (name === 'attestkern_events_total') {
        const type = labelOf(line, 'type');
        if (type !== undefined) metrics.eventsByType![type] = Math.round(value);
      }
    }
    return metrics;
  }
}

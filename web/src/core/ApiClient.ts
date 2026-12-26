import { DeliveryApi } from './api/DeliveryApi.ts';
// 面向对象的服务层：封装与后端的所有 JSON-RPC 2.0 通信与 /metrics 拉取。
// 组件层只依赖本类，不直接 fetch，便于替换与单测。

import { authToken } from './AuthToken.ts';
import {
  AUTH,
  HEADER,
  JSONRPC_VERSION,
  MIME,
  ROUTE,
  validateRpcParams,
} from '@attestkern/app-contracts';
import type {
  RpcMethod,
  RpcParamsOf,
} from '@attestkern/app-contracts';
// 错误分类与错误码在 `RpcError.ts`（变化原因不同：那是被渲染层消费的稳定契约）；
// 本文件是传输本体 + 域组合根；错误码与错误分类由 `RpcError.ts` 直接对外。
import { RequestManager, type RequestOptions } from './RequestManager.ts';
import { RequestPolicy } from './transport/RequestPolicy.ts';
import {
  AutomationsApi,
  ConfigApi,
  ContextApi,
  ControlApi,
  DecisionApi,
  FleetApi,
  GovernanceApi,
  ImpactApi,
  OperationsApi,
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
import { DOM_EVENT } from './DomEvents.ts';

/** 为浏览器请求生成关联 ID；不使用 URL 或长期存储。 */
function newRequestId(): string {
  const randomUUID = globalThis.crypto?.randomUUID;
  if (typeof randomUUID === 'function') return randomUUID.call(globalThis.crypto);
  return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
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
  /** 持久化操作域：startTurn 返回 operationId，长任务的完成不依赖该请求连接存活。 */
  public readonly operations = new OperationsApi((method, params) => this.rpc(method, params));


  /**
   * 构造请求头：基础 Content-Type 之外，当配置了访问令牌时附带 `Authorization: Bearer <token>`，
   * 使服务端启用 ATTESTKERN_SERVE_TOKEN 门禁后前端仍能正常通信（#A10 修复）。
   * @returns 合并后的请求头。
   */
  /** 统一请求管理器：rpc、预览探针与 metrics 共用取消、截止、错误映射与幂等读重试。 */
  private readonly requests = new RequestManager(
    newRequestId,
    () => this.authNotifier(),
  );

  /** 取消某个视图/会话拥有的请求。 */
  public cancelRequests(owner: string): void {
    this.requests.cancelOwner(owner);
  }

  /** 构造请求头：Content-Type + 可选 Bearer 令牌；不写日志或持久化。 */
  private buildHeaders(requestId?: string, contentType: boolean = true): Record<string, string> {
    const headers: Record<string, string> = {
      ...(contentType ? { [HEADER.contentType]: MIME.jsonPlain } : {}),
      ...(requestId === undefined ? {} : { [HEADER.requestId]: requestId }),
    };
    const token = authToken.resolve();
    if (token !== '') headers[AUTH.header] = `${AUTH.bearerPrefix}${token}`;
    return headers;
  }

  /** 执行一次请求，错误由 RequestManager 统一分类。 */
  private send(
    url: string,
    init: { readonly method: string; readonly headers: Readonly<Record<string, string>>; readonly body?: string },
    options: RequestOptions,
  ): Promise<{ readonly value: unknown }> {
    return this.requests.request(url, init, options);
  }

  /** 统一的 JSON-RPC 2.0 调用入口；参数先经协议 schema 校验，错误由 RequestManager 分类。 */
  public async rpc<M extends RpcMethod, T = unknown>(
    method: M,
    params: RpcParamsOf[M] = {} as RpcParamsOf[M],
    options: RequestOptions = {},
  ): Promise<T> {
    const invalid = validateRpcParams(method, params);
    if (invalid !== null) throw new Error(`Invalid ${method} params at ${invalid.path}: ${invalid.message}`);
    const id = ++this.nextId;
    const policy = RequestPolicy.forMethod(method, options);
    const outcome = await this.send(ROUTE.rpc, {
      method: 'POST',
      headers: this.buildHeaders(policy.requestId),
      body: JSON.stringify({ jsonrpc: JSONRPC_VERSION, id, method, params }),
    }, policy);
    return outcome.value as T;
  }

  /** 预览端口探针：不可达/未启用返回 null；401 仍按全局鉴权失败（onUnauthorized）处理。 */
  public async getPreviewPort(): Promise<number | null> {
    try {
      const outcome = await this.send(ROUTE.healthz, {
        method: 'GET', headers: this.buildHeaders(undefined, false),
      }, { timeoutMs: 5_000 });
      const body = outcome.value as { previewPort?: unknown } | undefined;
      const port = body?.previewPort;
      return typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
    } catch {
      return null;
    }
  }

  /** 拉取 /metrics 文本并解析 sessions 与 events 计数。 */
  public async fetchMetrics(): Promise<Metrics> {
    const outcome = await this.send(ROUTE.metrics, {
      method: 'GET', headers: this.buildHeaders(undefined, false),
    }, { parse: 'text' });
    const text = typeof outcome.value === 'string' ? outcome.value : '';
    const metrics: Metrics = { sessions: 0, eventsByType: {} };
    const labelOf = (line: string, key: string): string | undefined => {
      const match = line.match(new RegExp(key + '="([^"]*)"'));
      return match?.[1];
    };
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (line === '' || line.startsWith('#')) continue;
      const space = line.lastIndexOf(' ');
      if (space <= 0) continue;
      const name = line.slice(0, space).replace(/\{.*\}$/, '').trim();
      const value = Number(line.slice(space + 1).trim());
      if (!Number.isFinite(value)) continue;
      if (name === 'attestkern_sessions') metrics.sessions = Math.round(value);
      else if (name === 'attestkern_events_total') {
        const type = labelOf(line, 'type');
        if (type !== undefined) metrics.eventsByType![type] = Math.round(value);
      }
    }
    return metrics;
  }
}

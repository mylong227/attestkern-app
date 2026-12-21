import { RPC, type RpcMethod } from '@attestkern/app-contracts';
import type { RequestOptions } from '../RequestManager.ts';

/**
 * 每个 RPC 的客户端请求策略（超时 / 自动重试 / 取消）。
 *
 * 重试只作用于声明 effect=read 的幂等读；写与长操作永不自动重放，调用方需要重试时必须
 * 复用同一个幂等键（见 operations.start）。方法表与生成协议 `rpc.schema.json` 由测试对账。
 */
export class RequestPolicy {
  /** 允许自动重试网络/超时/5xx 的只读方法（schema.effect === 'read'）。 */
  public static readonly READ_METHODS: ReadonlySet<string> = new Set([
    'agents.list', 'approval.pending', 'approval.tiers', 'attach.read', 'audit.query',
    'automations.list', 'changes.comments.list', 'changes.list', 'checkpoint.list', 'config.get',
    'context.studio', 'context.usage', 'daemon.status', 'decision.detail', 'decision.session',
    RPC.delivery.conversation, RPC.delivery.criteria, RPC.delivery.get, RPC.delivery.inspect, RPC.delivery.list,
    RPC.delivery.log, RPC.delivery.report, 'doctor.report', 'fleet.list', 'fs.browse', 'fs.exists', 'fs.list',
    'fs.read', 'governance.history', 'graph.get', 'graph.list', 'graph.status', 'impact.get', 'impact.list',
    'kernel.health', 'memory.facts', 'memory.list', 'memory.search', 'model.adapters', 'model.catalog',
    'model.pricing', 'model.probe', 'modes.get', 'operations.events', 'operations.get', 'operations.list',
    'plugins.list', 'plugins.search', 'profile.active', 'profile.list', 'proof.turns', 'question.pending',
    'quota.get', 'rpc.list', 'search.all', 'sessions.list', 'skills.diff', 'skills.get', 'skills.list',
    'threads.get', 'trace.read', 'usage.stats', 'vault.list', 'workspace.list',
  ]);

  /** 长任务兼容方法：它们的 RPC 结果不是唯一事实，完成必须经 operations 快照恢复。 */
  public static readonly LONG_RUNNING_METHODS: ReadonlySet<string> = new Set([
    'automations.run', RPC.delivery.integrate, RPC.delivery.propose, 'graph.run',
    'threads.continue', 'threads.create', 'threads.fork', 'turns.run',
  ]);

  private static readonly SHORT_TIMEOUT_MS = 60_000;
  private static readonly LONG_TIMEOUT_MS = 1_800_000;

  /**
   * 合并调用方显式选项与方法策略：调用方可延长超时；但重试授权只由方法 effect=read 决定，
   * 写与长操作即使调用方声明显式 retry 也不自动重放（必须用幂等键）。读可显式关闭或减少次数。
   * @param method RPC 方法名
   * @param options 调用方请求选项（signal / owner / requestId / parse 等）
   * @returns 实际交给 RequestManager 的选项
   */
  public static forMethod(method: RpcMethod | string, options: RequestOptions): RequestOptions {
    const read = RequestPolicy.READ_METHODS.has(method);
    const longRunning = RequestPolicy.LONG_RUNNING_METHODS.has(method);
    const { retry: requestedRetry, ...base } = options;
    const timeoutMs = base.timeoutMs ?? (longRunning
      ? RequestPolicy.LONG_TIMEOUT_MS
      : RequestPolicy.SHORT_TIMEOUT_MS);
    const retry = read ? requestedRetry ?? { maxAttempts: 3, baseDelayMs: 150 } : undefined;
    return {
      ...base,
      timeoutMs,
      ...(retry === undefined ? {} : { retry }),
    };
  }

  /**
   * 仅当错误是瞬时性读故障时允许重试；401/403/404/校验/业务冲突永不自动重放。
   * @param error 请求失败
   * @returns 可重试为 true
   */
  public static isTransientFailure(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return false;
    const candidate = error as {
      readonly appCode?: unknown;
      readonly kind?: unknown;
      readonly status?: unknown;
      readonly category?: unknown;
    };
    if (candidate.appCode === 'aborted' || candidate.category === 'cancellation') return false;
    if (candidate.kind === 'network' || candidate.kind === 'bad-json') return true;
    if (candidate.kind === 'http-status') {
      const status = typeof candidate.status === 'number' ? candidate.status : 0;
      return status >= 500 || status === 429;
    }
    return false;
  }
}

import { RPC } from '@attestkern/app-contracts';
import { AppText } from '../../i18n/AppText.ts';
import { DaemonStatusProbe } from '../services/DaemonStatusProbe.ts';
import { AuditExporter, type AuditQuery } from '../services/AuditExporter.ts';
import type { AuditEvent } from '../services/AuditSink.ts';
import type {
  TraceReadRequest,
  TraceReadResult,
} from '../../../host/kernel/contracts.ts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { ObservabilityModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';

/**
 * 只读可观测模块（Web 交付项，2026-10-11；2026-11-20 批次三并入 quota.* 日预算读写）：`daemon.status`、`doctor.report`、`audit.query`
 * 与只读 trace 自省 `trace.read`（T4.5）。
 *
 * 两条纪律（都在钉"没有就是没有"）：
 * 1. `daemon.status` 与 `attestkern daemon status` **同一事实源**：同一套 PID 文件探针（DaemonStatusProbe，daemon 外观委托给它）、
 *    同一默认 pid 文件（`~/.attestkern/daemon.pid`）⇒ 面板与命令行不会互相打脸；
 * 2. `doctor.report` / `audit.query` 未注入实现时**显式报错**（`ok:false` + 原因），
 *    绝不返回空报告/空数组冒充"体检通过/无审计记录"。
 */
export class ObservabilityModule implements ServerModule {
  public readonly name = 'observability';
  public constructor(private readonly s: ObservabilityModuleDependencies) {}

  public register(ctx: ServerModuleContext): void {
    const s = this.s;
    ctx.rpc(RPC.daemon.status, () => Promise.resolve(new DaemonStatusProbe().status()));
    // 日预算读写（2026-11-20 批次三从 surface.ts 按域归位）：与 usage/metrics 同属可观测面。
    ctx.rpc(RPC.quota.get, async () => s.quota.status());
    ctx.rpc(RPC.quota.set, async (params) => {
      const patch: { dailyTokens?: number } = {};
      // `plan` 不再受理（2026-10-17）：档位由当前模型自动识别（QuotaPlans.forModel）。
      // 旧客户端若仍传 plan，这里**忽略并照常返回状态**——而不是报错打断它。
      const daily = params['dailyTokens'];
      if (typeof daily === 'number') patch.dailyTokens = daily;
      return s.quota.update(patch);
    });
    ctx.rpc(RPC.doctor.report, async (params) => {
      const provided = s.options.doctorReport;
      if (provided === undefined) {
        return { ok: false, reason: AppText.t('doctor 未接线（serve 组合根未注入 doctorReport）') };
      }
      const workspaceRoot =
        typeof params['workspaceRoot'] === 'string' ? params['workspaceRoot'] : undefined;
      const report = await provided(workspaceRoot === undefined ? undefined : { workspaceRoot });
      return { ok: true, report };
    });
    // T4.5：只读 trace 自省 RPC（agent 自查「我刚做了什么」，无写方法，不可借道改历史）。
    ctx.rpc(RPC.trace.read, async (params) => readTraceRpc(s.trace, params));
    ctx.rpc(RPC.audit.query, (params) => Promise.resolve(queryAuditRpc(s.options.audit, params)));
    // 内核健康桥（2026-11-15，alpha.19 哨兵对接）：只读聚合，absent ≠ degraded。
    ctx.rpc(RPC.kernel.health, () => Promise.resolve(s.kernelHealth.report()));
  }
}

/** 便捷注册入口（与 `new ObservabilityModule()` 等价）。 */
export function observabilityModule(): ServerModule {
  return observabilityModuleFor(unresolvedModuleDependencies<'observability'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function observabilityModuleFor(deps: ObservabilityModuleDependencies): ServerModule {
  return new ObservabilityModule(deps);
}


/**
 * 解析 trace.read 参数（宽松：非法值按缺省处理，会话 id 原样透传以便如实报错）。
 * @param params RPC 原始参数
 * @returns 规范化后的 trace 查询（session 必填，limit/kind 可缺省）
 */
function traceRequest(params: Record<string, unknown>): TraceReadRequest {
  const rawSession = params['sessionId'];
  const session = typeof rawSession === 'string' ? rawSession : '';
  const kind = typeof params['kind'] === 'string' ? params['kind'] : undefined;
  const limit = typeof params['limit'] === 'number' ? params['limit'] : undefined;
  return {
    session,
    ...(kind !== undefined ? { kind } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
}

/**
 * 只读 trace 自省 RPC（T4.5）：先按会话把事件流加载进只读投影器，再取冻结条目返回。
 *
 * 只读保证：返回条目由 `ReadonlyTraceReader` 深拷贝 + `Object.freeze`，调用方拿到的只是快照；
 * 本 RPC 无任何写方法，agent 无法借道篡改自己的历史。fail-soft：会话不存在或事件源读取失败时
 * 回 `{ entries: [], count: 0, error }`，不抛 RPC 错误打断消费方。
 * @param params `{ sessionId, kind?, limit? }` — 目标会话与可选类别/条数过滤
 * @returns 冻结 trace 条目快照（新在前）+ 计数 + 失败原因
 */
async function readTraceRpc(
  trace: ObservabilityModuleDependencies['trace'],
  params: Record<string, unknown>,
): Promise<TraceReadResult> {
  const request = traceRequest(params);
  await trace.load(request.session);
  return trace.read(request);
}

/**
 * 审计查询 RPC：读取服务端审计 sink 并应用过滤条件返回事件。
 *
 * 2026-10-11（Web 交付 audit 面板）：返回体改为**判别联合**——未注入 audit 时回
 * `{ok:false, reason}`，而**不是**空数组。理由：面板拿到空数组只能渲染成"审计无记录"，
 * 而真相是"服务端根本没装审计 sink"；这两件事对排查者意义完全不同（与同批 `doctor.report`
 * 的处置同源）。
 * @param params `{ since?, until?, type?, session?, actor?, limit? }`
 * @returns `{ok:true, events}` 或 `{ok:false, reason}`。
 */
function queryAuditRpc(
  sink: ObservabilityModuleDependencies['options']['audit'],
  params: Record<string, unknown>,
):
  | { readonly ok: true; readonly events: AuditEvent[] }
  | { readonly ok: false; readonly reason: string } {
  if (sink === undefined) {
    return { ok: false, reason: AppText.t('audit 未接线（serve 组合根未注入 audit sink）') };
  }
  const str = (v: unknown): string | undefined =>
    typeof v === 'string' && v.length > 0 ? v : undefined;
  const num = (v: unknown): number | undefined => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
    return undefined;
  };
  const query: AuditQuery = {
    since: str(params['since']),
    until: str(params['until']),
    type: str(params['type']),
    session: str(params['session']),
    actor: str(params['actor']),
    limit: num(params['limit']),
  };
  return { ok: true, events: AuditExporter.queryAudit(sink.read(), query) };
}

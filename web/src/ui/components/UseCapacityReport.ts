import { UI_TUNABLES } from '../../config/RuntimeConfig.ts';
// 左栏容量小图表（CapacityDock）的取数 hook。
//
// 2026-10-28 用户把容量入口收口到左栏底部（控制台详情页已撤）：小图表**常驻**，因此刷新语义是：
//   · `sessionTick`：会话事件去抖后 +1（切会话、回合推进）——常驻时只靠它，不跑定时器；
//   · `active`（浮层展开）：才开 5s 兜底，补配额重置/时间敏感字段这类"没有事件但会变"的量。
//
// 配额不是会话数据：预算来自当前工作区的 `.attestkern/quota.json`，档位由当前生效模型识别。
// 因而 `sessionId` 单独变化只重取 `context.usage`；`workspaceEpoch` 或 `configEpoch` 变化
// （跨项目打开会话、保存配置、切模型）时配额必须重取。回合推进 / 展开轮询 / 手动刷新仍会更新配额。
//
// 依赖数组刻意只放**语义量**（字符串/数字/稳定实例）：2026-10-06 曾把内联回调塞进依赖，
// 导致面板打开 6 秒打了 23 次 /rpc。此处 `api` 来自 AppContext（控制器单例），身份稳定。

import * as React from 'react';
import { useApp } from '../Context.ts';
import type { ContextUsageReport, QuotaStatus } from '../../types/Models.ts';

/** 兜底刷新间隔（毫秒）：介于"实时"与"别回放事件日志"之间。 */
const CAPACITY_POLL_MS = UI_TUNABLES.capacityPollMs;
/** 会话 tick 触发的最小刷新间隔：回合中 tick 约 300ms 一次，不节流会打两倍 RPC。 */
const CAPACITY_MIN_REFRESH_MS = UI_TUNABLES.capacityMinRefreshMs;

/** 容量面板的数据状态。 */
export interface CapacityReportState {
  /** 上下文用量快照（首次取数前为 undefined）。 */
  readonly usage: ContextUsageReport | undefined;
  /** 今日配额（首次取数前为 undefined）。 */
  readonly quota: QuotaStatus | undefined;
  /** 是否正在取数。 */
  readonly loading: boolean;
  /** 最近一次失败原因（任一路取数失败；该路成功刷新即清空）。 */
  readonly error: string | null;
  /** 手动重试。 */
  readonly reload: () => void;
}

/**
 * 订阅当前会话的容量与配额。
 * @param active 是否处于"正在看"的状态（浮层展开）；为 false 时**不跑 5s 轮询**，
 *   上下文用量在挂载、切会话与 `sessionTick` 变化时取数；配额按工作区/模型身份、
 *   回合事件、轮询与手动刷新取数，不随同一工作区内的切会话重复取数
 * @returns 数据、加载/错误状态与重试入口
 */
export function useCapacityReport(active: boolean = true): CapacityReportState {
  const { api, sessionId, sessionTick, workspaceEpoch, configEpoch } = useApp();
  const [usage, setUsage] = React.useState<ContextUsageReport | undefined>(undefined);
  const [quota, setQuota] = React.useState<QuotaStatus | undefined>(undefined);
  const [usageLoading, setUsageLoading] = React.useState<boolean>(true);
  const [quotaLoading, setQuotaLoading] = React.useState<boolean>(true);
  const [usageError, setUsageError] = React.useState<string | null>(null);
  const [quotaError, setQuotaError] = React.useState<string | null>(null);
  const [tick, setTick] = React.useState<number>(0);
  const [reloadEpoch, setReloadEpoch] = React.useState<number>(0);
  /** 组件挂载生命周期：请求回来时组件已卸载则丢弃结果。 */
  const mountedRef = React.useRef<boolean>(true);
  /** 各资源当前请求代次：只有真正发起新请求才递增，跳过节流不会取消在飞请求。 */
  const usageRequestRef = React.useRef<number>(0);
  const quotaRequestRef = React.useRef<number>(0);
  /** 上次真正取 context.usage 的时间（sessionTick 节流用）。 */
  const lastUsageRunRef = React.useRef<number>(0);
  /** 上次真正取 quota 的时间（事件推进节流用）。 */
  const lastQuotaRunRef = React.useRef<number>(0);
  /** 上一次使用量取数对应的会话：切换会话必须立即取，不受 tick 节流影响。 */
  const lastUsageSessionRef = React.useRef<string | null>(null);
  /** 上一次配额取数对应的会话：仅用于识别"切换会话"并跳过多余的配额刷新。 */
  const lastQuotaSessionRef = React.useRef<string | null>(null);
  /** 上次配额取数对应的工作区/配置身份：任一变化都必须重取，不受节流约束。 */
  const lastQuotaWorkspaceRef = React.useRef<number>(workspaceEpoch ?? 0);
  const lastQuotaConfigRef = React.useRef<number>(configEpoch ?? 0);
  /** 配额是否发起过请求：首次补齐后失败也回到正常节流，不在每次 tick 重试风暴。 */
  const quotaAttemptedRef = React.useRef<boolean>(false);
  /** 上一次取数使用的 API 实例（身份变化时立即重取，避免沿用旧响应）。 */
  const lastUsageApiRef = React.useRef(api);
  const lastQuotaApiRef = React.useRef(api);
  /** 两个 effect 各自最近一次已消费的手动刷新代数（用于绕过节流）。 */
  const lastUsageReloadRef = React.useRef<number>(0);
  const lastQuotaReloadRef = React.useRef<number>(0);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 兜底轮询：只在浮层展开时走。
  React.useEffect(() => {
    if (!active) return undefined;
    if (typeof window.setInterval !== 'function') return undefined;
    const timer = window.setInterval(() => setTick((t) => t + 1), CAPACITY_POLL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [active]);

  React.useEffect(() => {
    const apiChanged = lastUsageApiRef.current !== api;
    lastUsageApiRef.current = api;
    const force = reloadEpoch !== lastUsageReloadRef.current || apiChanged;
    lastUsageReloadRef.current = reloadEpoch;
    const currentSession = sessionId ?? null;
    const sessionChanged = lastUsageSessionRef.current !== currentSession;
    lastUsageSessionRef.current = currentSession;
    const now = Date.now();
    if (
      !force &&
      !sessionChanged &&
      now - lastUsageRunRef.current < CAPACITY_MIN_REFRESH_MS
    ) {
      // 回合中 sessionTick 高频变化：保留上一次快照，等窗口到期或下一次切换再取。
      return;
    }
    lastUsageRunRef.current = now;
    const requestId = ++usageRequestRef.current;
    setUsageLoading(true);
    // 首回合进行中 sessionId 尚未确定：省略 threadId，由服务端 usageThreadId 回落到在跑会话；
    // 传空串虽同样被契约放行，但省略更准确地表达「当前没有已选会话」。
    void api.context
      .contextUsage(sessionId ?? undefined)
      .then((u) => {
        if (!mountedRef.current || usageRequestRef.current !== requestId) return;
        setUsage(u);
        setUsageError(null);
      })
      .catch((e: unknown) => {
        if (!mountedRef.current || usageRequestRef.current !== requestId) return;
        setUsageError((e as Error).message);
      })
      .finally(() => {
        if (!mountedRef.current || usageRequestRef.current !== requestId) return;
        setUsageLoading(false);
      });
  }, [api, sessionId, sessionTick, tick, reloadEpoch]);

  React.useEffect(() => {
    const apiChanged = lastQuotaApiRef.current !== api;
    lastQuotaApiRef.current = api;
    const force = reloadEpoch !== lastQuotaReloadRef.current || apiChanged;
    lastQuotaReloadRef.current = reloadEpoch;
    const currentSession = sessionId ?? null;
    const sessionChanged = lastQuotaSessionRef.current !== currentSession;
    lastQuotaSessionRef.current = currentSession;
    const currentWorkspace = workspaceEpoch ?? 0;
    const workspaceChanged = lastQuotaWorkspaceRef.current !== currentWorkspace;
    lastQuotaWorkspaceRef.current = currentWorkspace;
    const currentConfig = configEpoch ?? 0;
    const configChanged = lastQuotaConfigRef.current !== currentConfig;
    lastQuotaConfigRef.current = currentConfig;
    const sourceChanged = workspaceChanged || configChanged;
    const now = Date.now();
    const initial = !quotaAttemptedRef.current;
    if (
      !force &&
      !sourceChanged &&
      !initial &&
      (sessionChanged || now - lastQuotaRunRef.current < CAPACITY_MIN_REFRESH_MS)
    ) {
      // 同一工作区/模型配置下的切会话不重取配额；在飞请求继续生效，不做无谓取消。
      return;
    }
    lastQuotaRunRef.current = now;
    quotaAttemptedRef.current = true;
    const requestId = ++quotaRequestRef.current;
    setQuotaLoading(true);
    void api.observability
      .quotaGet()
      .then((q) => {
        if (!mountedRef.current || quotaRequestRef.current !== requestId) return;
        setQuota(q);
        setQuotaError(null);
      })
      .catch((e: unknown) => {
        if (!mountedRef.current || quotaRequestRef.current !== requestId) return;
        setQuotaError((e as Error).message);
      })
      .finally(() => {
        if (!mountedRef.current || quotaRequestRef.current !== requestId) return;
        setQuotaLoading(false);
      });
  }, [api, sessionId, sessionTick, tick, reloadEpoch, workspaceEpoch, configEpoch]);

  const reload = React.useCallback((): void => {
    setReloadEpoch((epoch) => epoch + 1);
  }, []);
  return {
    usage,
    quota,
    loading: usageLoading || quotaLoading,
    error: usageError ?? quotaError,
    reload,
  };
}

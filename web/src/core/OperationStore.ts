import type { OperationEventView, OperationState, OperationView } from '@attestkern/app-contracts';
import { OPERATION_TERMINAL_STATES } from '@attestkern/app-contracts';
import { RpcError } from './RpcError.ts';
import { OperationKey } from './transport/OperationKey.ts';
import { RequestPolicy } from './transport/RequestPolicy.ts';

const TERMINAL: readonly OperationState[] = OPERATION_TERMINAL_STATES;
const ACTIVE: readonly OperationState[] = ['queued', 'running', 'waiting_input', 'canceling'];
/** 等待/恢复/终态副作用使用的收敛集合：needs_reconciliation 不自动重跑，需人工核对。 */
const SETTLED: readonly OperationState[] = [...TERMINAL, 'needs_reconciliation'];
/** 可驱动取消的状态：canceling 只等终态；needs_reconciliation 不能直接取消。 */
const CANCELABLE: readonly OperationState[] = ['queued', 'running', 'waiting_input'];
const CANCEL_INTENT_STORAGE_KEY = 'attestkern.pending-operation-cancellations.v1';
const CANCEL_INTENT_TTL_MS = 24 * 60 * 60 * 1000;

/** 从 SSE 通知中读取操作快照；畸形载荷返回 undefined，调用方丢弃而不污染领域状态。 */
function operationFromNotification(raw: Record<string, unknown>): OperationView | undefined {
  const candidate = typeof raw['operation'] === 'object' && raw['operation'] !== null
    ? raw['operation'] as Record<string, unknown>
    : raw;
  if (typeof candidate['id'] !== 'string' || candidate['id'] === '' || typeof candidate['kind'] !== 'string'
      || typeof candidate['state'] !== 'string'
      || (typeof candidate['version'] !== 'number' || !Number.isInteger(candidate['version']) || candidate['version'] < 1)) {
    return undefined;
  }
  if (!(ACTIVE as readonly string[]).includes(candidate['state']) && !(TERMINAL as readonly string[]).includes(candidate['state'])) {
    return undefined;
  }
  return candidate as unknown as OperationView;
}

export interface OperationListPage {
  readonly items: OperationView[];
  readonly nextCursor?: string;
}

export interface OperationEventPage {
  readonly operation: OperationView;
  readonly events: OperationEventView[];
  readonly nextAfter: number;
}

/** OperationStore 需要的最窄 API 面；真实实现为 OperationsApi。 */
export interface OperationApiPort {
  list(params?: {
    readonly limit?: number;
    readonly sessionId?: string;
    readonly state?: OperationState;
    readonly cursor?: string;
  }, options?: { readonly signal?: AbortSignal }): Promise<OperationListPage>;
  get(id: string, options?: { readonly signal?: AbortSignal }): Promise<OperationView>;
  events(id: string, after: number, limit?: number, options?: { readonly signal?: AbortSignal }): Promise<OperationEventPage>;
  cancel(id: string, expectedVersion?: number, options?: { readonly signal?: AbortSignal }): Promise<OperationView>;
}

export interface OperationStoreOptions {
  /** Settled terminal operations kept in the public snapshot; older terminal rows are evicted. */
  readonly maxRetainedTerminals?: number;
}

export interface OperationStoreSnapshot {
  readonly operations: Readonly<Record<string, OperationView>>;
  /** 持久事件游标（按 operationId）：operations.events(after) 的重放水位。 */
  readonly cursors: Readonly<Record<string, number>>;
  readonly synced: boolean;
  readonly lastError: string | undefined;
  readonly droppedNotifications: number;
}

export interface OperationWaiter {
  readonly resolve: (operation: OperationView) => void;
  readonly reject: (error: unknown) => void;
  readonly cleanup: () => void;
}

/**
 * 操作订阅与恢复（W9）：
 * - SSE 通知只提供更新后的快照（按 version 与 outboxSeq 去重），不是事实源；
 * - 刷新 / 重连调用 {@link resync}：先 `operations.list`，再对未决操作读持久事件与当前快照；
 * - 终态副作用（补读会话、刷新列表）每进入一个终态只触发一次，重连补回终态同样会触发；
 * - 终态不可被迟到的旧快照重新打开；快照引用稳定，可经 `useSyncExternalStore` 订阅。
 */
export class OperationStore {
  private readonly state = new Map<string, OperationView>();
  private readonly eventCursors = new Map<string, number>();
  private readonly outboxSeqs = new Map<string, number>();
  private readonly notifiedTerminal = new Map<string, OperationState>();
  private readonly retiredTerminals = new Map<string, { readonly state: OperationState; readonly version: number }>();
  private readonly tracked = new Set<string>();
  private readonly listeners = new Set<(snapshot: OperationStoreSnapshot) => void>();
  private readonly terminalListeners = new Set<(operation: OperationView) => void>();
  private readonly waiters = new Map<string, Set<OperationWaiter>>();
  private readonly cancelIntents = new Set<string>();
  private readonly cancelDrives = new Map<string, Promise<void>>();
  private current: OperationStoreSnapshot = Object.freeze({
    operations: Object.freeze({}), cursors: Object.freeze({}), synced: false, lastError: undefined, droppedNotifications: 0,
  });
  private synced = false;
  private lastError: string | undefined;
  private droppedNotifications = 0;
  private resyncPromise: Promise<void> | null = null;
  private readonly maxRetainedTerminals: number;

  public constructor(private readonly api: OperationApiPort, options: OperationStoreOptions = {}) {
    const configured = options.maxRetainedTerminals ?? 256;
    if (!Number.isInteger(configured) || configured < 1) {
      throw new RangeError('maxRetainedTerminals must be a positive integer');
    }
    this.maxRetainedTerminals = configured;
    this.loadCancelIntents();
  }

  /** 订阅快照变化（React `useSyncExternalStore` 入口）。 */
  public subscribe(listener: (snapshot: OperationStoreSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** 操作进入终态时通知流控制器（以持久事件与 thread snapshot 为准补读）；每个终态只通知一次。 */
  public onTerminal(listener: (operation: OperationView) => void): () => void {
    this.terminalListeners.add(listener);
    return () => { this.terminalListeners.delete(listener); };
  }

  /** 稳定引用快照。 */
  public snapshot(): OperationStoreSnapshot {
    return this.current;
  }

  public get(id: string): OperationView | undefined {
    return this.state.get(id);
  }

  /** 当前尚未终态的操作（界面可显示运行中队列）。 */
  public activeIds(): string[] {
    return [...this.state.values()].filter((operation) => !SETTLED.includes(operation.state)).map((operation) => operation.id);
  }

  /**
   * 登记本页面已提交的操作 ID：重连恢复时即使列表分页未覆盖，也会逐个查询。
   * @param id 操作 ID
   */
  public track(id: string): void {
    if (id !== '' && this.state.get(id)?.state !== 'succeeded') {
      const state = this.state.get(id)?.state;
      if (state === undefined || !SETTLED.includes(state)) this.tracked.add(id);
    }
  }

  /** 只接受更高版本；终态保持不可变（needs_reconciliation 核对后可转真实终态）。 */
  public apply(operation: OperationView): boolean {
    const previous = this.state.get(operation.id);
    const retired = this.retiredTerminals.get(operation.id);
    if (previous === undefined && retired !== undefined) {
      return false;
    }
    if (previous !== undefined && operation.version <= previous.version) {
      this.emitTerminalIfNeeded(previous);
      return false;
    }
    if (previous !== undefined && TERMINAL.includes(previous.state) && previous.state !== 'needs_reconciliation') {
      this.emitTerminalIfNeeded(previous);
      return false;
    }
    this.state.set(operation.id, operation);
    this.tracked.add(operation.id);
    this.retireTerminals();
    if (SETTLED.includes(operation.state)) {
      OperationKey.settle(operation.id);
      this.tracked.delete(operation.id);
    }
    this.emit();
    this.emitTerminalIfNeeded(operation);
    return true;
  }

  /**
   * 断线/刷新恢复：拉取持久快照事实，再为未决操作读取持久事件游标。
   * 并发调用合并为一次；失败保留已有快照与错误原因，不把失败伪装成已同步。
   * @param signal 可选取消信号（页面卸载时中止）
   */
  public resync(signal?: AbortSignal): Promise<void> {
    if (this.resyncPromise !== null) return this.resyncPromise;
    const run = this.runResync(signal).finally(() => { this.resyncPromise = null; });
    this.resyncPromise = run;
    return run;
  }

  private async runResync(signal?: AbortSignal): Promise<void> {
    try {
      let recoveryError: string | undefined;
      const listed = new Map<string, OperationView>();
      let cursor: string | undefined;
      for (let page = 0; page < 4; page += 1) {
        if (signal?.aborted) return;
        const result = await this.api.list(
          { limit: 100, ...(cursor === undefined ? {} : { cursor }) },
          signal === undefined ? {} : { signal },
        );
        for (const item of result.items) listed.set(item.id, item);
        if (result.nextCursor === undefined || result.nextCursor === '' || listed.size >= 400) break;
        cursor = result.nextCursor;
      }
      const pendingIds = new Set<string>([...this.tracked, ...OperationKey.pendingOperationIds(), ...this.cancelIntents]);
      for (const id of pendingIds) {
        if (listed.has(id)) continue;
        try {
          const fetched = await this.api.get(id, signal === undefined ? {} : { signal });
          if (signal?.aborted) return;
          listed.set(id, fetched);
        } catch (error) {
          if (error instanceof RpcError && error.appCode === 'not_found') {
            OperationKey.forget(id);
            this.tracked.delete(id);
            this.forgetCancelIntent(id);
            continue;
          }
          // 单个操作读取失败不让整轮恢复作废，其余事实仍然落地；错误状态最后汇入 lastError。
          if (!signal?.aborted) recoveryError = error instanceof Error ? error.message : String(error);
        }
      }
      for (const operation of listed.values()) this.reconcileSnapshot(operation);
      for (const item of listed.values()) {
        if (!ACTIVE.includes(item.state) && item.state !== 'needs_reconciliation') continue;
        if (signal?.aborted) return;
        try {
          const page = await this.api.events(item.id, this.eventCursors.get(item.id) ?? 0, 100, signal === undefined ? {} : { signal });
          if (signal?.aborted) return;
          for (const event of page.events) this.noteCursor(item.id, event.seq);
          this.reconcileSnapshot(page.operation);
        } catch (error) {
          if (signal?.aborted) return;
          recoveryError = error instanceof Error ? error.message : String(error);
        }
      }
      if (signal?.aborted) return;
      // 成功重试恢复后不能继续展示上一轮失败；只保留本轮仍存在的部分失败。
      this.lastError = recoveryError;
      this.synced = true;
      this.emit();
      for (const [id, operation] of [...this.state.entries()]) {
        if (this.state.get(id) === operation) this.emitTerminalIfNeeded(operation);
      }
      for (const id of [...this.cancelIntents]) this.driveCancelInBackground(id);
      this.settleWaiters();
    } catch (error) {
      if (!signal?.aborted) this.lastError = error instanceof Error ? error.message : String(error);
      this.emit();
    }
  }

  /** 处理 SSE operation.* 通知；按版本与单调 outboxSeq 去重，畸形载荷丢弃并计数。 */
  public receive(params: Record<string, unknown>): void {
    const operation = operationFromNotification(params);
    if (operation === undefined) {
      this.droppedNotifications += 1;
      this.emit();
      return;
    }
    const seq = typeof params['outboxSeq'] === 'number' && Number.isFinite(params['outboxSeq']) ? params['outboxSeq'] : undefined;
    const previousSeq = this.outboxSeqs.get(operation.id);
    if (seq !== undefined && previousSeq !== undefined && seq <= previousSeq) return;
    if (seq !== undefined) this.outboxSeqs.set(operation.id, seq);
    this.apply(operation);
    this.driveCancelInBackground(operation.id);
  }

  /** 请求取消：带上已知版本；版本冲突时先重同步再尝试一次，不把失败伪造成已取消。 */
  public cancel(id: string, signal?: AbortSignal): Promise<OperationView> {
    this.rememberCancelIntent(id);
    return this.driveCancel(id, signal).catch((error: unknown) => {
      // 瞬时故障保留意图：重连/后续通知到来时继续送达取消；只有确定性拒绝或终态才释放。
      if (!RequestPolicy.isTransientFailure(error)) this.forgetCancelIntent(id);
      throw error;
    });
  }

  private driveCancel(id: string, signal?: AbortSignal): Promise<OperationView> {
    const inFlight = this.cancelDrives.get(id);
    if (inFlight !== undefined) {
      return inFlight.then(() => {
        const current = this.state.get(id);
        if (current !== undefined && !CANCELABLE.includes(current.state) && current.state !== 'canceling') return current;
        return this.performCancel(id, signal);
      });
    }
    const run = this.performCancel(id, signal).finally(() => { this.cancelDrives.delete(id); });
    this.cancelDrives.set(id, run.then(() => undefined, () => undefined));
    return run;
  }

  private async performCancel(id: string, signal?: AbortSignal): Promise<OperationView> {
    const current = this.state.get(id);
    if (current !== undefined && !CANCELABLE.includes(current.state)) {
      if (current.state === 'needs_reconciliation') {
        this.forgetCancelIntent(id);
        throw new RpcError('rpc-error', '操作结果未知，需先核对外部副作用，不能直接取消', undefined, undefined, {
          appCode: 'conflict', category: 'conflict', retryable: false,
        });
      }
      this.forgetCancelIntent(id);
      return current;
    }
    try {
      const next = await this.api.cancel(id, current?.version, signal === undefined ? {} : { signal });
      this.apply(next);
      if (!CANCELABLE.includes(next.state) && next.state !== 'canceling') this.forgetCancelIntent(id);
      return this.state.get(id) ?? next;
    } catch (error) {
      const rpc = error instanceof RpcError ? error : undefined;
      const versionConflict = rpc?.appCode === 'conflict';
      if (!RequestPolicy.isTransientFailure(error) && !versionConflict) {
        this.forgetCancelIntent(id);
        throw error;
      }
      if (versionConflict) await this.resync(signal);
      const fresh = this.state.get(id);
      if (fresh === undefined) {
        if (versionConflict) {
          this.forgetCancelIntent(id);
          throw error;
        }
        // A transient transport failure may arrive before any snapshot has been observed.
        // Retry once immediately; a second transient failure keeps the intent for recovery.
        const retry = await this.api.cancel(id, current?.version, signal === undefined ? {} : { signal });
        this.apply(retry);
        if (!CANCELABLE.includes(retry.state) && retry.state !== 'canceling') this.forgetCancelIntent(id);
        return this.state.get(id) ?? retry;
      }
      if (!versionConflict && !CANCELABLE.includes(fresh.state)) {
        if (fresh.state === 'canceling') return fresh;
        if (fresh.state !== 'needs_reconciliation') {
          this.forgetCancelIntent(id);
          return fresh;
        }
      }
      const next = await this.api.cancel(id, fresh.version, signal === undefined ? {} : { signal });
      this.apply(next);
      if (!CANCELABLE.includes(next.state) && next.state !== 'canceling') this.forgetCancelIntent(id);
      return this.state.get(id) ?? next;
    }
  }

  /** 取消意图持久化：页面刷新/断网后，恢复流程继续把已请求的取消送达，直到终态。 */
  private rememberCancelIntent(id: string): void {
    this.cancelIntents.add(id);
    this.persistCancelIntents();
  }

  private forgetCancelIntent(id: string): void {
    if (this.cancelIntents.delete(id)) this.persistCancelIntents();
  }

  /** 取消驱动失败不抛出：瞬时错误保留意图，等下一次重连恢复；鉴权/冲突已释放意图。 */
  private driveCancelInBackground(id: string): void {
    if (!this.cancelIntents.has(id)) return;
    if (this.cancelDrives.has(id)) return;
    void this.driveCancel(id).catch(() => { /* 保留或清除意图由 performCancel 决定 */ });
  }

  private loadCancelIntents(): void {
    try {
      const raw = globalThis.localStorage?.getItem(CANCEL_INTENT_STORAGE_KEY);
      if (raw === null || raw === undefined) return;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const now = Date.now();
      for (const entry of parsed.slice(0, 64)) {
        if (typeof entry === 'object' && entry !== null
          && typeof (entry as { id?: unknown }).id === 'string'
          && typeof (entry as { at?: unknown }).at === 'number'
          && now - Number((entry as { at: number }).at) <= CANCEL_INTENT_TTL_MS) {
          this.cancelIntents.add((entry as { id: string }).id);
        }
      }
    } catch { /* 隐私模式 / 坏存储：只在内存保留取消意图。 */ }
  }

  private persistCancelIntents(): void {
    try {
      const storage = globalThis.localStorage;
      if (storage === undefined) return;
      const now = Date.now();
      storage.setItem(CANCEL_INTENT_STORAGE_KEY, JSON.stringify([...this.cancelIntents].slice(0, 64).map((id) => ({ id, at: now }))));
    } catch { /* 写失败不影响本页面送达取消。 */ }
  }

  /**
   * 等待某操作进入终态：优先使用已观察到的快照，其次订阅通知/恢复结果。
   * 只观察持久事实，不读取原提交请求的闭包；signal 中止只结束等待，不会取消已提交操作。
   * @param id 操作 ID
   * @param signal 取消等待信号（用户停止 / 页面切换）
   * @returns 终态快照
   */
  public waitForTerminal(id: string, signal?: AbortSignal): Promise<OperationView> {
    const existing = this.state.get(id);
    if (existing !== undefined && SETTLED.includes(existing.state)) return Promise.resolve(existing);
    return new Promise<OperationView>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('The operation wait was aborted.', 'AbortError'));
        return;
      }
      const waiter: OperationWaiter = {
        resolve,
        reject,
        cleanup: () => { signal?.removeEventListener('abort', onAbort); },
      };
      const onAbort = (): void => {
        const set = this.waiters.get(id);
        set?.delete(waiter);
        if (set?.size === 0) this.waiters.delete(id);
        waiter.cleanup();
        reject(new DOMException('The operation wait was aborted.', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const set = this.waiters.get(id) ?? new Set<OperationWaiter>();
      set.add(waiter);
      this.waiters.set(id, set);
    });
  }

  private reconcileSnapshot(operation: OperationView): void {
    const current = this.state.get(operation.id);
    if (current !== undefined) {
      if (operation.version <= current.version) return;
      if (TERMINAL.includes(current.state) && !TERMINAL.includes(operation.state)) return;
    }
    this.apply(operation);
  }

  private emitTerminalIfNeeded(operation: OperationView): void {
    if (!SETTLED.includes(operation.state)) return;
    this.forgetCancelIntent(operation.id);
    if (this.notifiedTerminal.get(operation.id) === operation.state) return;
    this.notifiedTerminal.set(operation.id, operation.state);
    this.tracked.delete(operation.id);
    for (const listener of [...this.terminalListeners]) listener(operation);
  }

  private settleWaiters(): void {
    for (const [id, waiters] of [...this.waiters]) {
      const operation = this.state.get(id);
      if (operation === undefined || !SETTLED.includes(operation.state)) continue;
      this.waiters.delete(id);
      for (const waiter of waiters) {
        waiter.cleanup();
        waiter.resolve(operation);
      }
    }
  }

  private noteCursor(operationId: string, seq: number): void {
    if (Number.isFinite(seq) && seq > (this.eventCursors.get(operationId) ?? 0)) this.eventCursors.set(operationId, seq);
  }

  /** Bound terminal memory while retaining tombstones so late replays never reopen or re-notify. */
  private retireTerminals(): void {
    let terminalCount = [...this.state.values()].filter((operation) => TERMINAL.includes(operation.state)).length;
    for (const [id, operation] of [...this.state.entries()]) {
      if (terminalCount <= this.maxRetainedTerminals) break;
      if (!TERMINAL.includes(operation.state)) continue;
      if ((this.waiters.get(id)?.size ?? 0) > 0) continue;
      this.retiredTerminals.set(id, { state: operation.state, version: operation.version });
      this.state.delete(id);
      this.notifiedTerminal.delete(id);
      this.eventCursors.delete(id);
      this.outboxSeqs.delete(id);
      terminalCount -= 1;
    }
    const tombstoneLimit = this.maxRetainedTerminals * 2;
    while (this.retiredTerminals.size > tombstoneLimit) {
      const oldest = this.retiredTerminals.keys().next().value;
      if (oldest === undefined) break;
      this.retiredTerminals.delete(oldest);
    }
  }

  private emit(): void {
    this.settleWaiters();
    this.current = Object.freeze({
      operations: Object.freeze(Object.fromEntries(this.state)),
      cursors: Object.freeze(Object.fromEntries(this.eventCursors)),
      synced: this.synced,
      lastError: this.lastError,
      droppedNotifications: this.droppedNotifications,
    });
    for (const listener of [...this.listeners]) listener(this.current);
  }
}

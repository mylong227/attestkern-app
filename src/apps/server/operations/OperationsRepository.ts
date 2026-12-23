import { createHash, randomUUID } from 'node:crypto';
import type { AppErrorCode, AppErrorEffect, OperationEventView, OperationState, OperationView } from '@attestkern/app-contracts';
import { APP_ERROR_CATALOG, OPERATION_STATES, OPERATION_TRANSITIONS } from '@attestkern/app-contracts';
import { AppError } from '../runtime/AppError.ts';
import type { StorageKit } from '../storage/StorageKit.ts';
import type { WorkspaceMetadataStore } from '../storage/WorkspaceMetadataStore.ts';

type OperationRow = {
  readonly id: string;
  readonly workspace_id: string | null;
  readonly kind: string;
  readonly target_type: string | null;
  readonly target_id: string | null;
  readonly session_id: string | null;
  readonly state: OperationState;
  readonly idempotency_key: string | null;
  readonly input_digest: string;
  readonly input_json: string;
  readonly result_json: string | null;
  readonly error_json: string | null;
  readonly progress_json: string | null;
  readonly owner_epoch: number;
  readonly operation_version: number;
  readonly created_at: string;
  readonly updated_at: string;
};

export interface OperationRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly kind: string;
  readonly targetType?: string;
  readonly targetId?: string;
  readonly sessionId?: string;
  readonly state: OperationState;
  readonly idempotencyKey?: string;
  readonly inputDigest: string;
  readonly input: Record<string, unknown>;
  readonly result?: unknown;
  readonly error?: { readonly code: AppErrorCode; readonly message: string; readonly retryable?: boolean; readonly effect?: AppErrorEffect };
  readonly progress?: Record<string, unknown>;
  readonly ownerEpoch: number;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StartOperationInput {
  readonly workspaceId: string;
  readonly workspaceRoot: string;
  readonly kind: string;
  readonly idempotencyKey?: string;
  readonly sessionId?: string;
  readonly targetType?: string;
  readonly targetId?: string;
  readonly input: Record<string, unknown>;
  readonly ownerEpoch: number;
  readonly correlation?: { readonly requestId?: string; readonly traceId?: string };
}

/** SQLite 操作账本：意图、状态、结果与事件；唯一事务入口由 StorageKit 提供。 */
export class OperationsRepository {
  /** 幂等键的默认有效期；过期后仍由 operations 行保留防重与审计证据。 */
  private static readonly idempotencyTtlMs = 30 * 86_400_000;

  public constructor(
    private readonly storage: StorageKit,
    private readonly metadata: WorkspaceMetadataStore,
  ) {}

  public start(input: StartOperationInput): { readonly operation: OperationRecord; readonly created: boolean } {
    const digest = createHash('sha256').update(canonicalJson(input.input)).digest('hex');
    return this.storage.transaction(() => {
      const registeredWorkspace = this.metadata.ensureWorkspace(input.workspaceRoot);
      if (registeredWorkspace !== input.workspaceId) {
        throw AppError.conflict('工作区身份与操作账本不一致');
      }
      if (input.idempotencyKey !== undefined && input.idempotencyKey !== '') {
        const existing = this.findIdempotency(input.workspaceId, input.kind, input.idempotencyKey);
        if (existing !== undefined) {
          if (existing.request_digest !== digest) throw AppError.conflict('幂等键已用于不同的请求内容');
          const operation = this.require(existing.operation_id);
          return { operation, created: false };
        }
        const duplicate = this.storage.get<OperationRow>(
          'SELECT * FROM operations WHERE workspace_id=? AND kind=? AND idempotency_key=?',
          input.workspaceId, input.kind, input.idempotencyKey,
        );
        if (duplicate !== undefined) {
          if (duplicate.input_digest !== digest) throw AppError.conflict('幂等键已用于不同的请求内容');
          return { operation: this.decode(duplicate), created: false };
        }
      }
      const id = `op_${randomUUID().replaceAll('-', '')}`;
      const now = new Date().toISOString();
      this.storage.run(
        `INSERT INTO operations(id,workspace_id,kind,target_type,target_id,session_id,state,idempotency_key,input_digest,input_json,owner_epoch,operation_version,created_at,updated_at)
         VALUES(?,?,?,?,?,?,'queued',?,?,?,?,1,?,?)`,
        id, input.workspaceId, input.kind, input.targetType ?? null, input.targetId ?? null, input.sessionId ?? null,
        input.idempotencyKey ?? null, digest, JSON.stringify(input.input), input.ownerEpoch, now, now,
      );
      if (input.idempotencyKey !== undefined && input.idempotencyKey !== '') {
        const expiresAt = new Date(Date.parse(now) + OperationsRepository.idempotencyTtlMs).toISOString();
        this.storage.run(
          'INSERT INTO idempotency_keys(scope,key,request_digest,operation_id,created_at,expires_at) VALUES(?,?,?,?,?,?)',
          OperationsRepository.idempotencyScope(input.workspaceId, input.kind), input.idempotencyKey, digest, id, now, expiresAt,
        );
      }
      this.appendEvent(id, 'operation.queued', { state: OPERATION_STATES.queued, ...input.correlation }, now);
      this.emitOutbox(id, 'operation.queued', now, input.correlation);
      return { operation: this.require(id), created: true };
    });
  }

  public require(id: string): OperationRecord {
    const row = this.storage.get<OperationRow>('SELECT * FROM operations WHERE id=?', id);
    if (row === undefined) throw AppError.notFound(`操作不存在：${id}`);
    return this.decode(row);
  }

  public find(id: string): OperationRecord | undefined {
    const row = this.storage.get<OperationRow>('SELECT * FROM operations WHERE id=?', id);
    return row === undefined ? undefined : this.decode(row);
  }

  /** 操作 ID 是全局随机标识，但读取仍显式限定当前工作区，防止切换项目后串读。 */
  public requireForWorkspace(id: string, workspaceId: string): OperationRecord {
    const row = this.storage.get<OperationRow>('SELECT * FROM operations WHERE id=? AND workspace_id=?', id, workspaceId);
    if (row === undefined) throw AppError.notFound(`操作不存在：${id}`);
    return this.decode(row);
  }

  public get isOpen(): boolean { return !this.storage.closed; }

  public pendingOutbox(limit = 500): Array<{
    readonly seq: number; readonly eventType: string; readonly aggregateType: string; readonly aggregateId: string;
    readonly workspaceId?: string | undefined;
  }> {
    return this.storage.all<{
      seq: number; event_type: string; aggregate_type: string; aggregate_id: string;
      workspace_id: string | null;
    }>(
      `SELECT o.seq,o.event_type,o.aggregate_type,o.aggregate_id,op.workspace_id
       FROM outbox o LEFT JOIN operations op ON op.id=o.aggregate_id AND o.aggregate_type='operation'
       WHERE o.published_at IS NULL AND o.aggregate_type='operation'
       ORDER BY o.seq LIMIT ?`,
      Math.max(1, Math.min(1000, Math.floor(limit))),
    ).map((row) => ({
      seq: Number(row.seq), eventType: row.event_type, aggregateType: row.aggregate_type, aggregateId: row.aggregate_id,
      ...(row.workspace_id === null ? {} : { workspaceId: row.workspace_id }),
    }));
  }

  public markOutboxPublished(seq: number): void {
    this.storage.run('UPDATE outbox SET published_at=?, attempts=attempts+1, last_error=NULL WHERE seq=? AND published_at IS NULL',
      new Date().toISOString(), seq);
  }

  public markOutboxFailed(seq: number, error: string): void {
    this.storage.run('UPDATE outbox SET attempts=attempts+1, last_error=? WHERE seq=? AND published_at IS NULL',
      error.slice(0, 100), seq);
  }

  /** 启动恢复后需通知客户端的状态（只审视已由本 epoch 接管的未知结果）。 */
  public recoveryCandidates(workspaceId: string, ownerEpoch: number): OperationRecord[] {
    return this.storage.all<OperationRow>(
      `SELECT * FROM operations WHERE workspace_id=? AND owner_epoch=? AND state IN ('interrupted','needs_reconciliation')`,
      workspaceId, ownerEpoch,
    ).map((row) => this.decode(row));
  }

  /** 当前本工作区仍处于未终态或需核对的操作；关闭与诊断必须以持久事实为准。 */
  public activeForWorkspace(workspaceId: string): OperationRecord[] {
    return this.storage.all<OperationRow>(
      `SELECT * FROM operations WHERE workspace_id=?
       AND state IN ('queued','running','waiting_input','canceling','needs_reconciliation') ORDER BY created_at`,
      workspaceId,
    ).map((row) => this.decode(row));
  }

  public list(filter: {
    readonly workspaceId: string;
    readonly sessionId?: string;
    readonly state?: OperationState;
    readonly limit?: number;
    readonly cursor?: string;
  }): { readonly items: OperationRecord[]; readonly nextCursor?: string } {
    const limit = Math.max(1, Math.min(200, Math.floor(filter.limit ?? 50)));
    const clauses = ['workspace_id=?'];
    const params: (string | number)[] = [filter.workspaceId];
    if (filter.sessionId !== undefined) { clauses.push('session_id=?'); params.push(filter.sessionId); }
    if (filter.state !== undefined) { clauses.push('state=?'); params.push(filter.state); }
    if (filter.cursor !== undefined && filter.cursor !== '') {
      const cursor = Buffer.from(filter.cursor, 'base64url').toString('utf8');
      const sep = cursor.indexOf('\u0000');
      if (sep <= 0) throw AppError.validation('无效的操作分页游标');
      clauses.push('(updated_at < ? OR (updated_at = ? AND id < ?))');
      params.push(cursor.slice(0, sep), cursor.slice(0, sep), cursor.slice(sep + 1));
    }
    params.push(limit + 1);
    const rows = this.storage.all<OperationRow>(
      `SELECT * FROM operations WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC, id DESC LIMIT ?`,
      ...params,
    );
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page.at(-1);
    return {
      items: page.map((row) => this.decode(row)),
      ...(hasMore && last !== undefined
        ? { nextCursor: Buffer.from(`${last.updated_at}\u0000${last.id}`).toString('base64url') }
        : {}),
    };
  }

  /**
   * 乐观锁状态迁移：先校验当前版本与合法迁移，再更新并追加同序号事件+outbox。
   * terminal 不能被 cancel/retry 覆盖。
   */
  public transition(
    id: string,
    expectedVersion: number | undefined,
    next: OperationState,
    patch: Partial<Pick<OperationRecord, 'result' | 'error' | 'progress'>> = {},
    correlation: { readonly requestId?: string; readonly traceId?: string } = {},
  ): OperationRecord {
    return this.storage.transaction(() => {
      const current = this.require(id);
      if (expectedVersion !== undefined && current.version !== expectedVersion) {
        throw AppError.conflict('操作版本已变化，请刷新后重试');
      }
      if (!OPERATION_TRANSITIONS[current.state].includes(next)) {
        throw AppError.conflict(`操作状态不允许从 ${current.state} 变为 ${next}`);
      }
      if (next === 'succeeded' && patch.result === undefined) {
        throw AppError.validation('操作成功结果不能为空');
      }
      if (next === 'failed' && patch.error === undefined) throw AppError.validation('操作失败必须带结构化错误');
      if (next === 'canceled' && patch.error === undefined) throw AppError.validation('取消必须带结构化原因');
      const now = new Date().toISOString();
      const resultJson = patch.result === undefined ? null : JSON.stringify(patch.result);
      const errorJson = patch.error === undefined ? null : JSON.stringify(patch.error);
      const progressJson = patch.progress === undefined ? null : JSON.stringify(patch.progress);
      this.storage.run(
        `UPDATE operations SET state=?, result_json=COALESCE(?, result_json), error_json=COALESCE(?, error_json),
         progress_json=COALESCE(?, progress_json), operation_version=operation_version+1, updated_at=? WHERE id=? AND operation_version=?`,
        next, resultJson, errorJson, progressJson, now, id, current.version,
      );
      this.appendEvent(id, `operation.${next}`, {
        state: next,
        ...correlation,
        ...(patch.progress === undefined ? {} : { progress: patch.progress }),
        ...(patch.error === undefined ? {} : { error: patch.error }),
      }, now);
      this.emitOutbox(id, `operation.${next}`, now, correlation);
      return this.require(id);
    });
  }

  public progress(id: string, expectedVersion: number, progress: Record<string, unknown>): OperationRecord {
    return this.storage.transaction(() => {
      const current = this.require(id);
      if (current.version !== expectedVersion) throw AppError.conflict('操作版本已变化');
      if (!['running', 'waiting_input', 'canceling'].includes(current.state)) {
        throw AppError.conflict(`操作状态 ${current.state} 不接受进度`);
      }
      const now = new Date().toISOString();
      this.storage.run(
        'UPDATE operations SET progress_json=?, operation_version=operation_version+1, updated_at=? WHERE id=? AND operation_version=?',
        JSON.stringify(progress), now, id, expectedVersion,
      );
      this.appendEvent(id, 'operation.progress', { progress }, now);
      this.emitOutbox(id, 'operation.progress', now);
      return this.require(id);
    });
  }

  public events(id: string, after = 0, limit = 100): OperationEventView[] {
    this.require(id);
    return this.storage.all<{
      seq: number; time: string; type: string; data_json: string;
    }>(
      'SELECT seq,time,type,data_json FROM operation_events WHERE operation_id=? AND seq>? ORDER BY seq LIMIT ?',
      id, Math.max(0, Math.floor(after)), Math.max(1, Math.min(500, Math.floor(limit))),
    ).map((row) => ({
      id,
      seq: Number(row.seq),
      time: row.time,
      type: row.type,
      data: OperationsRepository.record(row.data_json),
    }));
  }

  /** 启动恢复：只有本进程新 owner epoch 能恢复遗留非终态操作，不自动重放外部副作用。 */
  public recover(workspaceId: string, ownerEpoch: number): number {
    return this.storage.transaction(() => {
      // 同一数据库可能被另一个工作区的 owner 进程打开；只能接管本工作区、且非当前进程 epoch 的遗留操作。
      const rows = this.storage.all<OperationRow>(
        `SELECT * FROM operations WHERE workspace_id=? AND owner_epoch<>?
         AND state IN ('queued','running','waiting_input','canceling') ORDER BY created_at`,
        workspaceId, ownerEpoch,
      );
      if (rows.length === 0) return 0;
      const now = new Date().toISOString();
      for (const row of rows) {
        const next: OperationState = row.state === OPERATION_STATES.running || row.state === OPERATION_STATES.waitingInput || row.state === OPERATION_STATES.canceling
          ? 'needs_reconciliation'
          : 'interrupted';
        this.storage.run(
          `UPDATE operations SET state=?, owner_epoch=?, error_json=?, operation_version=operation_version+1, updated_at=? WHERE id=? AND operation_version=?`,
          next, ownerEpoch, JSON.stringify({
            code: 'unavailable',
            message: next === 'needs_reconciliation'
              ? '服务在操作执行期间中断；外部副作用未知，请先核对结果'
              : '服务在操作开始前中断；请显式重试',
            retryable: false,
            effect: next === 'needs_reconciliation' ? 'possible' : 'none',
          }), now, row.id, row.operation_version,
        );
        this.appendEvent(row.id, `operation.${next}`, { state: next, recoveredFrom: row.state }, now);
        this.emitOutbox(row.id, `operation.${next}`, now);
      }
      return rows.length;
    });
  }

  public toView(operation: OperationRecord): OperationView {
    return {
      id: operation.id,
      kind: operation.kind,
      state: operation.state,
      ...(operation.sessionId === undefined ? {} : { sessionId: operation.sessionId }),
      ...(operation.targetType === undefined ? {} : { targetType: operation.targetType }),
      ...(operation.targetId === undefined ? {} : { targetId: operation.targetId }),
      version: operation.version,
      ...(operation.progress === undefined ? {} : { progress: operation.progress }),
      ...(operation.result === undefined ? {} : { result: operation.result }),
      ...(operation.error === undefined ? {} : { error: operation.error }),
      createdAt: operation.createdAt,
      updatedAt: operation.updatedAt,
      ownerEpoch: operation.ownerEpoch,
    };
  }

  private decode(row: OperationRow): OperationRecord {
    return {
      id: row.id,
      workspaceId: row.workspace_id ?? '',
      kind: row.kind,
      ...(row.target_type === null ? {} : { targetType: row.target_type }),
      ...(row.target_id === null ? {} : { targetId: row.target_id }),
      ...(row.session_id === null ? {} : { sessionId: row.session_id }),
      state: row.state,
      ...(row.idempotency_key === null ? {} : { idempotencyKey: row.idempotency_key }),
      inputDigest: row.input_digest,
      input: OperationsRepository.record(row.input_json),
      ...(row.result_json === null ? {} : { result: OperationsRepository.parseJson(row.result_json) }),
      ...(row.error_json === null ? {} : { error: OperationsRepository.errorOf(row.error_json) }),
      ...(row.progress_json === null ? {} : { progress: OperationsRepository.record(row.progress_json) }),
      ownerEpoch: Number(row.owner_epoch),
      version: Number(row.operation_version),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /** Parse a persisted JSON value without exposing raw parser text through RPC. */
  private static parseJson(raw: string): unknown {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw OperationsRepository.corruptRecord();
    }
  }

  /** Input, progress and event payloads must be JSON object records, not arrays or scalars. */
  private static record(raw: string): Record<string, unknown> {
    const parsed = OperationsRepository.parseJson(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw OperationsRepository.corruptRecord();
    return parsed as Record<string, unknown>;
  }

  private static corruptRecord(): AppError {
    return AppError.internal('Malformed persisted operation record', 'none');
  }

  /** 新记录以工作区隔离作用域；旧 `operation:<kind>` 行仅在其 operation 归属同一工作区时可重放。 */
  private findIdempotency(
    workspaceId: string,
    kind: string,
    key: string,
  ): { readonly operation_id: string; readonly request_digest: string } | undefined {
    for (const scope of [OperationsRepository.idempotencyScope(workspaceId, kind), `operation:${kind}`]) {
      const existing = this.storage.get<{ operation_id: string; request_digest: string }>(
        `SELECT k.operation_id,k.request_digest FROM idempotency_keys k
         JOIN operations o ON o.id=k.operation_id
         WHERE k.scope=? AND k.key=? AND o.workspace_id=?`,
        scope, key, workspaceId,
      );
      if (existing !== undefined) return existing;
    }
    return undefined;
  }

  private static idempotencyScope(workspaceId: string, kind: string): string {
    return `operation:${workspaceId}:${kind}`;
  }

  private appendEvent(operationId: string, type: string, data: Record<string, unknown>, time: string): void {
    const row = this.storage.get<{ next: number }>(
      'SELECT COALESCE(MAX(seq),0)+1 AS next FROM operation_events WHERE operation_id=?', operationId,
    );
    this.storage.run(
      'INSERT INTO operation_events(operation_id,seq,time,type,data_json) VALUES(?,?,?,?,?)',
      operationId, Number(row?.next ?? 1), time, type, JSON.stringify(data),
    );
  }

  private emitOutbox(
    id: string,
    eventType: string,
    now: string,
    correlation: { readonly requestId?: string; readonly traceId?: string } = {},
  ): void {
    this.storage.run(
      `INSERT INTO outbox(event_type,aggregate_type,aggregate_id,payload_json,created_at) VALUES(?,'operation',?,?,?)`,
      eventType, id, JSON.stringify({ operationId: id, ...correlation }), now,
    );
  }

  public workspaceFor(root: string): string {
    return this.metadata.workspaceId(root);
  }

  /** Stored operation errors may only carry catalog codes and known public fields. */
  private static errorOf(raw: string): NonNullable<OperationRecord['error']> {
    const parsed = OperationsRepository.record(raw) as Partial<NonNullable<OperationRecord['error']>>;
    const code = parsed.code !== undefined && Object.hasOwn(APP_ERROR_CATALOG, parsed.code)
      ? parsed.code
      : 'unavailable';
    return {
      code,
      message: typeof parsed.message === 'string' ? parsed.message : 'Operation failed',
      ...(typeof parsed.retryable === 'boolean' ? { retryable: parsed.retryable } : {}),
      ...(parsed.effect === 'none' || parsed.effect === 'possible' || parsed.effect === 'committed'
        ? { effect: parsed.effect }
        : {}),
    };
  }
}

/** 稳定键排序，避免同一对象不同键序被误判为不同幂等请求。 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

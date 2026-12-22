import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STATUS } from '@attestkern/app-contracts';
import { AppText } from '../../../i18n/AppText.ts';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import type { StorageKit } from '../../storage/StorageKit.ts';
import type { WorkspaceMetadataStore } from '../../storage/WorkspaceMetadataStore.ts';
import { AppError } from '../../runtime/AppError.ts';
import { DeliveryStoredState } from './DeliveryStoredState.ts';
import { DeliveryOrderState } from './DeliveryOrderState.ts';
import type { DeliveryOrderCommandOptions, DeliveryOrderStore } from './DeliveryOrderStore.ts';
import { DeliveryOutboxPublisher } from '../../collaboration/DeliveryOutboxPublisher.ts';
import { DeliveryCommandReceipts } from './DeliveryCommandReceipts.ts';

type StoredOrderRow = {
  readonly id: string;
  readonly request_id: string;
  readonly status: string;
  readonly version: number;
  readonly updated_at: string;
  readonly payload_json: string;
};

/**
 * 交付台账的 SQLite 权威实现：订单按行持久化，变更、版本校验、幂等结果与 outbox 同事务；
 * 首次打开某 scope 才一次性导入 legacy orders.json，此后旧文件只读留证、不再写入。
 */
export class SqliteDeliveryRepository implements DeliveryOrderStore {
  private readonly scopeId: string;
  private readonly workspaceId: string;
  private readonly outbox: DeliveryOutboxPublisher;
  public readonly directory: string;
  private closed = false;
  private compromiseHandler: () => void = () => {};
  private compromised = false;
  public readonly durableNotifications = true;

  public constructor(
    private readonly storage: StorageKit,
    private readonly metadata: WorkspaceMetadataStore,
    workspaceRoot: string,
    legacyDirectory: string,
    readonly repo: string,
    onCompromise: () => void = () => {},
  ) {
    this.directory = legacyDirectory;
    this.workspaceId = metadata.workspaceId(workspaceRoot);
    this.scopeId = createHash('sha256').update(legacyDirectory).digest('hex').slice(0, 32);
    this.compromiseHandler = onCompromise;
    this.outbox = new DeliveryOutboxPublisher(storage);
    this.guardStorage(() => this.storage.transaction(() => {
      this.metadata.ensureWorkspace(workspaceRoot);
      const existing = this.storage.get<{ scope_id: string }>('SELECT scope_id FROM delivery_scopes WHERE scope_id=?', this.scopeId);
      if (existing !== undefined) return;
      const legacyFile = join(legacyDirectory, 'orders.json');
      if (!existsSync(legacyFile)) {
        this.insertScope(0, undefined, undefined);
        this.metadata.recordLegacyImport(workspaceRoot, '.attestkern/orders.json', 'absent');
        return;
      }
      const bytes = readFileSync(legacyFile);
      const digest = createHash('sha256').update(bytes).digest('hex');
      let parsed: ReturnType<typeof DeliveryStoredState.parse>;
      try {
        parsed = DeliveryStoredState.parse(JSON.parse(bytes.toString('utf8')) as unknown);
      } catch {
        throw this.corruptOrder();
      }
      this.insertScope(0, legacyFile, digest);
      for (const order of parsed.orders) {
        this.insertOrder(order);
        const sequence = this.sequence() + 1;
        this.updateSequence(sequence, order.updatedAt);
        // The one-time import is an audit-visible durable change and must not reuse legacy sequence numbers.
        if (order.status !== STATUS.archived) this.commitOutbox(sequence, order.updatedAt, order.id);
      }
      this.metadata.recordLegacyImport(workspaceRoot, '.attestkern/orders.json', digest);
    }));
  }

  public setCompromiseHandler(handler: () => void): void { this.compromiseHandler = handler; }
  public bindNotifier(notify: (event: string, params: Record<string, unknown>) => void): void {
    this.notifier = notify;
    this.outbox.bind(notify);
  }

  public list(): DeliveryOrder[] {
    this.guardOpen();
    return this.storage.all<StoredOrderRow>(
      'SELECT id,request_id,status,version,updated_at,payload_json FROM delivery_orders WHERE scope_id=? ORDER BY updated_at, id', this.scopeId,
    ).map((row) => this.decodeRow(row));
  }

  public sequence(): number {
    this.guardOpen();
    return Number(this.storage.get<{ sequence: number }>('SELECT sequence FROM delivery_scopes WHERE scope_id=?', this.scopeId)?.sequence ?? 0);
  }

  public get(id: string): DeliveryOrder {
    this.guardOpen();
    const row = this.storage.get<StoredOrderRow>(
      'SELECT id,request_id,status,version,updated_at,payload_json FROM delivery_orders WHERE scope_id=? AND id=?', this.scopeId, id,
    );
    if (row === undefined) throw AppError.notFound(AppText.t('交付单不存在'));
    return this.decodeRow(row);
  }

  public change(id: string, change: (order: DeliveryOrder) => void): DeliveryOrder {
    return this.commit(id, change, {});
  }

  public commandChange(id: string, change: (order: DeliveryOrder) => void, options: DeliveryOrderCommandOptions = {}): DeliveryOrder {
    return this.commit(id, change, options);
  }

  private commit(id: string, change: (order: DeliveryOrder) => void, options: DeliveryOrderCommandOptions): DeliveryOrder {
    this.guardOpen();
    const result = this.guardStorage(() => this.storage.transaction(() => {
      const original = this.get(id);
      const key = this.idempotencyKey(options.idempotencyKey);
      const requestDigest = DeliveryOrderState.intentDigest(options.intent);
      if (key !== undefined) {
        const duplicate = this.storage.get<{ value_json: string }>(
          'SELECT value_json FROM workspace_kv WHERE workspace_id=? AND namespace=? AND key=?',
          this.workspaceId, 'delivery_order_commands', `${this.scopeId}:${id}:${key}`,
        );
        if (duplicate !== undefined) {
          return { order: DeliveryCommandReceipts.replayed(id, requestDigest, duplicate.value_json), replayed: true };
        }
      }
      if (options.expectedVersion !== undefined && original.version !== options.expectedVersion) {
        throw AppError.conflict(AppText.t('交付单版本已变化，请刷新后重试'));
      }
      const order = DeliveryOrderState.applyChange(structuredClone(original), change);
      // Validation above is on the draft; only validated fields survive this commit.
      order.version = original.version + 1;
      order.updatedAt = new Date().toISOString();
      const sequence = this.sequence() + 1;
      this.updateOrder(order, sequence);
      if (key !== undefined) {
        this.storage.run(
          `INSERT INTO workspace_kv(workspace_id,namespace,key,value_json,version,updated_at)
           VALUES(?,?,?,?,1,?)`, this.workspaceId, 'delivery_order_commands', `${this.scopeId}:${id}:${key}`, JSON.stringify({ digest: requestDigest, response: order }), new Date().toISOString(),
        );
      }
      this.commitOutbox(sequence, order.updatedAt, order.id);
      return { order: structuredClone(order), replayed: false };
    }));
    // Transport notification happens only after commit; pending rows replay after restart.
    if (!result.replayed) this.flushOutbox();
    return structuredClone(result.order);
  }

  public add(order: DeliveryOrder): DeliveryOrder {
    this.guardOpen();
    const stored = this.guardStorage(() => this.storage.transaction(() => {
      const duplicate = this.storage.get<StoredOrderRow>(
        'SELECT id,request_id,status,version,updated_at,payload_json FROM delivery_orders WHERE scope_id=? AND request_id=?', this.scopeId, order.requestId,
      );
      if (duplicate !== undefined) return this.decodeRow(duplicate);
      if (this.storage.get('SELECT id FROM delivery_orders WHERE scope_id=? AND id=?', this.scopeId, order.id) !== undefined) {
        throw AppError.conflict(AppText.t('重复交付单'));
      }
      this.insertOrder(order);
      const sequence = this.sequence() + 1;
      this.updateSequence(sequence, order.updatedAt);
      this.commitOutbox(sequence, order.updatedAt, order.id);
      return structuredClone(order);
    }));
    this.flushOutbox();
    return stored;
  }

  public recover(): void {
    this.guardOpen();
    this.guardStorage(() => {
      for (const order of this.list()) {
        if (order.status !== STATUS.running && order.status !== STATUS.paused) continue;
        this.commandChange(order.id, (record) => {
          record.status = STATUS.needsAttention;
          if (record.candidate !== undefined && (record.candidate.status === STATUS.running || (record.candidate.status === undefined && record.candidate.commit === ''))) {
            record.candidate.status = STATUS.interrupted;
            delete record.candidate.observedHead;
            record.candidate.endedAt = new Date().toISOString();
            record.candidate.error = AppText.t('集成执行已中断，请核对候选工作区后重新集成');
          }
          for (const task of record.tasks) {
            if (!([STATUS.running, STATUS.queued] as readonly string[]).includes(task.status)) continue;
            task.status = STATUS.interrupted;
            task.reason = AppText.t('执行进程已结束，继续将创建新的执行记录');
            const attempt = task.attempts.at(-1);
            if (attempt?.status === STATUS.running) {
              attempt.status = STATUS.interrupted;
              attempt.endedAt = new Date().toISOString();
            }
          }
        });
      }
    });
    // Deliver pending durable rows, including state left by a previous process shutdown.
    this.flushOutbox();
  }

  public close(): void { this.closed = true; }

  private insertScope(sequence: number, legacySource: string | undefined, legacyDigest: string | undefined): void {
    this.storage.run(
      `INSERT INTO delivery_scopes(scope_id,workspace_id,sequence,legacy_source,legacy_digest,updated_at) VALUES(?,?,?,?,?,?)`,
      this.scopeId, this.workspaceId, sequence, legacySource ?? null, legacyDigest ?? null, new Date().toISOString(),
    );
  }

  private insertOrder(order: DeliveryOrder): void {
    this.storage.run(
      `INSERT INTO delivery_orders(scope_id,id,request_id,status,version,updated_at,payload_json) VALUES(?,?,?,?,?,?,?)`,
      this.scopeId, order.id, order.requestId, order.status, order.version, order.updatedAt, JSON.stringify(order),
    );
  }

  private updateOrder(order: DeliveryOrder, sequence: number): void {
    const changed = this.storage.run(
      `UPDATE delivery_orders SET status=?,version=?,updated_at=?,payload_json=? WHERE scope_id=? AND id=? AND version=?`,
      order.status, order.version, order.updatedAt, JSON.stringify(order), this.scopeId, order.id, order.version - 1,
    );
    if (Number(changed.changes) !== 1) throw AppError.conflict(AppText.t('交付单版本已变化，请刷新后重试'));
    this.updateSequence(sequence, order.updatedAt);
  }

  private updateSequence(sequence: number, now: string): void {
    this.storage.run('UPDATE delivery_scopes SET sequence=?,updated_at=? WHERE scope_id=?', sequence, now, this.scopeId);
  }

  /** Reservation row is inserted in the same transaction as the aggregate and becomes publishable at commit. */
  private commitOutbox(sequence: number, now: string, orderId: string): void {
    const payload = JSON.stringify({ repo: this.repo, orderId, sequence });
    this.storage.run(
      `INSERT INTO outbox(event_type,aggregate_type,aggregate_id,payload_json,created_at,published_at)
       VALUES('delivery.order.changed','delivery',?,?,?,NULL)`,
      `${this.scopeId}:${orderId}`, payload, now,
    );
  }

  private flushOutbox(): void {
    if (this.notifier === undefined || this.activeTransaction.depth > 0 || this.closed) return;
    try { this.outbox.flush(); } catch { /* committed state stays authoritative */ }
  }

  private idempotencyKey(value: string | undefined): string | undefined {
    if (value === undefined || value === '') return undefined;
    if (value.length > 128 || value.includes('\0')) throw AppError.validation('幂等键无效');
    return value;
  }

  private readonly activeTransaction = { depth: 0 };
  private notifier: ((event: string, params: Record<string, unknown>) => void) | undefined;
  private guardStorage<T>(action: () => T): T {
    this.activeTransaction.depth += 1;
    try { return action(); }
    catch (error) {
      if (this.isStorageFailure(error) && !this.compromised) { this.compromised = true; this.compromiseHandler(); }
      throw error;
    }
    finally { this.activeTransaction.depth -= 1; }
  }
  private isStorageFailure(error: unknown): boolean {
    if (error instanceof AppError) return error.appCode === 'internal' && error.effect !== 'none';
    return error instanceof Error && !(error instanceof TypeError) && /storage|database|SQLITE|closed|disk|I\/O/i.test(error.message);
  }

  private guardOpen(): void {
    if (this.closed || this.storage.closed || this.compromised) throw AppError.unavailable(AppText.t('任务中心正在关闭'));
  }

  /** Validate a persisted SQLite order and its index columns before returning a fresh snapshot. */
  private decodeRow(row: StoredOrderRow): DeliveryOrder {
    try {
      const parsed = DeliveryStoredState.parse({
        schema: 1, sequence: 0, orders: [JSON.parse(row.payload_json) as unknown],
      });
      const order = parsed.orders[0];
      if (order === undefined
        || order.id !== row.id
        || order.requestId !== row.request_id
        || order.status !== row.status
        || order.version !== row.version
        || order.updatedAt !== row.updated_at) {
        throw this.corruptOrder();
      }
      return structuredClone(order);
    } catch {
      throw this.corruptOrder();
    }
  }

  private corruptOrder(): AppError {
    return AppError.internal('Malformed persisted delivery order', 'none');
  }
}

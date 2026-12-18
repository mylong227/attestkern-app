import type { SQLInputValue, StatementSync } from 'node:sqlite';

/** 已应用迁移摘要。 */
export interface StorageMigrationRecord {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
  readonly appliedAt: string;
  readonly executionMs: number;
}

/** 待执行迁移摘要。 */
export interface PendingMigration {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
  readonly sql: string;
}

/** StorageKit 状态。 */
export interface StorageStatus {
  readonly path: string;
  readonly healthy: boolean;
  readonly journalMode: string;
  readonly schemaVersion: number;
  readonly pendingMigrations: readonly PendingMigration[];
  readonly migrations: readonly StorageMigrationRecord[];
}

/** 完整性检查结果。 */
export interface StorageVerifyResult {
  readonly ok: boolean;
  readonly integrity: readonly string[];
  readonly foreignKeyViolations: readonly Record<string, unknown>[];
}

/** 缓存/临时数据保留策略。 */
export interface StorageRetentionPolicy {
  readonly outboxPublishedDays: number;
  readonly idempotencyDays: number;
  readonly operationEventDays: number;
}

/** 应用自有可变状态底座；不替代内核会话、审计和安全文件系统。 */
export interface StorageKit {
  readonly path: string;
  readonly closed: boolean;
  close(): void;
  exec(sql: string): void;
  prepare(sql: string): StatementSync;
  run(sql: string, ...params: SQLInputValue[]): ReturnType<StatementSync['run']>;
  get<T extends Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T | undefined;
  all<T extends Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T[];
  transaction<T>(action: () => T): T;
  status(): StorageStatus;
  verify(): StorageVerifyResult;
  backup(to: string): Promise<void>;
  prune(policy: StorageRetentionPolicy): { outbox: number; idempotency: number; events: number };
}

import { COLLAB_ROLE } from '@attestkern/app-contracts';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CollaborationState } from '../../../../types/delivery/CollaborationState.ts';
import { CollaborationStateValidator } from './CollaborationStateValidator.ts';
import { FileLock } from '../../../../host/kernel/util.ts';
import { AppError } from '../../runtime/AppError.ts';

/** SQLite serializes cross-account mutations; no transaction remains open across I/O. */
export class CollaborationStore {
  private readonly db: DatabaseSync;
  private closed = false;
  private compromised = false;
  private readonly lock: FileLock | undefined;
  private readonly heartbeat: ReturnType<typeof setInterval> | undefined;
  public constructor(file: string, hostLease = false) {
    mkdirSync(dirname(file), { recursive: true });
    this.lock = hostLease ? new FileLock(file, { leaseMs: 30000, waitMs: 0 }) : undefined;
    if (this.lock && !this.lock.tryAcquire()) throw AppError.conflict('The collaboration workstation is already managed by another host process');
    this.heartbeat = this.lock ? setInterval(() => { try { if (!this.lock?.renew()) this.compromised = true; } catch { this.compromised = true; } }, 5000) : undefined;
    this.heartbeat?.unref();
    let database: DatabaseSync | undefined;
    try {
      database = new DatabaseSync(file); this.db = database;
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS collaboration (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL)');
      this.db.prepare('INSERT OR IGNORE INTO collaboration(id,document) VALUES(1,?)').run(JSON.stringify(this.initial()));
      this.read();
    } catch (error) { this.closed = true; clearInterval(this.heartbeat); database?.close(); this.lock?.release(); throw error; }
  }
  public read(): CollaborationState {
    if (this.closed) throw AppError.unavailable('Collaboration store is closed');
    if (this.compromised) throw AppError.conflict('Workstation lease was lost; stop and recover before continuing');
    this.lock?.assertHeld();
    const row = this.db.prepare('SELECT document FROM collaboration WHERE id=1').get();
    return CollaborationStateValidator.validate(CollaborationStore.decodeDocument(row?.['document']));
  }
  public change<T>(mutate: (state: CollaborationState) => T, expectedVersion?: number): T {
    if (this.closed) throw AppError.unavailable('Collaboration store is closed');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const state = this.read();
      if (expectedVersion !== undefined && state.version !== expectedVersion) throw AppError.conflict('Version conflict; refresh before saving');
      const result = mutate(state);
      // 幂等台账无界增长会撑大每次全量 JSON 读写；保留最近 1000 条足够去重与排障。
      if (state.operations.length > 1000) state.operations = state.operations.slice(-1000);
      state.version++;
      CollaborationStateValidator.validate(state);
      this.db.prepare('UPDATE collaboration SET document=? WHERE id=1').run(JSON.stringify(state));
      this.db.exec('COMMIT');
      return structuredClone(result);
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  public close(): void { if (!this.closed) { this.closed = true; clearInterval(this.heartbeat); this.db.close(); this.lock?.release(); } }
  /** Persisted documents are untrusted text; never let parser details escape the ledger boundary. */
  private static decodeDocument(raw: unknown): unknown {
    if (typeof raw !== 'string') throw AppError.internal('Malformed collaboration document', 'none');
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw AppError.internal('Malformed collaboration document', 'none');
    }
  }
  private initial(): CollaborationState {
    const createdAt = new Date().toISOString();
    const settings = { currency: 'USD', timeZone: 'Asia/Shanghai', authorCannotApprove: true, strictBudget: true, organizationLimitMicros: 100_000_000, projectLimitMicros: 100_000_000, projectLimits: {}, prices: [] };
    return { schema: 3, version: 1, organizations: [{ id: 'default-organization', name: '默认组织', ownerId: 'local-owner', active: true, createdAt, projectIds: [], repositoryIds: [], settings: structuredClone(settings) }], projectOrganizations: {}, webhooks: [], repositories: [], orders: [], members: [{ id: 'local-owner', name: '工作站所有者', role: COLLAB_ROLE.owner, repositoryIds: [], memberships: [{ organizationId: 'default-organization', role: COLLAB_ROLE.owner, repositoryIds: [], directories: [] }], active: true, tokenHash: '' }], accounts: [], charges: [], pullRequests: [], audit: [], operations: [], settings: { ...settings, team: { enabled: false, host: '127.0.0.1', port: 0 } } };
  }
}

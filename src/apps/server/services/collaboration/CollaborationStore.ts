import { COLLAB_ROLE } from '@attestkern/app-contracts';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CollaborationState } from '../../../../types/delivery/CollaborationState.ts';
import { CollaborationStateValidator } from './CollaborationStateValidator.ts';
import { FileLock } from '../../../../host/kernel/util.ts';
import { AppError } from '../../runtime/AppError.ts';
import type { GitHubCredentialBindings } from '../security/GitHubConnectionStore.ts';
import { GitHubConnectionStore } from '../security/GitHubConnectionStore.ts';
import type { WebhookSecretBindings } from '../security/WebhookSecretStore.ts';
import { WebhookSecretStore } from '../security/WebhookSecretStore.ts';

/** SQLite serializes cross-account mutations; no transaction remains open across I/O. */
export class CollaborationStore {
  private readonly db: DatabaseSync;
  private closed = false;
  private compromised = false;
  private readonly lock: FileLock | undefined;
  private readonly heartbeat: ReturnType<typeof setInterval> | undefined;
  private readonly githubBindings: GitHubCredentialBindings;
  private readonly webhookBindings: WebhookSecretBindings;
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
      this.db.exec('CREATE TABLE IF NOT EXISTS collaboration_effect_receipts (key TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL)');
      this.db.exec("CREATE TABLE IF NOT EXISTS collaboration_repair_intents (key TEXT PRIMARY KEY, repository_id TEXT NOT NULL, pull_id TEXT NOT NULL, order_id TEXT NOT NULL, actor_id TEXT NOT NULL, evidence TEXT NOT NULL, source TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','done','failed')), attempts INTEGER NOT NULL DEFAULT 0, result TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)");
      this.db.exec('CREATE TABLE IF NOT EXISTS collaboration_github_credentials (repository_id TEXT PRIMARY KEY, reference TEXT NOT NULL, updated_at TEXT NOT NULL)');
      this.db.exec('CREATE TABLE IF NOT EXISTS collaboration_webhook_credentials (webhook_id TEXT PRIMARY KEY, reference TEXT NOT NULL, updated_at TEXT NOT NULL)');
      this.db.prepare('INSERT OR IGNORE INTO collaboration(id,document) VALUES(1,?)').run(JSON.stringify(this.initial()));
      this.webhookBindings = {
        get: (webhookId) => {
          this.assertBindingAccess();
          const row = this.db.prepare('SELECT reference FROM collaboration_webhook_credentials WHERE webhook_id=?').get(webhookId);
          const reference = row?.['reference'];
          return typeof reference === 'string' && WebhookSecretStore.isReference(reference) ? reference : undefined;
        },
        set: (webhookId, reference) => {
          this.assertBindingAccess();
          if (!WebhookSecretStore.isReference(reference)) throw AppError.validation('Invalid webhook credential reference');
          this.db.prepare('INSERT INTO collaboration_webhook_credentials(webhook_id,reference,updated_at) VALUES(?,?,?) ON CONFLICT(webhook_id) DO UPDATE SET reference=excluded.reference,updated_at=excluded.updated_at').run(webhookId, reference, new Date().toISOString());
        },
        remove: (webhookId) => {
          this.assertBindingAccess();
          this.db.prepare('DELETE FROM collaboration_webhook_credentials WHERE webhook_id=?').run(webhookId);
        },
        ids: () => {
          this.assertBindingAccess();
          return this.db.prepare('SELECT webhook_id FROM collaboration_webhook_credentials ORDER BY webhook_id').all().map((row) => String(row['webhook_id']));
        },
      };
      // SQLite stores only opaque references; tokens and ciphertext remain in the OS credential store.
      this.githubBindings = {
        get: (repositoryId) => {
          this.assertBindingAccess();
          const row = this.db.prepare('SELECT reference FROM collaboration_github_credentials WHERE repository_id=?').get(repositoryId);
          const reference = row?.['reference'];
          return typeof reference === 'string' && GitHubConnectionStore.isReference(reference) ? reference : undefined;
        },
        set: (repositoryId, reference) => {
          this.assertBindingAccess();
          if (!GitHubConnectionStore.isReference(reference)) throw AppError.validation('Invalid GitHub credential reference');
          this.db.prepare('INSERT INTO collaboration_github_credentials(repository_id,reference,updated_at) VALUES(?,?,?) ON CONFLICT(repository_id) DO UPDATE SET reference=excluded.reference,updated_at=excluded.updated_at').run(repositoryId, reference, new Date().toISOString());
        },
        remove: (repositoryId) => {
          this.assertBindingAccess();
          this.db.prepare('DELETE FROM collaboration_github_credentials WHERE repository_id=?').run(repositoryId);
        },
        ids: () => {
          this.assertBindingAccess();
          return this.db.prepare('SELECT repository_id FROM collaboration_github_credentials ORDER BY repository_id').all().map((row) => String(row['repository_id']));
        },
      };
      this.read();
    } catch (error) { this.closed = true; clearInterval(this.heartbeat); database?.close(); this.lock?.release(); throw error; }
  }
  public githubCredentialBindings(): GitHubCredentialBindings { return this.githubBindings; }
  public webhookSecretBindings(): WebhookSecretBindings { return this.webhookBindings; }
  private assertBindingAccess(): void {
    if (this.closed) throw AppError.unavailable('Collaboration store is closed');
    if (this.compromised) throw AppError.conflict('Workstation lease was lost; stop and recover before continuing');
    this.lock?.assertHeld();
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
      // The bounded ledger is diagnostic only; receipts and repair intents use durable tables below.
      if (state.operations.length > 1000) {
        const retained = state.operations.slice(state.operations.length - 1000);
        state.operations.splice(0, state.operations.length, ...retained);
      }
      state.version++;
      CollaborationStateValidator.validate(state);
      this.db.prepare('UPDATE collaboration SET document=? WHERE id=1').run(JSON.stringify(state));
      this.db.exec('COMMIT');
      return structuredClone(result);
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  public close(): void { if (!this.closed) { this.closed = true; clearInterval(this.heartbeat); this.db.close(); this.lock?.release(); } }
  /** Durable, non-truncated webhook delivery receipts; digest binds event type and exact payload. */
  public receipt(key: string): { readonly digest: string; readonly result: string } | undefined {
    if (this.closed) throw AppError.unavailable('Collaboration store is closed');
    if (!/^[a-f0-9]{64}$/u.test(key)) throw AppError.validation('Invalid delivery receipt key');
    const row = this.db.prepare('SELECT digest,result FROM collaboration_effect_receipts WHERE key=?').get(key);
    return typeof row?.['digest'] === 'string' && typeof row?.['result'] === 'string'
      ? { digest: row['digest'], result: row['result'] } : undefined;
  }
  /** Commit state mutation, delivery receipt and optional repair intent atomically. */
  public recordDelivery<T>(mutate: (state: CollaborationState) => T, input: {
    readonly key: string; readonly digest: string; readonly result: string;
    readonly intent?: { readonly repositoryId: string; readonly pullId: string; readonly orderId: string; readonly actorId: string; readonly evidence: string; readonly source: string };
  }, expectedVersion?: number): T {
    if (this.closed) throw AppError.unavailable('Collaboration store is closed');
    if (!/^[a-f0-9]{64}$/u.test(input.key) || !/^[a-f0-9]{64}$/u.test(input.digest)) throw AppError.validation('Invalid delivery receipt key');
    if (input.result.length === 0 || input.result.length > 100) throw AppError.validation('Invalid delivery receipt result');
    const intent = input.intent;
    if (intent !== undefined) {
      const fields = [intent.repositoryId, intent.pullId, intent.orderId, intent.actorId, intent.source];
      if (fields.some((value) => typeof value !== 'string' || value.length === 0 || value.length > 200 || value.includes('\0'))
          || typeof intent.evidence !== 'string' || intent.evidence.length === 0 || intent.evidence.length > 12000) {
        throw AppError.validation('Invalid durable repair intent');
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT OR IGNORE INTO collaboration_effect_receipts(key,digest,result) VALUES(?,?,?)').run(input.key, input.digest, input.result);
      const existing = this.receipt(input.key);
      if (existing === undefined || existing.digest !== input.digest || existing.result !== input.result) throw AppError.conflict('Webhook delivery id was already used for different input');
      const state = this.read();
      if (expectedVersion !== undefined && state.version !== expectedVersion) throw AppError.conflict('Version conflict; refresh before saving');
      const result = mutate(state);
      if (state.operations.length > 1000) state.operations = state.operations.slice(-1000);
      state.version++;
      CollaborationStateValidator.validate(state);
      if (intent !== undefined && result !== true) throw AppError.conflict('Repair intent requires an accepted delivery update');
      this.db.prepare('UPDATE collaboration SET document=? WHERE id=1').run(JSON.stringify(state));
      if (intent !== undefined) {
        const now = new Date().toISOString();
        this.db.prepare("INSERT OR IGNORE INTO collaboration_repair_intents(key,repository_id,pull_id,order_id,actor_id,evidence,source,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'pending',?,?)").run(
          input.key, intent.repositoryId, intent.pullId, intent.orderId, intent.actorId, intent.evidence, intent.source, now, now,
        );
      }
      this.db.exec('COMMIT');
      return structuredClone(result);
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /** Pending authorization-bound repairs survive restarts; each retry is idempotent at repairs.trigger. */
  public pendingRepairs(): readonly { readonly key: string; readonly repositoryId: string; readonly pullId: string; readonly orderId: string; readonly actorId: string; readonly evidence: string; readonly source: string; readonly attempts: number }[] {
    if (this.closed) throw AppError.unavailable('Collaboration store is closed');
    const rows = this.db.prepare("SELECT key,repository_id,pull_id,order_id,actor_id,evidence,source,attempts FROM collaboration_repair_intents WHERE state='pending' ORDER BY created_at,key").all();
    return rows.map((row) => ({
      key: String(row['key']), repositoryId: String(row['repository_id']), pullId: String(row['pull_id']), orderId: String(row['order_id']),
      actorId: String(row['actor_id']), evidence: String(row['evidence']), source: String(row['source']), attempts: Number(row['attempts']),
    }));
  }
  /** Record one dispatch attempt; the intent remains pending until the caller confirms the child delivery. */
  public beginRepair(key: string): void {
    this.assertRepairKey(key);
    this.db.prepare('UPDATE collaboration_repair_intents SET attempts=attempts+1,updated_at=? WHERE key=? AND state=\'pending\'').run(new Date().toISOString(), key);
  }
  public completeRepair(key: string, result: string): void {
    this.assertRepairKey(key);
    if (result.length === 0 || result.length > 200 || result.includes('\0')) throw AppError.validation('Invalid repair result');
    this.db.prepare('UPDATE collaboration_repair_intents SET state=\'done\',result=?,error=NULL,updated_at=? WHERE key=?').run(result, new Date().toISOString(), key);
  }
  public failRepair(key: string, error: string): void {
    this.assertRepairKey(key);
    this.db.prepare('UPDATE collaboration_repair_intents SET error=?,updated_at=? WHERE key=?').run(error.slice(0, 500), new Date().toISOString(), key);
  }
  private assertRepairKey(key: string): void {
    if (this.closed) throw AppError.unavailable('Collaboration store is closed');
    if (!/^[a-f0-9]{64}$/u.test(key)) throw AppError.validation('Invalid repair intent key');
  }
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

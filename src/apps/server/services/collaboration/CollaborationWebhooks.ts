import {
  COLLAB_AUDIT_OP,
  PR_CHECK_STATUS,
  PR_REVIEW_STATUS,
  PULL_REQUEST_STATUS,
  REPAIR_SOURCE,
  SOURCE_TOOL_STATUS,
} from '@attestkern/app-contracts';
import type { RepairSource } from '@attestkern/app-contracts';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { CollaborationWebhook } from '../../../../types/delivery/CollaborationWebhook.ts';
import type { CollaborationPullRequest } from '../../../../types/delivery/CollaborationPullRequest.ts';
import type { CollaborationWebhookResult } from '../../../../types/delivery/CollaborationWebhookResult.ts';
import { CollaborationStore } from './CollaborationStore.ts';
import { CollaborationAccess } from './CollaborationAccess.ts';
import { CollaborationRepositories } from './CollaborationRepositories.ts';
import { CollaborationExecution } from './CollaborationExecution.ts';
import { CollaborationRepairs } from './CollaborationRepairs.ts';
import { CollaborationInput } from './CollaborationInput.ts';
import { WebhookSecretStore } from '../security/WebhookSecretStore.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../DigestAlgorithm.ts';
import { AppError } from '../../runtime/AppError.ts';

/** Signed GitHub events are evidence, not authority. The original delivery grants each repair source. */
export class CollaborationWebhooks {
  /** Protected webhook signing secrets; durable bindings live in collaboration SQLite. */
  private readonly secrets: WebhookSecretStore;
  private readonly pending = new Set<Promise<void>>();
  private readonly scheduledRepairs = new Set<string>();
  public constructor(private readonly store: CollaborationStore, private readonly access: CollaborationAccess, private readonly repositories: CollaborationRepositories, private readonly execution: CollaborationExecution, private readonly repairs: CollaborationRepairs, secrets: WebhookSecretStore = WebhookSecretStore.sessionOnly()) {
    this.secrets = secrets;
  }
  public async configure(actor: string, input: Record<string, unknown>, version: number): Promise<CollaborationWebhook> {
    this.access.assert(actor, 'webhooks');
    const repositoryId = CollaborationInput.text(input['repositoryId'], 'webhook repository', 100), repository = this.repositories.get(repositoryId);
    if (!repository.remote) throw AppError.conflict('Configure the GitHub repository before enabling webhook repair');
    const secret = CollaborationInput.text(input['secret'], 'webhook secret', 200);
    if (secret.length < 32) throw AppError.validation('Webhook secret must contain at least 32 characters');
    const rawSources = input['repairSources'] === undefined ? ['checks', 'review'] : CollaborationInput.strings(input['repairSources'], 'webhook repair sources', 2);
    if (rawSources.some((source) => !['checks', 'review'].includes(source))) throw AppError.validation('Invalid webhook repair source');
    const repairSources = [...new Set(rawSources)] as CollaborationWebhook['repairSources'];
    const tokenHash = createHash(DIGEST_ALGORITHM.sha256).update(secret).digest(DIGEST_ENCODING.hex);
    const existing = this.store.read().webhooks.find((item) => item.repositoryId === repositoryId);
    const draft = { id: existing?.id ?? randomUUID(), expectedId: existing?.id ?? '' };
    const saved = await this.secrets.replace(draft.id, secret, () => this.store.change((state) => {
      const current = state.webhooks.find((item) => item.repositoryId === repositoryId);
      if ((current?.id ?? '') !== draft.expectedId) throw AppError.conflict('Webhook configuration changed; refresh before saving');
      if (!state.repositories.some((repo) => repo.id === repositoryId && repo.projectId === this.repositories.project() && repo.active)) throw AppError.notFound('Repository missing or inactive');
      const row: CollaborationWebhook = current ?? { id: draft.id, repositoryId, actorId: actor, secretHash: tokenHash, enabled: true, autoRepair: input['autoRepair'] === true, repairSources, createdAt: new Date().toISOString() };
      row.actorId = actor; row.secretHash = tokenHash; row.enabled = input['enabled'] !== false; row.autoRepair = input['autoRepair'] === true; row.repairSources = repairSources;
      if (!current) state.webhooks.push(row);
      this.access.audit(state, actor, COLLAB_AUDIT_OP.webhookConfigure, repositoryId, JSON.stringify({ enabled: row.enabled, autoRepair: row.autoRepair, repairSources: row.repairSources }));
      return structuredClone(row);
    }, version));
    return { ...saved, secretHash: '' };
  }
  public async disable(actor: string, repositoryId: string, version: number): Promise<void> {
    this.access.assert(actor, 'webhooks', [repositoryId]);
    const removed = this.store.change((state) => {
      const row = state.webhooks.find((item) => item.repositoryId === repositoryId);
      if (row) row.enabled = false;
      this.access.audit(state, actor, COLLAB_AUDIT_OP.webhookDisable, repositoryId, 'signed event intake disabled');
      return row?.id;
    }, version);
    if (removed !== undefined) await this.secrets.remove(removed);
  }
  public async receive(event: string, deliveryId: string, signature: string, body: Buffer): Promise<CollaborationWebhookResult> {
    if (body.length === 0 || body.length > 1_000_000) throw AppError.validation('Webhook body is empty or too large');
    const normalizedEvent = CollaborationInput.text(event, 'webhook event', 100), delivery = CollaborationInput.text(deliveryId, 'webhook delivery id', 200), sig = CollaborationInput.text(signature, 'webhook signature', 200);
    const payload = CollaborationInput.jsonObject(body.toString('utf8'), 'webhook payload');
    const repository = CollaborationInput.record(payload['repository']), fullName = CollaborationInput.text(repository['full_name'], 'webhook repository', 200);
    const state = this.store.read();
    const config = state.webhooks.find((item) => {
      if (!item.enabled) return false;
      const repo = state.repositories.find((candidate) => candidate.id === item.repositoryId);
      return repo?.remote?.owner + '/' + repo?.remote?.repository === fullName;
    });
    if (!config) throw AppError.notFound('Webhook repository is not configured');
    const verified = await this.secrets.withSecret(config.id, (secret) => {
      const secretHash = createHash(DIGEST_ALGORITHM.sha256).update(secret).digest(DIGEST_ENCODING.hex);
      if (!timingSafeEqual(Buffer.from(secretHash, DIGEST_ENCODING.hex), Buffer.from(config.secretHash, DIGEST_ENCODING.hex))) {
        throw AppError.unavailable('Webhook secret was rotated; reconnect this host session before accepting deliveries');
      }
      const expected = 'sha256=' + createHmac(DIGEST_ALGORITHM.sha256, secret).update(body).digest(DIGEST_ENCODING.hex);
      return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
    });
    if (!verified) throw AppError.unauthorized('Webhook signature rejected');
    this.access.assert(config.actorId, 'webhooks', [config.repositoryId]);
    const digest = createHash(DIGEST_ALGORITHM.sha256).update(normalizedEvent).update('\0').update(body).digest(DIGEST_ENCODING.hex);
    const durableKey = this.durableReceiptKey(config.repositoryId, delivery);
    const durable = this.store.receipt(durableKey);
    if (durable !== undefined) {
      if (durable.digest !== digest) throw AppError.conflict('Webhook delivery id was already used for a different repository or event payload');
      return { accepted: true, duplicate: true, repairQueued: false, result: durable.result };
    }
    // Receipts are per endpoint; retain the old unscoped key only for records written before scoping.
    const duplicate = state.operations.find((item) => item.key === this.receiptKey(config.repositoryId, delivery))
      ?? state.operations.find((item) => item.key === 'webhook:' + delivery && item.digest === undefined && item.repositoryId === undefined);
    if (duplicate) {
      // Legacy receipts lack scope/digest; keep replaying them, but never accept a new reused delivery for different bytes or repository.
      if (duplicate.digest !== undefined && (duplicate.digest !== digest || duplicate.repositoryId !== config.repositoryId)) {
        throw AppError.conflict('Webhook delivery id was already used for a different repository or event payload');
      }
      return { accepted: true, duplicate: true, repairQueued: false, result: duplicate.result };
    }
    const interpretation = this.interpret(normalizedEvent, payload, config.repositoryId);
    if (!interpretation.row) throw AppError.notFound('Webhook event does not match a tracked pull request');
    if (interpretation.stale) {
      const staleRecorded = this.store.recordDelivery((state) => {
        this.access.audit(state, config.actorId, COLLAB_AUDIT_OP.webhookStale, delivery, interpretation.result);
        state.operations.push({ key: this.receiptKey(config.repositoryId, delivery), result: 'stale', repositoryId: config.repositoryId, digest });
        return true;
      }, { key: durableKey, digest, result: 'stale' });
      if (!staleRecorded) throw AppError.unavailable('Webhook stale receipt could not be committed');
      return { accepted: true, duplicate: false, repairQueued: false, result: 'stale' };
    }
    const repairSource = interpretation.checks === 'failed' ? REPAIR_SOURCE.checks : interpretation.review === PR_REVIEW_STATUS.changesRequested ? REPAIR_SOURCE.review : null;
    const root = this.execution.order(interpretation.row.rootOrderId);
    const authorized = config.autoRepair && Boolean(repairSource) && root.repair.enabled && repairSource !== null && root.repair.sources.includes(repairSource);
    if (authorized && repairSource === null) throw AppError.validation('Repair source was not resolved');
    const recorded = this.store.recordDelivery((state) => {
      const row = state.pullRequests.find((item) => item.id === interpretation.row!.id)!;
      if (interpretation.checks !== undefined) row.checks = interpretation.checks;
      if (interpretation.review !== undefined) row.review = interpretation.review;
      if (interpretation.pullStatus !== undefined) row.status = interpretation.pullStatus;
      row.syncedAt = new Date().toISOString();
      const record = state.webhooks.find((item) => item.id === config.id)!;
      record.lastDeliveryId = delivery; record.lastDeliveryAt = new Date().toISOString(); record.lastResult = authorized ? 'repair queued' : 'tracked only';
      state.operations.push({ key: this.receiptKey(config.repositoryId, delivery), result: authorized ? 'repair queued' : 'tracked', repositoryId: config.repositoryId, digest });
      this.access.audit(state, config.actorId, COLLAB_AUDIT_OP.webhookReceive, interpretation.row!.id, normalizedEvent + ' ' + delivery);
      return true;
    }, {
      key: durableKey, digest, result: authorized ? 'repair queued' : 'tracked',
      ...(authorized && repairSource ? { intent: {
        repositoryId: config.repositoryId, pullId: interpretation.row.id, orderId: interpretation.row.orderId,
        actorId: config.actorId, evidence: interpretation.evidence, source: repairSource,
      } } : {}),
    });
    if (!recorded) throw AppError.unavailable('Webhook delivery state could not be committed');
    if (authorized && repairSource) this.queueRepair(durableKey, config, interpretation.row, interpretation.evidence, repairSource, delivery);
    return { accepted: true, duplicate: false, repairQueued: authorized, result: authorized ? 'repair queued' : 'tracked' };
  }
  public async close(closeSecrets = true): Promise<void> { await Promise.allSettled(this.pending); if (closeSecrets) await this.secrets.close(); }
  private receiptKey(repositoryId: string, deliveryId: string): string {
    return 'webhook:v2:' + createHash(DIGEST_ALGORITHM.sha256).update(JSON.stringify([repositoryId, deliveryId])).digest(DIGEST_ENCODING.hex);
  }
  private durableReceiptKey(repositoryId: string, deliveryId: string): string {
    return createHash(DIGEST_ALGORITHM.sha256).update(JSON.stringify(['webhook:v3', repositoryId, deliveryId])).digest(DIGEST_ENCODING.hex);
  }
  /** Recover durable pending repair intents after a restart; trigger is idempotent per fingerprint. */
  public recoverPendingRepairs(): void {
    for (const intent of this.store.pendingRepairs()) {
      if (!this.store.read().webhooks.some((item) => item.repositoryId === intent.repositoryId && item.actorId === intent.actorId)) continue;
      const config = this.store.read().webhooks.find((item) => item.repositoryId === intent.repositoryId)!;
      const row = this.store.read().pullRequests.find((item) => item.id === intent.pullId);
      if (!row) continue;
      this.queueRepair(intent.key, config, row, intent.evidence, intent.source as RepairSource, intent.repositoryId);
    }
  }
  private queueRepair(key: string, config: CollaborationWebhook, row: CollaborationPullRequest, evidence: string, source: RepairSource, deliveryId: string): void {
    if (this.scheduledRepairs.has(key)) return;
    this.scheduledRepairs.add(key);
    const work = Promise.resolve().then(async () => {
      this.store.beginRepair(key);
      try {
        const child = await this.repairs.trigger(config.actorId, row.orderId, evidence, true, source);
        this.store.completeRepair(key, child.id);
        this.store.change((state) => { const record = state.webhooks.find((item) => item.id === config.id); if (record) record.lastResult = 'repair ' + child.id; this.access.audit(state, config.actorId, COLLAB_AUDIT_OP.webhookRepair, child.id, deliveryId); });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.store.failRepair(key, message);
        this.store.change((state) => { const record = state.webhooks.find((item) => item.id === config.id); if (record) record.lastResult = 'repair failed'; this.access.audit(state, config.actorId, 'webhook.repair_failed', row.id, message); });
      }
    }).finally(() => { this.scheduledRepairs.delete(key); this.pending.delete(work); });
    this.pending.add(work);
  }
  private interpret(event: string, payload: Record<string, unknown>, repositoryId: string): { row?: CollaborationPullRequest; stale: boolean; checks?: CollaborationPullRequest['checks']; review?: CollaborationPullRequest['review']; pullStatus?: CollaborationPullRequest['status']; evidence: string; result: string } {
    const pull = this.optionalRecord(payload['pull_request']), checkRun = this.optionalRecord(payload['check_run']), checkSuite = this.optionalRecord(payload['check_suite']), workflow = this.optionalRecord(payload['workflow_run']), review = this.optionalRecord(payload['review']);
    const requests = [checkRun?.['pull_requests'], checkSuite?.['pull_requests'], workflow?.['pull_requests']].find((value) => Array.isArray(value) && value.length > 0) as unknown[] | undefined;
    const first = requests ? this.optionalRecord(requests[0]) : undefined;
    const number = Number(pull?.['number'] ?? first?.['number']);
    const sha = String(this.optionalRecord(pull?.['head'])?.['sha'] || checkRun?.['head_sha'] || checkSuite?.['head_sha'] || workflow?.['head_sha'] || review?.['commit_id'] || '');
    if (!Number.isSafeInteger(number) || number <= 0 || !sha) return { stale: true, evidence: '', result: 'unsupported event shape' };
    const row = this.store.read().pullRequests.find((item) => item.repositoryId === repositoryId && item.number === number);
    if (!row) return { stale: true, evidence: '', result: 'untracked pull request' };
    const evidence = JSON.stringify({ event, deliveryRepository: repositoryId, number, sha, status: payload['action'] ?? checkRun?.['conclusion'] ?? checkSuite?.['conclusion'] ?? workflow?.['conclusion'] ?? review?.['state'], title: pull?.['title'] ?? checkRun?.['name'] ?? workflow?.['name'] ?? '' }).slice(0, 12000);
    if (sha !== row.head && sha !== row.publishedHead) return { row, stale: true, evidence, result: 'stale commit' };
    const checks = this.checks(event, checkRun ?? checkSuite ?? workflow);
    const reviewState = review?.['state'] === 'APPROVED' ? PR_REVIEW_STATUS.pending : review?.['state'] === 'CHANGES_REQUESTED' ? PR_REVIEW_STATUS.changesRequested : undefined;
    const pullStatus = event === 'pull_request' ? pull?.['merged'] === true ? PULL_REQUEST_STATUS.merged : payload['action'] === 'closed' ? PULL_REQUEST_STATUS.closed : PULL_REQUEST_STATUS.open : undefined;
    return { row, stale: false, ...(checks === undefined ? {} : { checks }), ...(reviewState === undefined ? {} : { review: reviewState }), ...(pullStatus === undefined ? {} : { pullStatus }), evidence, result: 'tracked' };
  }
  private checks(event: string, source: Record<string, unknown> | undefined): CollaborationPullRequest['checks'] | undefined {
    if (!['check_run', 'check_suite', 'workflow_run'].includes(event) || !source) return undefined;
    const conclusion = String(source['conclusion'] ?? ''), status = String(source['status'] ?? '');
    if (['success', 'neutral', 'skipped'].includes(conclusion)) return PR_CHECK_STATUS.pending;
    if (['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure'].includes(conclusion)) return PR_CHECK_STATUS.failed;
    return status === SOURCE_TOOL_STATUS.completed ? PR_CHECK_STATUS.unknown : PR_CHECK_STATUS.pending;
  }
  private optionalRecord(value: unknown): Record<string, unknown> | undefined { return value === null || typeof value !== 'object' || Array.isArray(value) ? undefined : value as Record<string, unknown>; }
}

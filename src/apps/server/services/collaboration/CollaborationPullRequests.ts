import { COLLAB_OP, PR_REVIEW_STATUS, STATUS } from '@attestkern/app-contracts';
import { randomUUID } from 'node:crypto';
import type { CollaborationPullRequest } from '../../../../types/delivery/CollaborationPullRequest.ts';
import type { CollaborationOrder } from '../../../../types/delivery/CollaborationOrder.ts';
import { DeliveryGit } from '../delivery/DeliveryGit.ts';
import { CollaborationStore } from './CollaborationStore.ts';
import { CollaborationAccess } from './CollaborationAccess.ts';
import { CollaborationRepositories } from './CollaborationRepositories.ts';
import { CollaborationExecution } from './CollaborationExecution.ts';
import { CollaborationInput } from './CollaborationInput.ts';
import { GitHubDeliveryClient } from './GitHubDeliveryClient.ts';
import { GitHubPushCredential } from './GitHubPushCredential.ts';
import { GIT } from '../GitCommand.ts';
import { AppError } from '../../runtime/AppError.ts';
import { GitHubConnectionStore } from '../security/GitHubConnectionStore.ts';

export class CollaborationPullRequests {
  private readonly credentials: GitHubConnectionStore;
  private readonly active = new Set<string>();
  private readonly polling = new Map<string, Promise<void>>();
  private readonly polledAt = new Map<string, number>();
  private readonly syncVersions = new Map<string, number>();
  public constructor(private readonly store: CollaborationStore, private readonly access: CollaborationAccess, private readonly repositories: CollaborationRepositories, private readonly execution: CollaborationExecution, private readonly git: DeliveryGit, private readonly github: GitHubDeliveryClient = new GitHubDeliveryClient(), credentials?: GitHubConnectionStore, private readonly closeCredentials = true) {
    this.credentials = credentials ?? GitHubConnectionStore.sessionOnly();
  }
  public connected(id: string): boolean { return this.credentials.bound(id); }
  public refresh(actor: string, orderIds: ReadonlySet<string>): void {
    for (const row of this.store.read().pullRequests) {
      if (!orderIds.has(row.orderId) || !this.connected(row.repositoryId) || this.active.has(row.id) || this.polling.has(row.id) || !([STATUS.draft, STATUS.open, STATUS.unknown] as readonly string[]).includes(row.status) || Date.now() - (this.polledAt.get(row.id) ?? 0) < 30000) continue;
      this.polledAt.set(row.id, Date.now());
      const work = this.sync(actor, row.id).then(() => {}).catch(() => { try { this.update(row.id, (item) => { item.checks = 'unknown'; item.review = 'unknown'; item.error = 'Remote synchronization failed; reconnect or retry'; }); } catch { /* Shutdown preserves the last durable remote state. */ } }).finally(() => { this.polling.delete(row.id); });
      this.polling.set(row.id, work);
    }
  }
  public async close(): Promise<void> {
    this.github.close();
    await Promise.allSettled(this.polling.values());
    if (this.closeCredentials) await this.credentials.close();
  }
  public async connect(actor: string, repositoryId: string, token: string): Promise<void> {
    this.access.assert(actor, 'repositories'); const repo = this.repositories.get(repositoryId);
    if (!repo.remote) throw AppError.conflict('Configure the GitHub repository first');
    if (token.length < 10 || token.length > 1000 || /\s/.test(token)) throw AppError.validation('Invalid GitHub token');
    const result = CollaborationInput.record(await this.github.call(token, this.path(repositoryId)));
    if (!CollaborationInput.record(result['permissions'])['push']) throw AppError.forbidden('GitHub connection lacks push permission');
    await this.credentials.bind(repositoryId, token);
    this.store.change((state) => this.access.audit(state, actor, COLLAB_OP.github.connect, repositoryId, 'Protected GitHub credential reference; token is not written to collaboration state'));
  }
  public async disconnect(actor: string, id: string): Promise<void> {
    this.access.assert(actor, 'repositories');
    await this.credentials.remove(id);
    this.store.change((state) => this.access.audit(state, actor, COLLAB_OP.github.disconnect, id, 'revoked'));
  }
  public async preview(actor: string, orderId: string, repositoryId: string): Promise<CollaborationPullRequest> {
    const order = this.execution.order(orderId); this.access.assert(actor, 'publish', [...order.tasks.map((item) => item.repositoryId), ...order.readRepositoryIds]);
    const candidate = await this.execution.validateCandidate(orderId, repositoryId);
    const repo = this.repositories.get(repositoryId); if (!repo.remote) throw AppError.conflict('GitHub repository not configured');
    const pinned = order.repositories.find((item) => item.id === repositoryId)!;
    const baseCommit = await this.git.run(repo.path, [GIT.revParse, 'refs/heads/' + pinned.target]);
    const diff = await this.git.run(candidate.workspace, [GIT.diff, '--no-ext-diff', '--no-textconv', '--stat', baseCommit, candidate.commit]);
    const changed = await this.git.run(candidate.workspace, [GIT.diff, '--name-only', baseCommit, candidate.commit]);
    const preview = { repository: repo.remote.owner + '/' + repo.remote.repository, diff, body: this.body(order), checks: candidate.evidence.map((item) => ({ name: item.name, command: item.command, status: item.status })), sensitive: changed.split('\n').filter((file) => /(^|\/)(\.env|\.github|credentials|secrets?)|(?:lock|key|pem)$/.test(file)) };
    return this.store.change((state) => {
      const rootOrderId = order.parentId ?? orderId;
      let row = state.pullRequests.find((item) => item.orderId === orderId && item.repositoryId === repositoryId) ?? state.pullRequests.find((item) => item.rootOrderId === rootOrderId && item.repositoryId === repositoryId && !([STATUS.merged, STATUS.closed] as readonly string[]).includes(item.status));
      if (row?.status === STATUS.publishing || row?.status === STATUS.merged || row?.status === STATUS.closed) throw AppError.conflict('PR operation is active or terminal');
      if (!row) {
        row = { id: randomUUID(), orderId, rootOrderId, publications: [], repositoryId, snapshot: this.execution.snapshot(order), head: candidate.commit, branch: 'attestkern-delivery/' + order.id + '/' + repositoryId.slice(0, 12), base: pinned.target, baseCommit, preview, status: STATUS.preview, checks: 'unknown', review: 'unknown' }; state.pullRequests.push(row);
      } else {
        if (row.snapshot !== this.execution.snapshot(order) || row.orderId !== orderId) row.publications.push({ orderId: row.orderId, snapshot: row.snapshot, head: row.head, time: row.syncedAt ?? new Date().toISOString() });
        row.orderId = orderId; row.head = candidate.commit; row.snapshot = this.execution.snapshot(order); row.base = pinned.target; row.baseCommit = baseCommit; row.preview = preview; row.status = STATUS.preview; row.checks = 'unknown'; row.review = 'unknown'; delete row.error;
      }
      this.syncVersions.set(row.id, (this.syncVersions.get(row.id) ?? 0) + 1);
      return row;
    });
  }
  public async publish(actor: string, id: string, snapshot: string, grants: { push: boolean; create: boolean; ready: boolean }): Promise<CollaborationPullRequest> {
    const row = this.row(id); this.access.assert(actor, 'publish', [row.repositoryId]);
    if (!grants.push || !grants.create) throw AppError.forbidden('Explicit push and PR creation/update authorization required');
    if (([STATUS.merged, STATUS.closed] as readonly string[]).includes(row.status)) throw AppError.conflict('This PR is terminal; create a new delivery');
    if (this.active.has(id)) throw AppError.conflict('PR operation already running');
    const order = this.execution.order(row.orderId);
    this.access.assert(actor, 'read', [...order.tasks.map((item) => item.repositoryId), ...order.readRepositoryIds]);
    if (snapshot !== row.snapshot || snapshot !== this.execution.snapshot(order)) throw AppError.conflict('Publication preview expired');
    const candidate = await this.execution.validateCandidate(row.orderId, row.repositoryId);
    if (candidate.commit !== row.head) throw AppError.conflict('Candidate changed');
    return this.credentials.withToken(row.repositoryId, async (token) => {
    const repo = this.repositories.get(row.repositoryId), path = this.path(row.repositoryId);
    const origin = await this.git.run(repo.path, [GIT.remote, 'get-url', 'origin']);
    const expected = repo.remote!.owner + '/' + repo.remote!.repository;
    if (origin.replace(/^git@github\.com:/, '').replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '').toLowerCase() !== expected.toLowerCase()) throw AppError.conflict('Registered GitHub target does not match repository origin');
    this.active.add(id); this.update(id, (item) => { item.status = STATUS.publishing; delete item.error; });
    try {
      const target = CollaborationInput.record(await this.github.call(token, path + '/git/ref/heads/' + row.base));
      if (String(CollaborationInput.record(target['object'])['sha']) !== row.baseCommit) throw AppError.conflict('Remote target branch changed; refresh and revalidate the candidate');
      const remote = await this.github.call(token, path + '/git/ref/heads/' + row.branch, 'GET', undefined, true);
      if (remote !== undefined) {
        const head = String(CollaborationInput.record(CollaborationInput.record(remote)['object'])['sha']);
        if (head !== row.head && head !== row.publishedHead) throw AppError.conflict('Remote branch changed; refusing to overwrite human commits');
      }
      this.access.assert(actor, 'publish', [row.repositoryId]);
      await this.execution.validateCandidate(row.orderId, row.repositoryId);
      const credential = new GitHubPushCredential(token);
      try { await this.git.run(candidate.workspace, ['-c', 'credential.helper=', 'push', 'https://github.com/' + expected + '.git', row.head + ':refs/heads/' + row.branch], undefined, credential.environment()); }
      finally { credential.dispose(); }
      this.update(id, (item) => { item.publishedHead = row.head; });
      const existing = await this.github.list(token, path + '/pulls?state=all&head=' + encodeURIComponent(repo.remote!.owner + ':' + row.branch));
      if (existing.length > 1) throw AppError.conflict('Multiple PRs use this branch; reconcile before updating');
      const match = existing[0];
      let pull: Record<string, unknown>;
      if (match) {
        if (match['state'] === 'closed') throw AppError.conflict('Existing PR is closed; create a new delivery instead of reopening it silently');
        if (CollaborationInput.record(match['base'])['ref'] !== row.base) throw AppError.conflict('Existing PR target was changed; reconcile before updating');
        const original = typeof match['body'] === 'string' ? match['body'] : '';
        const generated = this.body(order);
        const body = /<!-- attestkern:begin -->[\s\S]*?<!-- attestkern:end -->/.test(original) ? original.replace(/<!-- attestkern:begin -->[\s\S]*?<!-- attestkern:end -->/, generated) : original + '\n\n' + generated;
        this.access.assert(actor, 'publish', [row.repositoryId]);
        pull = CollaborationInput.record(await this.github.call(token, path + '/pulls/' + String(match['number']), 'PATCH', { body }));
      } else {
        this.access.assert(actor, 'publish', [row.repositoryId]);
        pull = CollaborationInput.record(await this.github.call(token, path + '/pulls', 'POST', { title: order.goal.slice(0, 200), head: row.branch, base: row.base, body: this.body(order), draft: !grants.ready }));
      }
      this.update(id, (item) => { item.number = Number(pull['number']); item.url = String(pull['html_url']); item.status = pull['draft'] ? 'draft' : 'open'; item.syncedAt = new Date().toISOString(); });
      this.store.change((state) => this.access.audit(state, actor, COLLAB_OP.pr.publish, id, row.head));
      return this.row(id);
    } catch (error) { this.update(id, (item) => { item.status = STATUS.unknown; item.error = 'Remote operation requires reconciliation; inspect remote state before retrying'; }); throw error; }
    finally { this.active.delete(id); }
    });
  }
  public async sync(actor: string, id: string): Promise<CollaborationPullRequest> {
    const row = this.row(id); this.access.assert(actor, 'read', [row.repositoryId]);
    const generation = (this.syncVersions.get(id) ?? 0) + 1; this.syncVersions.set(id, generation);
    const order = this.execution.order(row.orderId); this.access.assert(actor, 'read', [...order.tasks.map((item) => item.repositoryId), ...order.readRepositoryIds]);
    return this.credentials.withToken(row.repositoryId, async (token) => {
    const path = this.path(row.repositoryId);
    const repo = this.repositories.get(row.repositoryId, false);
    const value = row.number ? await this.github.call(token, path + '/pulls/' + row.number) : (await this.github.list(token, path + '/pulls?state=all&head=' + encodeURIComponent(repo.remote!.owner + ':' + row.branch)))[0];
    if (!value) return row;
    const pull = CollaborationInput.record(value), head = String(CollaborationInput.record(pull['head'])['sha']);
    const [checks, statuses, reviews] = await Promise.all([this.github.list(token, path + '/commits/' + head + '/check-runs', 'check_runs'), this.github.call(token, path + '/commits/' + head + '/status'), this.github.list(token, path + '/pulls/' + String(pull['number']) + '/reviews')]);
    const combined = CollaborationInput.record(statuses), count = Number(combined['total_count'] ?? 0);
    const checksPassed = checks.every((item) => item['status'] === 'completed' && ['success', 'neutral', 'skipped'].includes(String(item['conclusion']))) && (count === 0 || combined['state'] === 'success') && (checks.length > 0 || count > 0);
    const latest = new Map<string, Record<string, unknown>>();
    for (const review of reviews) if (review['commit_id'] === head && review['state'] !== 'COMMENTED') latest.set(String(CollaborationInput.record(review['user'])['login']), review);
    this.access.assert(actor, 'read', [...order.tasks.map((item) => item.repositoryId), ...order.readRepositoryIds]);
    this.update(id, (item) => {
      if (this.syncVersions.get(id) !== generation || item.status === STATUS.merged && pull['merged'] !== true) return;
      item.number = Number(pull['number']); item.url = String(pull['html_url']); item.status = pull['merged'] ? 'merged' : pull['state'] === 'closed' ? 'closed' : pull['draft'] ? 'draft' : 'open'; item.syncedAt = new Date().toISOString();
      const base = CollaborationInput.record(pull['base']);
      const sameHead = head === item.head && base['ref'] === item.base && base['sha'] === item.baseCommit;
      item.checks = !sameHead ? 'unknown' : checksPassed ? 'passed' : checks.some((check) => ['failure', 'cancelled', 'timed_out', 'action_required'].includes(String(check['conclusion']))) || combined['state'] === 'failure' || combined['state'] === 'error' ? 'failed' : 'pending';
      item.review = !sameHead ? 'unknown' : [...latest.values()].some((review) => review['state'] === 'CHANGES_REQUESTED') ? PR_REVIEW_STATUS.changesRequested : [...latest.values()].some((review) => review['state'] === 'APPROVED') ? 'approved' : 'pending';
      if (!sameHead) item.error = 'PR head or target changed outside this delivery; revalidate before publishing or merging'; else delete item.error;
      if (sameHead) item.publishedHead = head;
    });
    return this.row(id);
    });
  }
  public async merge(actor: string, id: string, expectedHead: string, authorized: boolean): Promise<CollaborationPullRequest> {
    const previous = this.row(id); this.access.assert(actor, 'merge', [previous.repositoryId]);
    if (!authorized) throw AppError.forbidden('Explicit merge authorization required');
    const row = await this.sync(actor, id), order = this.execution.order(row.orderId);
    if (row.status === STATUS.merged) return row;
    if (row.head !== expectedHead || row.publishedHead !== expectedHead || row.checks !== 'passed' || row.review !== 'approved' || row.status !== STATUS.open || order.status !== STATUS.accepted || row.snapshot !== this.execution.snapshot(order)) throw AppError.conflict('Current commit, checks, independent approval and accepted candidate are required');
    const dependencies = order.tasks.filter((task) => task.repositoryId === row.repositoryId).flatMap((task) => task.dependencies.map((edge) => order.tasks.find((item) => item.id === edge.taskId)!.repositoryId)).filter((repoId) => repoId !== row.repositoryId);
    if (dependencies.some((repoId) => !this.store.read().pullRequests.some((item) => item.orderId === row.orderId && item.repositoryId === repoId && item.status === STATUS.merged))) throw AppError.conflict('Merge prerequisite repositories first');
    this.access.assert(actor, 'merge', [row.repositoryId]);
    await this.execution.validateCandidate(row.orderId, row.repositoryId);
    return this.credentials.withToken(row.repositoryId, async (token) => {
    const target = CollaborationInput.record(await this.github.call(token, this.path(row.repositoryId) + '/git/ref/heads/' + row.base));
    if (String(CollaborationInput.record(target['object'])['sha']) !== row.baseCommit) throw AppError.conflict('Target branch changed; integrate and reapprove before merging');
    if (this.active.has(id)) throw AppError.conflict('PR operation already running');
    this.active.add(id); this.update(id, (item) => { item.status = STATUS.unknown; item.error = 'Merge awaiting remote confirmation'; });
    try {
      const result = CollaborationInput.record(await this.github.call(token, this.path(row.repositoryId) + '/pulls/' + row.number + '/merge', 'PUT', { sha: expectedHead, merge_method: 'merge' }));
      if (result['merged'] !== true) throw new AppError({ code: 'conflict', effect: 'possible', message: 'GitHub did not confirm merge' });
      this.update(id, (item) => { item.status = STATUS.merged; item.syncedAt = new Date().toISOString(); delete item.error; }); this.store.change((state) => this.access.audit(state, actor, COLLAB_OP.pr.merge, id, expectedHead)); return this.row(id);
    } finally { this.active.delete(id); }
    });
  }
  private row(id: string): CollaborationPullRequest { const row = this.store.read().pullRequests.find((item) => item.id === id); if (!row) throw AppError.notFound('PR not found'); this.execution.order(row.orderId); return row; }
  private path(id: string): string { const repo = this.repositories.get(id, false); if (!repo.remote) throw AppError.conflict('GitHub repository not configured'); return '/repos/' + repo.remote.owner + '/' + repo.remote.repository; }
  private body(order: CollaborationOrder): string { return '<!-- attestkern:begin -->\n## Goal\n' + order.goal + '\n\nDelivery: ' + order.id + (order.parentId ? '\nRepair chain: ' + order.parentId : '') + '\n\n## Acceptance\n' + order.acceptance.map((item) => '- ' + item).join('\n') + '\n\n## Verified candidates\n' + order.candidates.map((item) => '- ' + item.repositoryId + ': `' + item.commit + '` (local verification and independent review complete)').join('\n') + (order.jointChecks.length ? '\n\nJoint checks: ' + order.jointEvidence.map((item) => item.name + ': ' + item.status + ' (exit ' + item.exitCode + ')').join('; ') : '') + '\n\nRemote checks and review are tracked separately.\n<!-- attestkern:end -->'; }
  private update(id: string, change: (row: CollaborationPullRequest) => void): void { this.store.change((state) => { const row = state.pullRequests.find((item) => item.id === id); if (!row) throw AppError.notFound('PR not found'); change(row); }); }
}

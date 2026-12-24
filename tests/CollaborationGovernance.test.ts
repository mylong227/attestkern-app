import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { CollaborationStore } from '../src/apps/server/services/collaboration/CollaborationStore.ts';
import { CollaborationAccess } from '../src/apps/server/services/collaboration/CollaborationAccess.ts';
import { CollaborationBudget } from '../src/apps/server/services/collaboration/CollaborationBudget.ts';
import { CollaborationPlans } from '../src/apps/server/services/collaboration/CollaborationPlans.ts';
import { CollaborationOrganizations } from '../src/apps/server/services/collaboration/CollaborationOrganizations.ts';
import { CollaborationRepositories } from '../src/apps/server/services/collaboration/CollaborationRepositories.ts';
import { CollaborationStateValidator } from '../src/apps/server/services/collaboration/CollaborationStateValidator.ts';
import { CollaborationTeamGateway } from '../src/apps/server/services/collaboration/CollaborationTeamGateway.ts';
import { CollaborationWebhooks } from '../src/apps/server/services/collaboration/CollaborationWebhooks.ts';
import { WebhookSecretStore } from '../src/apps/server/services/security/WebhookSecretStore.ts';
import { SecretProvider } from '../src/apps/server/services/security/SecretProvider.ts';
import type { SecretBackend } from '../src/apps/server/services/security/SecretBackend.ts';
import { DeliveryGit } from '../src/apps/server/services/delivery/DeliveryGit.ts';
import type { CollaborationExecution } from '../src/apps/server/services/collaboration/CollaborationExecution.ts';
import type { CollaborationRepairs } from '../src/apps/server/services/collaboration/CollaborationRepairs.ts';
import type { CollaborationOrder } from '../src/types/delivery/CollaborationOrder.ts';
import type { CollaborationPullRequest } from '../src/types/delivery/CollaborationPullRequest.ts';

const owner = 'local-owner';
class TestOsSecrets implements SecretBackend {
  public readonly kind = 'os' as const;
  public readonly values = new Map<string, string>();
  public failSet = false;
  public async get(name: string): Promise<string | undefined> { return this.values.get(name); }
  public async set(name: string, value: string): Promise<void> {
    if (this.failSet) throw new Error('test secret backend write rejected');
    this.values.set(name, value);
  }
  public async delete(name: string): Promise<boolean> { return this.values.delete(name); }
  public async list(): Promise<readonly string[]> { return [...this.values.keys()]; }
}
function webhookSecrets(store: CollaborationStore, backend = new TestOsSecrets()): WebhookSecretStore {
  return new WebhookSecretStore(new SecretProvider({ os: backend }), store.webhookSecretBindings());
}
function storeAt(root: string): CollaborationStore { return new CollaborationStore(join(root, 'state.sqlite')); }
function addProjectRepository(store: CollaborationStore, root: string): void {
  store.change((state) => {
    const organization = state.organizations[0]!;
    state.repositories.push({ id: 'repo', projectId: 'project', organizationId: organization.id, path: root, name: 'repo', target: 'main', checks: [], active: true, remote: { owner: 'acme', repository: 'repo' } });
    state.projectOrganizations['project'] = organization.id;
    organization.projectIds.push('project'); organization.repositoryIds.push('repo');
    state.members[0]!.memberships[0]!.repositoryIds.push('repo');
  });
}
function taskDraft(repositoryId: string) { return { id: 'a', repositoryId, title: 'a', prompt: 'implement a', acceptance: ['a works'], dependencies: [], contract: 'contract v1' }; }
function orderRecord(organizationId: string): CollaborationOrder {
  return { id: 'order', projectId: 'project', organizationId, requestId: 'request', version: 1, createdBy: owner, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), goal: 'goal', acceptance: ['accepted'], readRepositoryIds: [], references: [], repositories: [], baseCandidates: [], diagnoses: [], jointChecks: [], jointEvidence: [], tasks: [{ ...taskDraft('repo'), status: 'ready', consumed: {}, commit: 'a'.repeat(40) }], taskHistory: [], concurrency: 1, dependencyPolicy: 'manual', status: 'accepted', candidates: [{ repositoryId: 'repo', childId: 'child', scope: 'scope', commit: 'a'.repeat(40), workspace: '/tmp/work', branch: 'delivery' }], candidateHistory: [], approvals: [{ actorId: 'reviewer', snapshot: 'snapshot', time: new Date().toISOString() }], repair: { enabled: true, maxRounds: 2, rounds: 0, budgetMicros: 100000, spentMicros: 0, lastFailure: '', repeated: 0, sources: ['webhook-checks'] } };
}
function pullRecord(orderId: string): CollaborationPullRequest {
  return { id: 'pull', orderId, rootOrderId: orderId, publications: [], repositoryId: 'repo', snapshot: 'snapshot', head: 'b'.repeat(40), publishedHead: 'b'.repeat(40), branch: 'delivery', base: 'main', baseCommit: 'c'.repeat(40), number: 7, url: 'https://github.com/acme/repo/pull/7', status: 'open', checks: 'pending', review: 'pending' };
}

test('schema 2 migrates to organizations without discarding ledger price history', () => {
  const state = CollaborationStateValidator.validate({ schema: 2, version: 4, repositories: [], orders: [], members: [{ id: owner, name: 'owner', role: 'owner', repositoryIds: [], active: true, tokenHash: '' }], accounts: [], charges: [], pullRequests: [], audit: [], operations: [], settings: { currency: 'USD', timeZone: 'Asia/Shanghai', authorCannotApprove: true, organizationLimitMicros: 1000000, projectLimitMicros: 1000000, projectLimits: {}, prices: [{ model: 'model', input: 1, output: 2, version: 1 }], team: { enabled: false, host: '127.0.0.1', port: 0 } } });
  assert.equal(state.schema, 3);
  assert.equal(state.organizations.length, 1);
  assert.equal(state.members[0]!.memberships[0]!.role, 'owner');
  assert.equal(state.organizations[0]!.settings.prices[0]!.source, 'legacy-manual');
  assert.equal(state.settings.strictBudget, true);
});

test('directory scopes deny unapproved reads and writes while write paths remain readable', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-directory-policy-')), store = storeAt(root);
  try {
    addProjectRepository(store, root);
    const access = new CollaborationAccess(store, 'project');
    const member = access.invite(owner, { name: 'developer', role: 'developer', repositoryIds: ['repo'], directoryPermissions: [{ repositoryId: 'repo', read: ['src'], write: ['src/feature'] }] }, store.read().version);
    assert.doesNotThrow(() => access.assertPath(member.id, 'repo', 'src/feature/card.ts', true));
    assert.doesNotThrow(() => access.assertPath(member.id, 'repo', 'src/lib/model.ts', false));
    assert.throws(() => access.assertPath(member.id, 'repo', 'docs/readme.md', false), /Read path denied/);
    assert.throws(() => access.assertPath(member.id, 'repo', 'tests/feature.test.ts', true), /Write path denied/);
  } finally { store.close(); }
});

test('organization create, ownership transfer and soft deletion preserve history under the new owner', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-organization-lifecycle-')), store = storeAt(root);
  try {
    addProjectRepository(store, root);
    const access = new CollaborationAccess(store, 'project'), organizations = new CollaborationOrganizations(store, access, 'project');
    const created = organizations.create(owner, { name: 'Second organization' }, store.read().version);
    assert.equal(store.read().projectOrganizations['project'], created.id);
    const invited = access.invite(owner, { name: 'next owner', role: 'admin', repositoryIds: ['repo'] }, store.read().version);
    organizations.transfer(owner, invited.id, store.read().version);
    assert.equal(access.role(invited.id), 'owner'); assert.equal(access.role(owner), 'admin');
    assert.throws(() => organizations.remove(owner, true, store.read().version), /owner/i);
    organizations.remove(invited.id, true, store.read().version);
    assert.equal(access.organization().active, false);
    assert.equal(store.read().repositories.find((item) => item.id === 'repo')!.active, false);
    assert.ok(store.read().audit.some((item) => item.action === 'organization.delete'));
  } finally { store.close(); }
});

test('price versions, strict capability, range estimate and settled differences remain auditable', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-budget-version-')), store = storeAt(root);
  try {
    addProjectRepository(store, root);
    const access = new CollaborationAccess(store, 'project'), budget = new CollaborationBudget(store, access, 'project'), plans = new CollaborationPlans(store, access, budget, 'project');
    const order = plans.create(owner, { requestId: 'budget-version', goal: 'goal', acceptance: ['pass'], tasks: [taskDraft('repo')], budgetMicros: 1000000 }, store.read().version);
    budget.configure(owner, { organizationLimitMicros: 1000000, projectLimitMicros: 1000000, model: 'model', inputPrice: 1000000, outputPrice: 1000000, priceSource: 'manual', effectiveAt: new Date(Date.now() - 1000).toISOString(), capability: 'bounded' }, store.read().version);
    budget.configure(owner, { model: 'model', inputPrice: 2000000, outputPrice: 2000000, priceSource: 'provider', effectiveAt: new Date().toISOString(), capability: 'unknown' }, store.read().version);
    assert.equal(store.read().organizations[0]!.settings.prices.length, 2);
    const estimate = budget.estimate(owner, { model: 'model', inputTokens: 1000, outputTokens: 1000, calls: 2, repairMicros: 10 });
    assert.equal(estimate['known'], true); assert.equal(estimate['strictReady'], false); assert.equal((estimate['price'] as Record<string, unknown>)['source'], 'provider');
    assert.throws(() => budget.reserve(owner, order.id, 'model', { messages: [], tools: [] }, 'execution#a'), /strict mode/);
    budget.configure(owner, { strictBudget: false }, store.read().version);
    const chargeId = budget.reserve(owner, order.id, 'model', { messages: [], tools: [] }, 'execution#a');
    budget.reconcile(owner, chargeId, 50, 'first receipt', store.read().version);
    budget.reconcile(owner, chargeId, 75, 'revised receipt', store.read().version);
    budget.reconcile(owner, chargeId, 75, 'duplicate receipt', store.read().version);
    const charge = store.read().charges.find((item) => item.id === chargeId)!;
    assert.equal(charge.actualMicros, 75); assert.equal(charge.revisions.length, 2); assert.equal(charge.revisions[1]!.differenceMicros, 25);
  } finally { store.close(); }
});

test('signed GitHub failure events update only the current commit, deduplicate delivery ids and queue authorized repair', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-webhook-')), store = storeAt(root);
  try {
    addProjectRepository(store, root);
    const org = store.read().organizations[0]!, order = orderRecord(org.id), pull = pullRecord(order.id);
    store.change((state) => { state.orders.push(order); state.pullRequests.push(pull); });
    const access = new CollaborationAccess(store, 'project'), repositories = new CollaborationRepositories(store, access, new DeliveryGit(join(root, 'indices')), 'project');
    let repairCalls = 0;
    const execution = { order: (id: string) => id === order.id ? order : (() => { throw new Error('unknown order'); })() } as unknown as CollaborationExecution;
    const repairs = { trigger: async () => { repairCalls++; return order; } } as unknown as CollaborationRepairs;
    const webhooks = new CollaborationWebhooks(store, access, repositories, execution, repairs, webhookSecrets(store));
    const secret = 's'.repeat(40);
    await webhooks.configure(owner, { repositoryId: 'repo', secret, autoRepair: true, repairSources: ['checks'] }, store.read().version);
    const payload = JSON.stringify({ repository: { full_name: 'acme/repo' }, check_run: { head_sha: pull.head, conclusion: 'failure', pull_requests: [{ number: 7 }], name: 'required' } });
    const signature = 'sha256=' + createHmac('sha256', secret).update(payload).digest('hex');
    const first = await webhooks.receive('check_run', 'delivery-1', signature, Buffer.from(payload));
    const duplicate = await webhooks.receive('check_run', 'delivery-1', signature, Buffer.from(payload));
    const successPayload = JSON.stringify({ repository: { full_name: 'acme/repo' }, check_run: { head_sha: pull.head, conclusion: 'success', pull_requests: [{ number: 7 }], name: 'required' } });
    const success = await webhooks.receive('check_run', 'delivery-3', 'sha256=' + createHmac('sha256', secret).update(successPayload).digest('hex'), Buffer.from(successPayload));
    const stalePayload = JSON.stringify({ repository: { full_name: 'acme/repo' }, check_run: { head_sha: 'd'.repeat(40), conclusion: 'failure', pull_requests: [{ number: 7 }], name: 'required' } });
    const stale = await webhooks.receive('check_run', 'delivery-2', 'sha256=' + createHmac('sha256', secret).update(stalePayload).digest('hex'), Buffer.from(stalePayload));
    await webhooks.close();
    assert.equal(first.repairQueued, true); assert.equal(duplicate.duplicate, true); assert.equal(success.repairQueued, false); assert.equal(stale.result, 'stale'); assert.equal(repairCalls, 1);
    assert.equal(store.read().pullRequests[0]!.checks, 'pending');
    assert.ok(store.read().audit.some((item) => item.action === 'webhook.receive'));
  } finally { store.close(); }
});

test('webhook delivery ids are scoped per repository and a reused id with altered signed bytes is rejected even after restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-webhook-scope-'));
    const file = join(root, 'state.sqlite');
    const osSecrets = new TestOsSecrets();
  const setup = storeAt(root);
  const pullA = pullRecord('order');
  const pullB = { ...pullRecord('order'), id: 'pull-b', repositoryId: 'other-repo', number: 7, url: 'https://github.com/acme/other/pull/7' };
  const secretA = 'a'.repeat(40), secretB = 'b'.repeat(40);
  try {
    addProjectRepository(setup, root);
    const org = setup.read().organizations[0]!;
    setup.change((state) => {
      state.orders.push(orderRecord(org.id));
      state.repositories.push({ ...state.repositories[0]!, id: 'other-repo', name: 'other', path: join(root, 'other'), remote: { owner: 'acme', repository: 'other' } });
      state.organizations[0]!.repositoryIds.push('other-repo');
      state.members[0]!.memberships[0]!.repositoryIds.push('other-repo');
      state.pullRequests.push(pullA, pullB);
    });
    const makeReceiver = (store: CollaborationStore) => {
      const access = new CollaborationAccess(store, 'project');
      const repositories = new CollaborationRepositories(store, access, new DeliveryGit(join(root, 'indices')), 'project');
      const execution = { order: (id: string) => id === 'order' ? orderRecord('default-organization') : (() => { throw new Error('unknown order'); })() } as unknown as CollaborationExecution;
      let repairs = 0;
      const repairer = { trigger: async () => { repairs += 1; return orderRecord('default-organization'); } } as unknown as CollaborationRepairs;
      const webhooks = new CollaborationWebhooks(store, access, repositories, execution, repairer, webhookSecrets(store, osSecrets));
      return { webhooks, secrets: osSecrets, repairs: () => repairs };
    };
    const first = makeReceiver(setup);
    await first.webhooks.configure(owner, { repositoryId: 'repo', secret: secretA, autoRepair: true, repairSources: ['checks'] }, setup.read().version);
    await first.webhooks.configure(owner, { repositoryId: 'other-repo', secret: secretB, autoRepair: true, repairSources: ['checks'] }, setup.read().version);
    const signed = (secret: string, fullName: string, sha: string, output: string) => {
      const body = Buffer.from(JSON.stringify({ repository: { full_name: fullName }, check_run: { head_sha: sha, conclusion: 'failure', pull_requests: [{ number: 7 }], output: { title: output } } }));
      return { body, signature: 'sha256=' + createHmac('sha256', secret).update(body).digest('hex') };
    };
    const a = signed(secretA, 'acme/repo', pullA.head, 'A failed');
    const b = signed(secretB, 'acme/other', pullB.head, 'B failed');
    assert.equal((await first.webhooks.receive('check_run', 'shared-delivery', b.signature, b.body)).duplicate, false, 'another repository must not swallow the first receipt');
    assert.equal((await first.webhooks.receive('check_run', 'shared-delivery', a.signature, a.body)).duplicate, false);
    assert.equal((await first.webhooks.receive('check_run', 'shared-delivery', a.signature, a.body)).duplicate, true);
    const altered = signed(secretA, 'acme/repo', pullA.head, 'A different payload');
    await assert.rejects(() => first.webhooks.receive('check_run', 'shared-delivery', altered.signature, altered.body), /already used/);
    const wrongSignature = signed(secretA, 'acme/repo', pullA.head, 'A failed');
    wrongSignature.signature = 'sha256=' + '0'.repeat(64);
    await assert.rejects(() => first.webhooks.receive('check_run', 'shared-delivery', wrongSignature.signature, wrongSignature.body), /signature rejected/);
    await assert.rejects(() => first.webhooks.receive('check_run', 'shared-delivery', b.signature, a.body), /already used|signature rejected/);
    await first.webhooks.close();

    const reopened = new CollaborationStore(file);
    try {
      const restored = makeReceiver(reopened);
      // Durable opaque bindings survive, but a session-only host without the protected secret fails closed.
      const missing = WebhookSecretStore.sessionWithBindings(reopened.webhookSecretBindings());
      const record = orderRecord('default-organization');
      const unavailable = new CollaborationWebhooks(reopened, new CollaborationAccess(reopened, 'project'), new CollaborationRepositories(reopened, new CollaborationAccess(reopened, 'project'), new DeliveryGit(join(root, 'indices')), 'project'), { order: () => record } as unknown as CollaborationExecution, { trigger: async () => record } as unknown as CollaborationRepairs, missing);
      await assert.rejects(unavailable.receive('check_run', 'shared-delivery', b.signature, b.body), /签名密钥不可用/);
      assert.equal(reopened.read().operations.some((item) => item.key.includes('shared-delivery')), false);
      assert.equal(restored.secrets.values.size, 2, 'cold-session records resolve only through protected DPAPI-backed references');
      for (const [id, value] of first.secrets.values) restored.secrets.values.set(id, value);
      assert.equal((await restored.webhooks.receive('check_run', 'shared-delivery', b.signature, b.body)).duplicate, true);
      assert.equal((await restored.webhooks.receive('check_run', 'shared-delivery', a.signature, a.body)).duplicate, true);
      await assert.rejects(() => restored.webhooks.receive('check_run', 'shared-delivery', altered.signature, altered.body), /already used/);
      await assert.rejects(() => restored.webhooks.receive('workflow_run', 'shared-delivery', a.signature, a.body), /already used/, 'receipt digest includes event type');
      assert.equal(restored.repairs(), 0, 'a duplicate or rejected receipt does not queue another repair');
      const saved = reopened.read();
      const receipt = saved.operations.find((item) => item.key.startsWith('webhook:v2:') && item.repositoryId === 'repo')!;
      assert.equal(receipt.result, 'repair queued');
      assert.match(receipt.key, /^webhook:v2:[a-f0-9]{64}$/);
      assert.match(receipt.digest ?? '', /^[a-f0-9]{64}$/);
      assert.equal(JSON.stringify(saved.operations).includes('shared-delivery'), false, 'receipt keys/digests do not persist raw delivery ids or payloads');
      const legacy = structuredClone(saved);
      legacy.operations = [{ key: 'webhook:shared-delivery', result: 'tracked' }];
      const validated = CollaborationStateValidator.validate(legacy);
      assert.equal(validated.operations[0]?.key, 'webhook:shared-delivery');
      legacy.operations[0]!.digest = 'f'.repeat(64);
      assert.throws(() => CollaborationStateValidator.validate(legacy), /Malformed operation receipt/);
      legacy.operations[0]!.repositoryId = 'repo';
      legacy.operations[0]!.digest = 'not-a-digest';
      assert.throws(() => CollaborationStateValidator.validate(legacy), /Malformed operation digest/);
      await restored.webhooks.close();
      restored.secrets.values.clear();
    } finally { reopened.close(); }
    assert.equal(first.repairs(), 2);
  } finally { setup.close(); rmSync(root, { recursive: true, force: true }); }
});

test('member gateway exposes only the signed webhook route without the workstation token', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-webhook-gateway-')), store = storeAt(root), access = new CollaborationAccess(store, 'project');
  mkdirSync(join(root, 'web')); writeFileSync(join(root, 'web', 'index.html'), '<div id="root"></div>');
  let received = '';
  const gateway = new CollaborationTeamGateway(access, async () => ({ snapshot: {} as never }), async (event, delivery, signature, body) => { received = [event, delivery, signature, body.toString('utf8')].join(':'); return { accepted: true }; });
  try {
    const address = new URL(await gateway.start(0, join(root, 'web'))).origin;
    const response = await fetch(address + '/webhooks/github', { method: 'POST', headers: { 'X-GitHub-Event': 'check_run', 'X-GitHub-Delivery': 'delivery', 'X-Hub-Signature-256': 'sha256=test' }, body: '{"ok":true}' });
    assert.equal(response.status, 202); assert.equal((await response.json() as Record<string, unknown>)['accepted'], true); assert.match(received, /^check_run:delivery:sha256=test:/);
  } finally { await gateway.close(); store.close(); }
});

test('signed malformed webhook JSON returns no raw parser text and performs no intake, receipt or repair', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-webhook-json-'));
  const store = storeAt(root);
  try {
    addProjectRepository(store, root);
    const org = store.read().organizations[0]!, order = orderRecord(org.id), pull = pullRecord(order.id);
    store.change((state) => { state.orders.push(order); state.pullRequests.push(pull); });
    const access = new CollaborationAccess(store, 'project'), repositories = new CollaborationRepositories(store, access, new DeliveryGit(join(root, 'indices')), 'project');
    let repairCalls = 0;
    const execution = { order: (id: string) => id === order.id ? order : (() => { throw new Error('unknown order'); })() } as unknown as CollaborationExecution;
    const repairs = { trigger: async () => { repairCalls += 1; return order; } } as unknown as CollaborationRepairs;
    const webhooks = new CollaborationWebhooks(store, access, repositories, execution, repairs, webhookSecrets(store));
    const secret = 's'.repeat(40);
    await webhooks.configure(owner, { repositoryId: 'repo', secret, autoRepair: true, repairSources: ['checks'] }, store.read().version);
    const marker = 'signed-malformed-webhook-marker';
    for (const bodyText of [`{${marker}`, 'null', '[]', '7', '{}', '{"repository":{}}']) {
      const body = Buffer.from(bodyText);
      const signature = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
      const before = JSON.stringify(store.read());
      await assert.rejects(webhooks.receive('check_run', 'bad-delivery', signature, body), (error: unknown) => {
        assert.ok(error instanceof Error);
        if (!(error instanceof Error)) return false;
        assert.match(error.message, /Invalid webhook|repository|Expected an object/u);
        assert.equal(error.message.includes(marker), false);
        return true;
      });
      assert.equal(JSON.stringify(store.read()), before, 'rejected body must not update receipts, audit, webhook metadata or PRs');
    }
    assert.equal(repairCalls, 0);
    // The valid signed payload and normal deduplication remain intact after rejected bodies.
    const payload = JSON.stringify({ repository: { full_name: 'acme/repo' }, check_run: { head_sha: pull.head, conclusion: 'failure', pull_requests: [{ number: 7 }], name: 'required' } });
    const signature = 'sha256=' + createHmac('sha256', secret).update(payload).digest('hex');
    const first = await webhooks.receive('check_run', 'good-delivery', signature, Buffer.from(payload));
    const second = await webhooks.receive('check_run', 'good-delivery', signature, Buffer.from(payload));
    assert.equal(first.accepted, true);
    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.equal(repairCalls, 1);
    await webhooks.close();
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('webhook protected secret replacement rolls back backend failure and rotates to the new binding', async () => {
  const storeRoot = mkdtempSync(join(tmpdir(), 'attestkern-webhook-rotation-store-'));
  const store = storeAt(storeRoot);
  try {
    addProjectRepository(store, storeRoot);
    const org = store.read().organizations[0]!, order = orderRecord(org.id), pull = pullRecord(order.id);
    store.change((state) => { state.orders.push(order); state.pullRequests.push(pull); });
    const access = new CollaborationAccess(store, 'project'), repositories = new CollaborationRepositories(store, access, new DeliveryGit(join(storeRoot, 'indices')), 'project');
    const execution = { order: (id: string) => id === order.id ? order : (() => { throw new Error('unknown order'); })() } as unknown as CollaborationExecution;
    const repairs = { trigger: async () => order } as unknown as CollaborationRepairs;
    const backend = new TestOsSecrets();
    const webhooks = new CollaborationWebhooks(store, access, repositories, execution, repairs, webhookSecrets(store, backend));
    const first = 'a'.repeat(40), second = 'b'.repeat(40);
    await webhooks.configure(owner, { repositoryId: 'repo', secret: first, autoRepair: true, repairSources: ['checks'] }, store.read().version);
    const payload = JSON.stringify({ repository: { full_name: 'acme/repo' }, check_run: { head_sha: pull.head, conclusion: 'failure', pull_requests: [{ number: 7 }], name: 'required' } });
    backend.failSet = true;
    await assert.rejects(webhooks.configure(owner, { repositoryId: 'repo', secret: second, autoRepair: true, repairSources: ['checks'] }, store.read().version), /安全保存/);
    backend.failSet = false;
    assert.equal(store.read().webhooks[0]!.secretHash, createHash('sha256').update(first).digest('hex'));
    const signedBy = (secret: string): string => 'sha256=' + createHmac('sha256', secret).update(payload).digest('hex');
    assert.equal((await webhooks.receive('check_run', 'delivery-1', signedBy(first), Buffer.from(payload))).duplicate, false);
    await assert.rejects(webhooks.receive('check_run', 'delivery-2', signedBy(second), Buffer.from(payload)), /signature rejected/u);
    await webhooks.configure(owner, { repositoryId: 'repo', secret: second, autoRepair: true, repairSources: ['checks'] }, store.read().version);
    await assert.rejects(webhooks.receive('check_run', 'delivery-3', signedBy(first), Buffer.from(payload)), /signature rejected/u);
    assert.equal((await webhooks.receive('check_run', 'delivery-4', signedBy(second), Buffer.from(payload))).duplicate, false);
    await webhooks.close();
  } finally { store.close(); rmSync(storeRoot, { recursive: true, force: true }); }
});

test('durable webhook receipts survive diagnostic ledger truncation and authorized repair retries survive a restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-webhook-retry-'));
  const secret = 'r'.repeat(40);
  const backend = new TestOsSecrets();
  const payloadText = JSON.stringify({ repository: { full_name: 'acme/repo' }, check_run: { head_sha: 'b'.repeat(40), conclusion: 'failure', pull_requests: [{ number: 7 }], name: 'required' } });
  const payload = Buffer.from(payloadText);
  const signature = 'sha256=' + createHmac('sha256', secret).update(payload).digest('hex');
  const makeReceiver = (store: CollaborationStore, trigger: () => Promise<CollaborationOrder>): CollaborationWebhooks => {
    const access = new CollaborationAccess(store, 'project');
    const repositories = new CollaborationRepositories(store, access, new DeliveryGit(join(root, 'indices')), 'project');
    const execution = { order: () => orderRecord('default-organization') } as unknown as CollaborationExecution;
    return new CollaborationWebhooks(store, access, repositories, execution, { trigger } as unknown as CollaborationRepairs, webhookSecrets(store, backend));
  };
  const firstStore = storeAt(root);
  try {
    addProjectRepository(firstStore, root);
    const org = firstStore.read().organizations[0]!;
    firstStore.change((state) => { state.orders.push(orderRecord(org.id)); state.pullRequests.push(pullRecord('order')); });
    let attempts = 0;
    const webhooks = makeReceiver(firstStore, async () => { attempts += 1; throw new Error('diagnosis model temporarily unavailable'); });
    await webhooks.configure(owner, { repositoryId: 'repo', secret, autoRepair: true, repairSources: ['checks'] }, firstStore.read().version);
    const accepted = await webhooks.receive('check_run', 'retry-delivery', signature, payload);
    assert.equal(accepted.repairQueued, true);
    const duplicate = await webhooks.receive('check_run', 'retry-delivery', signature, payload);
    assert.equal(duplicate.duplicate, true);
    assert.equal(attempts, 1, 'an in-flight retry is single-scheduled');
    await webhooks.close();
    assert.equal(firstStore.pendingRepairs().length, 1, 'failed diagnosis keeps the durable authorized intent pending');
    firstStore.change((state) => {
      for (let index = 0; index < 1000; index += 1) {
        state.operations.push({ key: 'diagnostic-' + String(index), result: 'tracked' });
      }
    });
    firstStore.change((state) => {
      state.operations.push({ key: 'diagnostic-overflow', result: 'tracked' });
    });
    assert.equal(firstStore.read().operations[0]?.key, 'diagnostic-1', 'oldest diagnostic row was truncated');
    assert.equal(firstStore.read().operations.at(-1)?.key, 'diagnostic-overflow');
    assert.equal(firstStore.read().operations.length, 1000, 'diagnostic ledger stays bounded');
    assert.equal(firstStore.pendingRepairs()[0]?.key.length, 64, 'durable repair intent is not the truncated JSON ledger');
    assert.ok(firstStore.read().operations.length > 0);
  } finally {
    firstStore.close();
  }
  const reopened = storeAt(root);
  try {
    let restartedAttempts = 0;
    const recovered = makeReceiver(reopened, async () => {
      restartedAttempts += 1;
      return orderRecord('default-organization');
    });
    assert.equal(reopened.pendingRepairs().length, 1);
    recovered.recoverPendingRepairs();
    await recovered.close();
    assert.equal(restartedAttempts, 1, 'restart recovers exactly the durable pending intent');
    assert.equal(reopened.pendingRepairs().length, 0, 'a confirmed child delivery settles the intent');
    const restored = makeReceiver(reopened, async () => { restartedAttempts += 1; return orderRecord('default-organization'); });
    assert.equal((await restored.receive('check_run', 'retry-delivery', signature, payload)).duplicate, true, 'v3 receipt remains replay-safe after restart and truncation');
    assert.equal(restartedAttempts, 1, 'duplicate replay queues no additional repair');
    const altered = Buffer.from(payloadText.replace('failure', 'success'));
    await assert.rejects(async () => await restored.receive('check_run', 'retry-delivery', 'sha256=' + createHmac('sha256', secret).update(altered).digest('hex'), altered), /already used/u);
    await restored.close();
    assert.throws(() => reopened.recordDelivery(() => { throw new Error('simulated transaction failure'); }, {
      key: 'a'.repeat(64), digest: 'b'.repeat(64), result: 'tracked',
      intent: { repositoryId: 'repo', pullId: 'pull', orderId: 'order', actorId: owner, evidence: '{}', source: 'checks' },
    }), /simulated transaction failure/u);
    assert.equal(reopened.receipt('a'.repeat(64)), undefined, 'failed delivery transaction rolls back receipt');
    assert.equal(reopened.pendingRepairs().length, 0, 'failed delivery transaction rolls back repair intent');
  } finally {
    reopened.close();
    rmSync(root, { recursive: true, force: true });
  }
});

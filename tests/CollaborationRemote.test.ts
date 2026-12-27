import assert from 'node:assert/strict';
import { test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CollaborationStore } from '../src/apps/server/services/collaboration/CollaborationStore.ts';
import { CollaborationAccess } from '../src/apps/server/services/collaboration/CollaborationAccess.ts';
import { CollaborationBudget } from '../src/apps/server/services/collaboration/CollaborationBudget.ts';
import { CollaborationPlans } from '../src/apps/server/services/collaboration/CollaborationPlans.ts';
import { CollaborationRepositories } from '../src/apps/server/services/collaboration/CollaborationRepositories.ts';
import { CollaborationExecution } from '../src/apps/server/services/collaboration/CollaborationExecution.ts';
import { CollaborationPullRequests } from '../src/apps/server/services/collaboration/CollaborationPullRequests.ts';
import { GitHubDeliveryClient } from '../src/apps/server/services/collaboration/GitHubDeliveryClient.ts';
import { DeliveryGit } from '../src/apps/server/services/delivery/DeliveryGit.ts';
import type { DeliveryCandidate } from '../src/types/delivery/DeliveryCandidate.ts';
import type { CollaborationOrder } from '../src/types/delivery/CollaborationOrder.ts';
import { CollaborationRepairs } from '../src/apps/server/services/collaboration/CollaborationRepairs.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

const owner = 'local-owner', head = 'a'.repeat(40), base = 'b'.repeat(40);
class RemoteFixtureGit extends DeliveryGit {
  public published = '';
  public pushes = 0;
  public override async run(_cwd: string, args: readonly string[], _signal?: AbortSignal, env?: NodeJS.ProcessEnv): Promise<string> {
    if (args.includes('remote')) return 'https://github.com/test/repo.git';
    if (args.includes('rev-parse')) return base;
    if (args.includes('diff')) return args.includes('--name-only') ? '.github/workflows/check.yml\na.txt' : 'a.txt | 1 +';
    if (args.includes('push')) {
      assert.ok(!args.join(' ').includes('private-token')); assert.equal(env?.['GIT_TRACE'], '0');
      assert.ok(!args.includes('--force')); this.published = head; this.pushes++; return '';
    }
    throw new Error('Unexpected Git operation');
  }
}
class RemoteFixtureExecution extends CollaborationExecution {
  public override async validateCandidate(): Promise<DeliveryCandidate> { return { workspace: '/candidate', branch: 'managed', commit: head, evidence: [], findings: [] }; }
}
class RepairFixtureExecution extends RemoteFixtureExecution {
  public override start(_actor: string, id: string, _version: number): CollaborationOrder { return this.order(id); }
}
test('repair diagnoses environment failures, deduplicates linked work and preserves accepted history and root limits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-repair-')), store = new CollaborationStore(join(root, 'state.sqlite')), access = new CollaborationAccess(store);
  const git = new RemoteFixtureGit(join(root, 'indices')), repos = new CollaborationRepositories(store, access, git, 'project'), budget = new CollaborationBudget(store, access, 'project'), plans = new CollaborationPlans(store, access, budget, 'project');
  let category = 'environment', diagnoses = 0;
  const execution = new RepairFixtureExecution(store, access, budget, repos, git, (model) => ({ model: model ?? { name: 'controlled', generate: async () => { diagnoses++; return { text: JSON.stringify({ category, hypothesis: 'single cause', observation: 'retry the original check', files: ['a.ts'], verification: 'original checks plus safety case' }), usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }; } }, execute: async () => { throw new Error('No execution permitted in diagnosis'); } }), async () => { throw new Error('No project needed'); }, 'project');
  const repairs = new CollaborationRepairs(store, access, plans, execution);
  try {
    store.change((state) => { state.repositories.push({ id: 'repo', projectId: 'project', organizationId: 'default-organization', name: 'repo', path: '/repo', target: 'main', checks: [], active: true }); state.projectOrganizations['project'] = 'default-organization'; state.organizations[0]!.projectIds.push('project'); state.organizations[0]!.repositoryIds.push('repo'); state.members[0]!.memberships[0]!.repositoryIds.push('repo'); });
    const order = plans.create(owner, { requestId: 'repair-original', goal: 'Goal', acceptance: ['Original criteria'], budgetMicros: 1000000, repairEnabled: true, repairRounds: 2, repairBudgetMicros: 100000, tasks: [{ id: 'a', repositoryId: 'repo', title: 'a', prompt: 'a', acceptance: ['Original criteria'], dependencies: [] }] }, store.read().version);
    store.change((state) => { state.orders[0]!.status = 'accepted'; state.orders[0]!.approvals.push({ actorId: 'reviewer', snapshot: 'original-proof', time: '2026-12-04' }); });
    budget.configure(owner, { model: 'controlled', inputPrice: 1000000, outputPrice: 1000000 }, store.read().version);
    await assert.rejects(repairs.trigger(owner, order.id, 'registry offline', true), /Repair blocked: environment/);
    assert.equal(store.read().orders.length, 1); assert.equal(execution.order(order.id).repair.rounds, 0);
    category = 'code'; const repaired = await repairs.trigger(owner, order.id, 'failed assertion one', true);
    assert.equal(repaired.parentId, order.id); assert.equal(execution.order(order.id).status, 'accepted'); assert.equal(execution.order(order.id).approvals[0]!.snapshot, 'original-proof');
    assert.equal((await repairs.trigger(owner, order.id, 'failed assertion one', true)).id, repaired.id); assert.equal(diagnoses, 2);
    assert.equal(store.read().accounts.filter((item) => item.scope === 'order').length, 1);
    store.change((state) => { state.orders.find((item) => item.id === repaired.id)!.status = 'accepted'; });
    await repairs.trigger(owner, order.id, 'failed assertion two', true);
    assert.equal(execution.order(order.id).repair.rounds, 2);
    await assert.rejects(repairs.trigger(owner, repaired.id, 'failure after restart', true), /round limit/);
    assert.equal(execution.order(order.id).status, 'accepted');
  } finally { store.close(); }
});

test('diagnosis rejects malformed model JSON without echoing raw output while preserving ordinary billing and valid diagnoses', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-diagnosis-json-'));
  const store = new CollaborationStore(join(root, 'state.sqlite')), access = new CollaborationAccess(store);
  const git = new RemoteFixtureGit(join(root, 'indices')), repos = new CollaborationRepositories(store, access, git, 'project');
  const budget = new CollaborationBudget(store, access, 'project'), plans = new CollaborationPlans(store, access, budget, 'project');
  let text = '', modelCalls = 0;
  const execution = new CollaborationExecution(store, access, budget, repos, git, (model) => ({
    model: model ?? {
      name: 'controlled', generate: async () => {
        modelCalls++;
        return { text, usage: { promptTokens: 3, completionTokens: 1, totalTokens: 4 } };
      },
    },
    execute: async () => { throw new Error('No workspace execution is expected during diagnosis'); },
  }), async () => { throw new Error('No project is needed for diagnosis'); }, 'project');
  try {
    store.change((state) => {
      state.repositories.push({ id: 'repo', projectId: 'project', organizationId: 'default-organization', name: 'repo', path: root, target: 'main', checks: [], active: true });
      state.projectOrganizations['project'] = 'default-organization'; state.organizations[0]!.projectIds.push('project');
      state.organizations[0]!.repositoryIds.push('repo'); state.members[0]!.memberships[0]!.repositoryIds.push('repo');
    });
    const order = plans.create(owner, {
      requestId: 'diagnosis-boundary', goal: 'Goal', acceptance: ['Pass'], budgetMicros: 1_000_000,
      repairEnabled: true, repairRounds: 2, repairBudgetMicros: 100_000,
      tasks: [{ id: 'a', repositoryId: 'repo', title: 'a', prompt: 'a', acceptance: ['Pass'], dependencies: [] }],
    }, store.read().version);
    budget.configure(owner, { model: 'controlled', inputPrice: 1_000_000, outputPrice: 1_000_000 }, store.read().version);
    const marker = 'diagnosis-model-secret-marker';
    const malformed: readonly [string, string, string][] = [
      ['unterminated object', `{${marker}`, 'internal'],
      ['missing value', `{"category":"code","hypothesis":${marker}}`, 'internal'],
      ['trailing text', `{"category":"code","hypothesis":"ok"} trailing-${marker}`, 'internal'],
      ['malformed fenced JSON', `\`\`\`json\n{${marker}\n\`\`\``, 'internal'],
      ['top-level null', 'null', 'validation_failed'],
      ['top-level array', '[]', 'validation_failed'],
      ['top-level scalar', '7', 'validation_failed'],
    ];
    let calls = 0;
    const before = store.read();
    const firstAudit = before.audit.length, firstCharges = before.charges.length;
    for (const [label, raw, code] of malformed) {
      text = raw;
      let caught: unknown;
      try {
        await execution.diagnose(owner, order.id, `evidence for ${label}`);
      } catch (error) {
        caught = error;
      }
      assert.ok(caught instanceof AppError, label);
      if (!(caught instanceof AppError)) continue;
      assert.equal(caught.appCode, code, label);
      assert.equal(caught.effect, 'none', label);
      assert.equal(caught.retryable, false, label);
      assert.equal(caught.message.includes(marker), false, label);
      assert.equal(JSON.stringify(caught).includes(marker), false, label);
      if (caught.appCode === 'internal') assert.equal(caught.message, 'Invalid model JSON; hand off for analysis', label);
      const state = store.read(), saved = state.orders.find((item) => item.id === order.id)!;
      calls++;
      assert.equal(modelCalls, calls, label);
      assert.equal(saved.diagnoses.length, 0, label);
      assert.equal(saved.repair.rounds, 0, label);
      assert.equal(saved.version, order.version, label);
      assert.equal(state.orders.length, 1, label);
      assert.equal(state.audit.length, firstAudit, label);
      assert.equal(state.charges.length, firstCharges + calls, label);
      assert.equal(state.charges.at(-1)!.status, 'settled', 'the paid model call still settles after unusable output');
      assert.equal(state.charges.at(-1)!.phase, 'repair.diagnosis', label);
      assert.ok(state.charges.at(-1)!.actualMicros! > 0, label);
      for (const account of state.accounts) {
        assert.ok(Number.isSafeInteger(account.spentMicros) && Number.isSafeInteger(account.reservedMicros), label);
        assert.equal(account.reservedMicros, 0, 'settled diagnosis does not leave reserved funds');
      }
      assert.equal(JSON.stringify(state).includes(marker), false, 'unusable model text is not written into the ledger');
    }
    // Valid JSON with incomplete fields remains an explicitly bounded diagnosis error.
    for (const raw of ['{}', '{"category":"code"}']) {
      text = raw;
      await assert.rejects(execution.diagnose(owner, order.id, `incomplete ${raw}`), (error: unknown) =>
        error instanceof AppError && error.effect === 'none' && !error.message.includes(marker));
      assert.equal(store.read().orders.find((item) => item.id === order.id)!.diagnoses.length, 0);
    }
    modelCalls = 0;
    text = JSON.stringify({ category: 'code', hypothesis: 'root cause', observation: 'observed failure', files: ['a.ts'], verification: 'rerun original checks' });
    const evidence = 'valid evidence after malformed outputs';
    const saved = await execution.diagnose(owner, order.id, evidence);
    const replay = await execution.diagnose(owner, order.id, evidence);
    assert.equal(modelCalls, 1, 'matching diagnosis evidence reuses the persisted diagnosis without paying twice');
    assert.deepEqual(replay, saved);
    assert.equal(saved.category, 'code');
    assert.deepEqual(saved.files, ['a.ts']);
    const state = store.read();
    assert.equal(state.orders[0]!.diagnoses.length, 1);
    assert.equal(state.orders[0]!.repair.rounds, 0);
    assert.equal(state.audit.length, firstAudit + 1);
    assert.equal(state.audit.at(-1)!.action, 'repair.diagnosis');
    assert.equal(state.charges.length, firstCharges + calls + 2 + 1);
    assert.ok(state.orders[0]!.repair.spentMicros > 0, 'repair diagnosis cost is accounted only through normal metering');
  } finally {
    store.close();
    rmRfSync(root);
  }
});
test('lost PR creation response reconciles one PR, preserves manual body, blocks stale head and reconciles lost merge', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-remote-')), store = new CollaborationStore(join(root, 'state.sqlite')), access = new CollaborationAccess(store);
  const git = new RemoteFixtureGit(join(root, 'indices')), repos = new CollaborationRepositories(store, access, git, 'project'), budget = new CollaborationBudget(store, access, 'project');
  const plans = new CollaborationPlans(store, access, budget, 'project');
  store.change((state) => { state.repositories.push({ id: 'repo', projectId: 'project', organizationId: 'default-organization', name: 'repo', path: '/repo', target: 'main', checks: [], active: true, remote: { owner: 'test', repository: 'repo' } }); state.projectOrganizations['project'] = 'default-organization'; state.organizations[0]!.projectIds.push('project'); state.organizations[0]!.repositoryIds.push('repo'); state.members[0]!.memberships[0]!.repositoryIds.push('repo'); });
  const order = plans.create(owner, { requestId: 'request', goal: 'Goal', acceptance: ['Pass'], budgetMicros: 100000, tasks: [{ id: 'a', repositoryId: 'repo', title: 'a', prompt: 'a', acceptance: ['Pass'], dependencies: [] }] }, store.read().version);
  store.change((state) => { const row = state.orders[0]!; row.status = 'accepted'; row.candidates = [{ repositoryId: 'repo', childId: 'child', scope: 'scope', commit: head, workspace: '/candidate', branch: 'managed' }]; });
  const execution = new RemoteFixtureExecution(store, access, budget, repos, git, () => ({ model: { name: 'controlled', generate: async () => ({ text: '' }) }, execute: async () => { throw new Error('No execution allowed'); } }), async () => { throw new Error('No project needed'); }, 'project');
  let pull: Record<string, unknown> | undefined, creates = 0, merges = 0, liveHead = head, target = 'main';
  const github = new GitHubDeliveryClient(async (input, init) => {
    const url = new URL(String(input)), path = url.pathname, method = init?.method ?? 'GET';
    const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });
    if (path === '/repos/test/repo') return json({ permissions: { push: true } });
    if (path.endsWith('/git/ref/heads/main')) return json({ object: { sha: base } });
    if (path.includes('/git/ref/heads/attestkern-delivery/')) return git.published ? json({ object: { sha: git.published } }) : json({}, 404);
    if (path.endsWith('/pulls') && method === 'GET') return json(pull ? [{ ...pull, base: { ref: target, sha: base }, head: { sha: liveHead } }] : []);
    if (path.endsWith('/pulls') && method === 'POST') {
      creates++; const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      pull = { ...body, number: 1, html_url: 'https://github.com/test/repo/pull/1', state: 'open', draft: false, body: String(body['body']) + '\nHuman details' };
      throw new Error('Response lost after remote creation');
    }
    if (path.endsWith('/pulls/1') && method === 'PATCH') { Object.assign(pull!, JSON.parse(String(init?.body)) as object); return json(pull); }
    if (path.endsWith('/pulls/1')) return json({ ...pull, head: { sha: liveHead }, base: { sha: base, ref: target } });
    if (path.endsWith('/check-runs')) return json({ check_runs: [{ status: 'completed', conclusion: 'success' }] });
    if (path.endsWith('/status')) return json({ state: 'success', total_count: 0 });
    if (path.endsWith('/reviews')) return json([{ commit_id: head, state: 'APPROVED', user: { login: 'reviewer' } }]);
    if (path.endsWith('/merge')) { merges++; assert.equal((JSON.parse(String(init?.body)) as Record<string, unknown>)['sha'], head); pull!['merged'] = true; throw new Error('Merge response lost'); }
    throw new Error('Unexpected network operation ' + method + ' ' + path);
  });
  const remote = new CollaborationPullRequests(store, access, repos, execution, git, github);
  try {
    await remote.connect(owner, 'repo', 'private-token'); const preview = await remote.preview(owner, order.id, 'repo');
    assert.equal(preview.preview!.sensitive.length, 1);
    await assert.rejects(remote.publish(owner, preview.id, preview.snapshot, { push: false, create: true, ready: false }), /authorization/); assert.equal(git.pushes, 0);
    await assert.rejects(remote.publish(owner, preview.id, preview.snapshot, { push: true, create: true, ready: false }), /Response lost/);
    assert.equal(store.read().pullRequests[0]!.status, 'unknown');
    await remote.publish(owner, preview.id, preview.snapshot, { push: true, create: true, ready: false });
    assert.equal(creates, 1); assert.match(String(pull!['body']), /Human details/); assert.equal(String(pull!['body']).split('<!-- attestkern:begin -->').length, 2);
    liveHead = 'c'.repeat(40); await remote.sync(owner, preview.id);
    assert.equal(store.read().pullRequests[0]!.checks, 'unknown'); await assert.rejects(remote.merge(owner, preview.id, head, true), /Current commit/); assert.equal(merges, 0);
    liveHead = head; target = 'other'; await assert.rejects(remote.merge(owner, preview.id, head, true), /Current commit/); assert.equal(merges, 0);
    target = 'main'; await assert.rejects(remote.merge(owner, preview.id, head, true), /Merge response lost/); assert.equal(store.read().pullRequests[0]!.status, 'unknown');
    assert.equal((await remote.merge(owner, preview.id, head, true)).status, 'merged'); assert.equal(merges, 1);
    assert.ok(!JSON.stringify(store.read()).includes('private-token'));
  } finally { store.close(); }
});

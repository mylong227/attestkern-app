import assert from 'node:assert/strict';
import { test } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { CollaborationStore } from '../src/apps/server/services/collaboration/CollaborationStore.ts';
import { CollaborationAccess } from '../src/apps/server/services/collaboration/CollaborationAccess.ts';
import { CollaborationBudget } from '../src/apps/server/services/collaboration/CollaborationBudget.ts';
import { CollaborationPlans } from '../src/apps/server/services/collaboration/CollaborationPlans.ts';
import { CollaborationTeamGateway } from '../src/apps/server/services/collaboration/CollaborationTeamGateway.ts';
import { CollaborationStateValidator } from '../src/apps/server/services/collaboration/CollaborationStateValidator.ts';
import { MeteredDeliveryModel } from '../src/apps/server/services/collaboration/MeteredDeliveryModel.ts';
import { GitHubDeliveryClient } from '../src/apps/server/services/collaboration/GitHubDeliveryClient.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { DeliveryService } from '../src/apps/server/services/delivery/DeliveryService.ts';
import type { CollaborationOrder } from '../src/types/delivery/CollaborationOrder.ts';
import type { CollaborationService } from '../src/apps/server/services/collaboration/CollaborationService.ts';
import type { ModelPort, SubagentPortsShape } from '../src/host/kernel/contracts.ts';
import { scopedDispatch } from './helpers/scopedCollaboration.ts';

const owner = 'local-owner';
function ledger() {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-collaboration-ledger-'));
  const store = new CollaborationStore(join(root, 'state.sqlite')), access = new CollaborationAccess(store);
  const budget = new CollaborationBudget(store, access, 'project');
  const plans = new CollaborationPlans(store, access, budget, 'project');
  store.change((state) => { state.repositories.push({ id: 'repo', projectId: 'project', organizationId: 'default-organization', path: root, name: 'repo', target: 'main', checks: [], active: true }); state.projectOrganizations['project'] = 'default-organization'; state.organizations[0]!.projectIds.push('project'); state.organizations[0]!.repositoryIds.push('repo'); state.members[0]!.memberships[0]!.repositoryIds.push('repo'); });
  const order = plans.create(owner, { requestId: crypto.randomUUID(), goal: 'test', acceptance: ['pass'], tasks: [spec('a', 'repo')], budgetMicros: 1000000 }, store.read().version);
  budget.configure(owner, { model: 'controlled', inputPrice: 1000000, outputPrice: 1000000, organizationLimitMicros: 50000, projectLimitMicros: 50000 }, store.read().version);
  return { root, store, access, budget, plans, order };
}
function spec(id: string, repositoryId: string, dependencies: { taskId: string; kind: 'contract' | 'commit' | 'order' }[] = []) {
  return { id, repositoryId, title: id, prompt: 'IMPLEMENT_' + id, acceptance: ['write ' + id], dependencies, contract: id + ' contract v1' };
}
test('delivery.create replays matching intent across restart and rejects a reused requestId for altered intent without charging again', () => {
  const { root, store, plans } = ledger();
  const input = { requestId: 'create-replay', goal: 'make one change', acceptance: ['change is tested'], tasks: [spec('a', 'repo')], budgetMicros: 1000000 };
  try {
    const created = plans.create(owner, input, store.read().version);
    const accounts = store.read().accounts.length, audit = store.read().audit.length, sequence = store.read().version;
    const replay = plans.create(owner, structuredClone(input), store.read().version + 50);
    assert.equal(replay.id, created.id);
    assert.equal(store.read().accounts.length, accounts);
    assert.equal(store.read().audit.length, audit);
    assert.equal(store.read().version, sequence);
    for (const changed of [
      { ...input, goal: 'different work' },
      { ...input, acceptance: ['new criteria'] },
      { ...input, budgetMicros: 2000000 },
      { ...input, tasks: [{ ...input.tasks[0]!, prompt: 'different prompt' }] },
    ]) {
      assert.throws(() => plans.create(owner, changed, store.read().version), /requestId was already used/);
    }
    assert.equal(store.read().orders.length, 2);
    assert.equal(store.read().accounts.length, accounts);
    assert.equal(store.read().version, sequence);
    const file = join(root, 'state.sqlite');
    store.close();
    const reopened = new CollaborationStore(file);
    try {
      const persisted = reopened.read().orders.find((item) => item.id === created.id)!;
      assert.match(persisted.createDigest ?? '', /^[a-f0-9]{64}$/);
      const access = new CollaborationAccess(reopened), budget = new CollaborationBudget(reopened, access, 'project'), restoredPlans = new CollaborationPlans(reopened, access, budget, 'project');
      assert.equal(restoredPlans.create(owner, input, reopened.read().version + 10).id, created.id);
      assert.throws(() => restoredPlans.create(owner, { ...input, goal: 'changed after restart' }, reopened.read().version), /requestId was already used/);
      const legacy = structuredClone(reopened.read());
      const legacyOrder = legacy.orders.find((item) => item.id === created.id)!;
      delete legacyOrder.createDigest;
      assert.equal(CollaborationStateValidator.validate(legacy).orders.find((item) => item.id === created.id)!.id, created.id);
      legacyOrder.createDigest = 'not-a-digest';
      assert.throws(() => CollaborationStateValidator.validate(legacy), /Malformed delivery create digest/);
    } finally { reopened.close(); }
  } finally { store.close(); }
});
test('money reservations are atomic, unknown is retained, settlement is idempotent and versioned', () => {
  const { store, access, budget, order } = ledger();
  try {
    const request = { messages: [], tools: [], maxOutputTokens: 1000 };
    const id = budget.reserve(owner, order.id, 'controlled', request, 'execution');
    const amount = store.read().charges[0]!.reservedMicros;
    assert.equal(store.read().accounts.filter((item) => item.reservedMicros === amount).length, 3);
    budget.unknown(id); assert.equal(store.read().charges[0]!.status, 'unknown');
    budget.complete(id, { text: 'done', usage: { promptTokens: 9, completionTokens: 1, totalTokens: 10 } });
    budget.complete(id, { text: 'done', usage: { promptTokens: 9, completionTokens: 1, totalTokens: 10 } });
    assert.equal(store.read().accounts.find((item) => item.scope === 'order')!.spentMicros, 10);
    assert.ok(store.read().accounts.every((item) => item.reservedMicros === 0));
    const version = store.read().version;
    budget.configure(owner, { organizationLimitMicros: 1 }, version);
    const before = store.read();
    assert.throws(() => budget.reserve(owner, order.id, 'controlled', request, 'execution'), /Budget exhausted/);
    assert.deepEqual(store.read(), before);
    assert.throws(() => budget.configure(owner, { organizationLimitMicros: 1000000 }, version), /Version conflict/);
    const member = access.invite(owner, { name: 'observer', role: 'observer', repositoryIds: ['repo'] }, store.read().version);
    assert.throws(() => budget.configure(member.id, {}, store.read().version), /Permission denied/);
  } finally { store.close(); }
});

test('cross-project organization cap and project-specific limits share one authoritative ledger', () => {
  const { store, access, budget, order } = ledger();
  try {
    const other = new CollaborationBudget(store, access, 'other');
    const plans = new CollaborationPlans(store, access, other, 'other');
    store.change((state) => { state.repositories.push({ ...state.repositories[0]!, id: 'other-repo', projectId: 'other' }); state.projectOrganizations['other'] = 'default-organization'; state.organizations[0]!.projectIds.push('other'); state.organizations[0]!.repositoryIds.push('other-repo'); });
    const child = plans.create(owner, { requestId: 'other', goal: 'other', acceptance: ['pass'], tasks: [spec('a', 'other-repo')], budgetMicros: 1000000 }, store.read().version);
    budget.configure(owner, { organizationLimitMicros: 9000, projectLimitMicros: 8000 }, store.read().version);
    other.configure(owner, { projectLimitMicros: 7000 }, store.read().version);
    assert.equal(store.read().settings.projectLimits['project'], 8000);
    assert.equal(store.read().settings.projectLimits['other'], 7000);
    budget.reserve(owner, order.id, 'controlled', { messages: [], tools: [], maxOutputTokens: 1000 }, 'execution');
    assert.throws(() => other.reserve(owner, child.id, 'controlled', { messages: [], tools: [], maxOutputTokens: 1000 }, 'execution'), /Budget exhausted/);
    assert.equal(store.read().charges.length, 1);
  } finally { store.close(); }
});

test('model failures and unreported usage retain funds across restart; revoke prevents the next model call', async () => {
  const { root, store, access, budget, order } = ledger(); let calls = 0;
  const member = access.invite(owner, { name: 'dev', role: 'developer', repositoryIds: ['repo'] }, store.read().version);
  const model = new MeteredDeliveryModel({ name: 'controlled', generate: async () => { calls++; return { text: 'missing receipt' }; } }, budget, member.id, order.id, 'execution', () => { access.assert(member.id, 'run', ['repo']); });
  await model.generate({ messages: [], tools: [] });
  const reservation = store.read().accounts.find((item) => item.scope === 'order')!.reservedMicros;
  assert.ok(reservation > 0); assert.equal(store.read().charges[0]!.status, 'unknown');
  access.revoke(owner, member.id, store.read().version);
  await assert.rejects(model.generate({ messages: [], tools: [] }), /revoked/); assert.equal(calls, 1);
  store.close(); const restored = new CollaborationStore(join(root, 'state.sqlite'));
  try { assert.equal(restored.read().accounts.find((item) => item.scope === 'order')!.reservedMicros, reservation); }
  finally { restored.close(); }
});

test('plan rejects cross-repository merge, cycles and stale writes without erasing old plans', () => {
  const { store, plans, order } = ledger();
  try {
    assert.throws(() => plans.tasks([spec('a', 'repo'), spec('b', 'other', [{ taskId: 'a', kind: 'commit' }])]), /Cross-repository/);
    assert.throws(() => plans.tasks([spec('a', 'repo', [{ taskId: 'b', kind: 'order' }]), spec('b', 'repo', [{ taskId: 'a', kind: 'order' }])]), /cycle/);
    assert.equal(plans.tasks([spec('a', 'repo'), spec('b', 'other', [{ taskId: 'a', kind: 'contract' }])]).length, 2);
    const saved = plans.save(owner, order.id, { tasks: [spec('a', 'repo')] }, order.version);
    assert.throws(() => plans.save(owner, order.id, { tasks: [spec('b', 'repo')] }, order.version), /conflict/);
    assert.equal(store.read().orders[0]!.tasks[0]!.id, saved.tasks[0]!.id);
  } finally { store.close(); }
});

test('developer cannot inject workstation shell checks through delivery creation', () => {
  const { store, access, plans } = ledger();
  try {
    const member = access.invite(owner, { name: 'developer', role: 'developer', repositoryIds: ['repo'] }, store.read().version);
    assert.throws(() => plans.create(member.id, { requestId: 'injected-check', goal: 'goal', acceptance: ['pass'], tasks: [spec('a', 'repo')], budgetMicros: 100000, jointChecks: [{ name: 'injected', command: 'node -e "process.exit(0)"', timeoutMs: 30000 }] }, store.read().version), /Permission denied: repositories/);
    assert.equal(store.read().orders.length, 1); assert.equal(store.read().charges.length, 0);
  } finally { store.close(); }
});

test('task allowance, repair allowance and corrupt ledger all fail closed', () => {
  const { root, store, budget, order } = ledger();
  store.change((state) => { state.orders[0]!.tasks[0]!.budgetMicros = 1; });
  assert.throws(() => budget.reserve(owner, order.id, 'controlled', { messages: [], tools: [] }, 'execution#a'), /Budget exhausted/);
  assert.equal(store.read().charges.length, 0);
  assert.throws(() => budget.reserve(owner, order.id, 'controlled', { messages: [], tools: [] }, 'repair.diagnosis'), /Repair budget/);
  store.close();
  const db = new DatabaseSync(join(root, 'state.sqlite'));
  const original = String(db.prepare('SELECT document FROM collaboration').get()!['document']);
  const damaged = JSON.parse(original) as { accounts: { reservedMicros: number }[]; schema: number };
  damaged.accounts[0]!.reservedMicros = 100;
  const text = JSON.stringify(damaged); db.prepare('UPDATE collaboration SET document=?').run(text); db.close();
  assert.throws(() => new CollaborationStore(join(root, 'state.sqlite')), /Ledger balances/);
  const retained = new DatabaseSync(join(root, 'state.sqlite'));
  try { assert.equal(retained.prepare('SELECT document FROM collaboration').get()!['document'], text); }
  finally { retained.close(); }
});

test('an invalid SQLite file preserves its bytes and releases a failed host lease', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-corrupt-sqlite-')), file = join(root, 'state.sqlite');
  writeFileSync(file, 'not a sqlite database');
  assert.throws(() => new CollaborationStore(file, true), /database/i);
  assert.throws(() => new CollaborationStore(file, true), /database/i);
  assert.equal(readFileSync(file, 'utf8'), 'not a sqlite database');
});

test('member gateway rejects owner RPC, file routes, cross-origin calls and revoked tokens', async () => {
  const { root, store, access } = ledger(); const web = join(root, 'web'); mkdirSync(web); writeFileSync(join(web, 'index.html'), '<div id="root"></div>');
  const member = access.invite(owner, { name: 'reader', role: 'observer', repositoryIds: ['repo'] }, store.read().version);
  let seen = '', seenMethod = '';
  const gateway = new CollaborationTeamGateway(access, async (actor, method) => { seen = actor; seenMethod = method; return { snapshot: {} as never }; });
  try {
    const address = new URL(await gateway.start(0, web)).origin;
    assert.equal((await fetch(address + '/rpc', { method: 'POST' })).status, 404);
    assert.equal((await fetch(address + '/files/secret')).status, 404);
    assert.equal((await fetch(address + '/events')).status, 404);
    assert.equal((await fetch(address + '/api', { method: 'POST', body: '{}' })).status, 401);
    const headers = { Authorization: 'Bearer ' + member.token, 'Content-Type': 'application/json' };
    assert.equal((await fetch(address + '/api', { method: 'POST', headers: { ...headers, Origin: 'https://evil.example' }, body: '{}' })).status, 403);
    const scoped = await fetch(address + '/api', { method: 'POST', headers, body: JSON.stringify({ method: 'collaboration.snapshot', params: {} }) });
    assert.equal(scoped.status, 200);
    assert.equal(seenMethod, 'collaboration.snapshot');
    assert.equal(seen, member.id);
    // Malformed authenticated request text is a bounded 400, not a raw parser exception or echoed input.
    const marker = 'member-body-marker-do-not-echo';
    for (const bad of ['{', `{"actorId":"${marker}"`, 'null', '[]', '7']) {
      const before = JSON.stringify(store.read());
      const response = await fetch(address + '/api', { method: 'POST', headers, body: bad });
      assert.equal(response.status, 400, bad);
      const text = await response.text();
      assert.equal(text.includes(marker), false, bad);
      assert.equal(text.includes('Expected property name'), false, bad);
      assert.equal(text.includes('Unexpected'), false, bad);
      const body = JSON.parse(text) as { error: { code: string; effect: string; message: string; retryable: boolean } };
      assert.equal(body.error.code, 'validation_failed');
      assert.equal(body.error.effect, 'none');
      assert.equal(body.error.retryable, false);
      assert.ok(body.error.message === 'Invalid JSON body' || body.error.message === 'Expected an object');
      assert.equal(JSON.stringify(store.read()), before);
    }
    assert.equal(seen, member.id, 'invalid request must not dispatch an operation');
    access.revoke(owner, member.id, store.read().version);
    assert.equal((await fetch(address + '/api', { method: 'POST', headers, body: '{}' })).status, 403);
    assert.ok(!JSON.stringify(store.read()).includes(member.token));
  } finally { await gateway.close(); store.close(); }
});

test('GitHub adapter sends scoped headers, refuses redirects and excludes credential/error bodies', async () => {
  const client = new GitHubDeliveryClient(async (input, init) => {
    assert.equal(String(input), 'https://api.github.com/repos/test/repo');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer private-token');
    return new Response('private-token secret server response', { status: 403 });
  });
  await assert.rejects(client.call('private-token', '/repos/test/repo'), (error: unknown) => error instanceof Error && /403/.test(error.message) && !/private-token/.test(error.message));
  await assert.rejects(client.call('private-token', 'https://evil.example'), /Invalid/);
  const marker = 'upstream-private-body-marker';
  for (const text of [`{${marker}`, '', '[]']) {
    const response = new GitHubDeliveryClient(async () => new Response(text, { status: 200 }));
    try {
      if (text === '') {
        assert.deepEqual(await response.call('private-token', '/repos/test/repo'), {});
        continue;
      }
      if (text === '[]') {
        assert.deepEqual(await response.call('private-token', '/repos/test/repo'), [], 'valid JSON arrays remain readable for collection endpoints');
        continue;
      }
      await assert.rejects(response.call('private-token', '/repos/test/repo'), (error: unknown) => {
        return error instanceof AppError && error.appCode === 'internal' && error.effect === 'possible'
          && error.retryable === false && error.message === 'Invalid GitHub JSON response';
      });
    } finally {
      response.close();
    }
  }
});

function repository(root: string, name: string) {
  const path = join(root, name); mkdirSync(path);
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: path, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-b', 'main'); git('config', 'core.autocrlf', 'false'); writeFileSync(join(path, 'base.txt'), name); git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'base');
  return { path, git };
}
async function ready(service: CollaborationService, id: string, status: string, timeoutMs = 240000): Promise<CollaborationOrder> {
  const start = Date.now();
  for (;;) {
    const order = (await service.snapshot(owner)).data.orders.find((item) => item.id === id)!;
    if (order.status === status) return order;
    if (order.status === 'needs_attention') throw new Error(JSON.stringify(order));
    if (Date.now() - start > timeoutMs) throw new Error('Timed out: ' + JSON.stringify(order));
    await delay(50);
  }
}
test('two real repositories: pinned contract, separate candidates, acceptance, restart and legacy coexistence', { timeout: 300000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-collaboration-git-')), a = repository(root, '接口 仓库'), b = repository(root, 'frontend'), reference = repository(root, 'reference');
  const baselineA = a.git('rev-parse', 'HEAD'), baselineB = b.git('rev-parse', 'HEAD');
  const calls: string[] = [];
  const model: ModelPort = { name: 'controlled', generate: async () => ({ text: '{"findings":[]}', usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } }) };
  const make = (): DeliveryService => new DeliveryService(() => a.path, async () => ({ workspaceRoot: a.path } as SubagentPortsShape), (override) => ({ model: override ?? model, execute: async (workspace, sessionId, prompt) => {
    await (override ?? model).generate({ messages: [{ role: 'user', content: 'implement' }], tools: [] });
    const id = prompt.includes('IMPLEMENT_b') ? 'b' : 'a'; calls.push(id);
    assert.ok(prompt.includes('"content":"reference"')); assert.ok(!prompt.includes('updated-reference'));
    if (id === 'b') { assert.ok(prompt.includes('a contract v1')); assert.equal(existsSync(join(workspace, 'a.txt')), false); }
    writeFileSync(join(workspace, id + '.txt'), id); return { sessionId, steps: 1, events: [], finalText: 'implemented' };
  } }), () => {}, join(root, 'delivery-data'));
  let host = make();
  try {
    let service = await host.collaboration();
    for (const repo of [a, b, reference]) await scopedDispatch(service, owner, { op: 'repository.add', version: (await service.snapshot(owner)).data.version, name: basename(repo.path), path: repo.path, target: 'main', checks: [{ name: 'native node', command: 'node -e "process.exit(0)"', timeoutMs: 30000 }] });
    let state = await service.snapshot(owner); const [ra, rb, rr] = state.data.repositories;
    await scopedDispatch(service, owner, { op: 'budget.configure', version: state.data.version, model: 'controlled', inputPrice: 1000000, outputPrice: 1000000 });
    state = await service.snapshot(owner);
    const created = await scopedDispatch(service, owner, { op: 'delivery.create', version: state.data.version, requestId: 'complete', goal: 'deliver two repositories', acceptance: ['a and b exist'], readRepositoryIds: [rr!.id], readFiles: { [rr!.id]: ['base.txt'] }, tasks: [spec('a', ra!.id), spec('b', rb!.id, [{ taskId: 'a', kind: 'contract' }])], jointChecks: [{ name: 'repository combination', command: 'node -e "const r=JSON.parse(process.env.ATTESTKERN_DELIVERY_REPOSITORIES); const f=require(\'node:fs\'),p=require(\'node:path\'); if(r.length!==2||!r.some(x=>f.existsSync(p.join(x.workspace,\'a.txt\')))||!r.some(x=>f.existsSync(p.join(x.workspace,\'b.txt\'))))process.exit(1)"', timeoutMs: 30000 }], budgetMicros: 1000000 });
    const order = created.snapshot.data.orders[0]!;
    writeFileSync(join(reference.path, 'base.txt'), 'updated-reference'); reference.git('add', '.'); reference.git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'reference advanced');
    await scopedDispatch(service, owner, { op: 'delivery.start', id: order.id, orderVersion: order.version });
    const completed = await ready(service, order.id, 'draft');
    assert.deepEqual(calls, ['a', 'b']); assert.ok(completed.tasks.every((item) => item.status === 'ready'));
    assert.ok(completed.tasks[1]!.consumed['a']);
    await scopedDispatch(service, owner, { op: 'delivery.integrate', id: order.id, orderVersion: completed.version });
    const candidate = await ready(service, order.id, 'awaiting_acceptance');
    assert.equal(candidate.candidates.length, 2);
    assert.equal(candidate.jointEvidence[0]!.status, 'passed'); assert.equal(candidate.jointSnapshot, (await service.snapshot(owner)).snapshots[order.id]);
    const before = await service.snapshot(owner);
    await assert.rejects(scopedDispatch(service, owner, { op: 'delivery.accept', id: order.id, snapshot: 'stale' }), /changed/);
    const publicRoot = join(root, 'public'); mkdirSync(publicRoot); writeFileSync(join(publicRoot, 'index.html'), '<div id="root"></div>');
    const invited = await scopedDispatch(service, owner, { op: 'member.invite', version: before.data.version, name: 'independent reviewer', role: 'reviewer', repositoryIds: [ra!.id, rb!.id, rr!.id] });
    const reviewer = (invited.result as { id: string }).id;
    await scopedDispatch(service, owner, { op: 'team.start', webRoot: publicRoot });
    await assert.rejects(scopedDispatch(service, owner, { op: 'delivery.accept', id: order.id, snapshot: before.snapshots[order.id] }), /Author cannot approve/);
    await assert.rejects(scopedDispatch(service, reviewer, { op: 'delivery.start', id: order.id, orderVersion: candidate.version }), /Permission denied/);
    await scopedDispatch(service, reviewer, { op: 'delivery.accept', id: order.id, snapshot: before.snapshots[order.id] });
    assert.equal(a.git('rev-parse', 'HEAD'), baselineA); assert.equal(b.git('rev-parse', 'HEAD'), baselineB);
    assert.equal(readFileSync(join(a.path, 'base.txt'), 'utf8'), '接口 仓库');
    assert.equal(existsSync(join(b.path, 'b.txt')), false);
    assert.equal((await host.project()).list().orders.length, 0);
    await host.close(); host = make(); service = await host.collaboration();
    const restored = (await service.snapshot(owner)).data.orders[0]!;
    assert.equal(restored.status, 'accepted'); assert.equal(restored.approvals.length, 1);
    await assert.rejects(scopedDispatch(service, owner, { op: 'delivery.start', id: order.id, orderVersion: restored.version }), /immutable/);
    assert.ok((await service.snapshot(owner)).data.charges.every((item) => item.status === 'settled'));
  } finally { await host.close(); }
});

test('automatic code repair reuses the failed workspace and charges diagnosis, execution and independent review', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-repair-git-')), repo = repository(root, 'repo');
  let attempts = 0; const workspaces: string[] = [];
  const model: ModelPort = { name: 'controlled', generate: async (request) => ({ text: JSON.stringify(JSON.stringify(request).includes('Classify failure evidence') ? { category: 'code', hypothesis: 'wrong file contents', observation: 'original check reads a.txt', files: ['a.txt'], verification: 'rerun original check and verify source unchanged' } : { findings: [] }), usage: { promptTokens: 2, completionTokens: 1, totalTokens: 3 } }) };
  const host = new DeliveryService(() => repo.path, async () => ({ workspaceRoot: repo.path } as SubagentPortsShape), (override) => ({ model: override ?? model, execute: async (workspace, sessionId) => {
    await (override ?? model).generate({ messages: [], tools: [] }); attempts++; workspaces.push(workspace);
    if (attempts === 2) assert.equal(readFileSync(join(workspace, 'a.txt'), 'utf8'), 'broken');
    writeFileSync(join(workspace, 'a.txt'), attempts === 1 ? 'broken' : 'fixed'); return { sessionId, steps: 1, events: [] };
  } }), () => {}, join(root, 'data'));
  try {
    const service = await host.collaboration();
    await scopedDispatch(service, owner, { op: 'repository.add', version: (await service.snapshot(owner)).data.version, name: 'repo', path: repo.path, checks: [{ name: 'original required check', command: 'node -e "if(require(\'node:fs\').readFileSync(\'a.txt\',\'utf8\')!==\'fixed\')process.exit(1)"', timeoutMs: 30000 }] });
    await scopedDispatch(service, owner, { op: 'budget.configure', version: (await service.snapshot(owner)).data.version, model: 'controlled', inputPrice: 1000000, outputPrice: 1000000 });
    const state = await service.snapshot(owner);
    const result = await scopedDispatch(service, owner, { op: 'delivery.create', version: state.data.version, requestId: 'repair', goal: 'write fixed file', acceptance: ['file fixed'], tasks: [spec('a', state.data.repositories[0]!.id)], budgetMicros: 1000000, repairEnabled: true, repairRounds: 2, repairBudgetMicros: 200000 });
    const order = result.snapshot.data.orders[0]!;
    await scopedDispatch(service, owner, { op: 'delivery.start', id: order.id, orderVersion: order.version });
    const start = Date.now(); let completed: CollaborationOrder;
    for (;;) { completed = (await service.snapshot(owner)).data.orders[0]!; if (completed.status === 'draft' && completed.tasks[0]!.status === 'ready') break; if (Date.now() - start > 120000) throw new Error(JSON.stringify(completed)); await delay(50); }
    assert.equal(attempts, 2); assert.equal(workspaces[0], workspaces[1]); assert.equal(completed.repair.rounds, 1); assert.equal(completed.diagnoses[0]!.category, 'code');
    const charges = (await service.snapshot(owner)).data.charges;
    assert.ok(charges.some((item) => item.phase === 'repair.diagnosis')); assert.ok(charges.some((item) => item.phase === 'repair.execution#a'));
    assert.ok(charges.every((item) => item.status === 'settled')); assert.ok(completed.repair.spentMicros > 0); assert.equal(existsSync(join(repo.path, 'a.txt')), false);
  } finally { await host.close(); }
});

test('revoking a running member aborts its attempt and preserves the workspace without further paid steps', { timeout: 120000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-revoke-')), repo = repository(root, 'repo'); let workspace = '', paid = 0;
  const model: ModelPort = { name: 'controlled', generate: async () => { paid++; return { text: '{"findings":[]}', usage: { promptTokens: 2, completionTokens: 1, totalTokens: 3 } }; } };
  const host = new DeliveryService(() => repo.path, async () => ({ workspaceRoot: repo.path } as SubagentPortsShape), (override) => ({ model: override ?? model, execute: async (path, sessionId, _prompt, signal) => {
    await (override ?? model).generate({ messages: [], tools: [] }); workspace = path; writeFileSync(join(path, 'saved.txt'), 'preserve'); await delay(30000, undefined, { signal }); return { sessionId, steps: 1, events: [] };
  } }), () => {}, join(root, 'data'));
  try {
    const service = await host.collaboration();
    await scopedDispatch(service, owner, { op: 'repository.add', version: (await service.snapshot(owner)).data.version, name: 'repo', path: repo.path, checks: [{ name: 'check', command: 'node -e "process.exit(0)"', timeoutMs: 30000 }] });
    await scopedDispatch(service, owner, { op: 'budget.configure', version: (await service.snapshot(owner)).data.version, model: 'controlled', inputPrice: 1000000, outputPrice: 1000000 });
    const state = await service.snapshot(owner), repoId = state.data.repositories[0]!.id;
    const invited = await scopedDispatch(service, owner, { op: 'member.invite', version: state.data.version, name: 'developer', role: 'developer', repositoryIds: [repoId] }), actor = (invited.result as { id: string }).id;
    const created = await scopedDispatch(service, actor, { op: 'delivery.create', version: invited.snapshot.data.version, requestId: 'revoke', goal: 'test stop', acceptance: ['stop safely'], tasks: [spec('a', repoId)], budgetMicros: 1000000 }), order = created.snapshot.data.orders[0]!;
    await scopedDispatch(service, actor, { op: 'delivery.start', id: order.id, orderVersion: order.version });
    const started = Date.now(); while (!workspace) { if (Date.now() - started > 60000) throw new Error('Execution did not start'); await delay(50); }
    await scopedDispatch(service, owner, { op: 'member.revoke', version: (await service.snapshot(owner)).data.version, id: actor });
    while ((await service.snapshot(owner)).data.orders[0]!.status === 'running') { if (Date.now() - started > 65000) throw new Error('Revoked execution did not stop'); await delay(50); }
    const stopped = (await service.snapshot(owner)).data.orders[0]!; assert.equal(stopped.status, 'needs_attention'); assert.equal(paid, 1);
    assert.equal(readFileSync(join(workspace, 'saved.txt'), 'utf8'), 'preserve'); assert.equal(existsSync(join(repo.path, 'saved.txt')), false);
    await assert.rejects(scopedDispatch(service, actor, { op: 'delivery.start', id: order.id, orderVersion: stopped.version }), /revoked/);
  } finally { await host.close(); }
});

test('directory write permission is enforced after isolated execution and preserves the source repository', { timeout: 120000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-path-scope-')), repo = repository(root, 'repo');
  const model: ModelPort = { name: 'controlled', generate: async (request) => ({ text: JSON.stringify(request).includes('Classify failure evidence') ? '{}' : JSON.stringify({ findings: [] }), usage: { promptTokens: 2, completionTokens: 1, totalTokens: 3 } }) };
  const host = new DeliveryService(() => repo.path, async () => ({ workspaceRoot: repo.path } as SubagentPortsShape), (override) => ({ model: override ?? model, execute: async (workspace, sessionId) => { writeFileSync(join(workspace, 'outside.txt'), 'denied'); return { sessionId, steps: 1, events: [] }; } }), () => {}, join(root, 'data'));
  try {
    const service = await host.collaboration();
    await scopedDispatch(service, owner, { op: 'repository.add', version: (await service.snapshot(owner)).data.version, name: 'repo', path: repo.path, checks: [{ name: 'noop', command: 'node -e "process.exit(0)"', timeoutMs: 30000 }] });
    await scopedDispatch(service, owner, { op: 'budget.configure', version: (await service.snapshot(owner)).data.version, model: 'controlled', inputPrice: 1000000, outputPrice: 1000000 });
    const state = await service.snapshot(owner), repositoryId = state.data.repositories[0]!.id;
    const invited = await scopedDispatch(service, owner, { op: 'member.invite', version: state.data.version, name: 'scoped developer', role: 'developer', repositoryIds: [repositoryId], directoryPermissions: [{ repositoryId, read: ['allowed'], write: ['allowed'] }] }), actor = (invited.result as { id: string }).id;
    const created = await scopedDispatch(service, actor, { op: 'delivery.create', version: invited.snapshot.data.version, requestId: 'path-scope', goal: 'write only allowed', acceptance: ['scope enforced'], tasks: [spec('a', repositoryId)], budgetMicros: 1000000 }), order = created.snapshot.data.orders[0]!;
    await scopedDispatch(service, actor, { op: 'delivery.start', id: order.id, orderVersion: order.version });
    const start = Date.now(); let finished: CollaborationOrder;
    for (;;) { finished = (await service.snapshot(owner)).data.orders.find((item) => item.id === order.id)!; if (finished.status === 'needs_attention') break; if (Date.now() - start > 90000) throw new Error(JSON.stringify(finished)); await delay(50); }
    assert.equal(finished.tasks[0]!.status, 'failed'); assert.match(finished.tasks[0]!.error ?? '', /Write path denied/);
    assert.equal(existsSync(join(repo.path, 'outside.txt')), false);
  } finally { await host.close(); }
});

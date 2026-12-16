import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { test } from 'vitest';
import { IMPACT_AFFECTED_MATCH, IMPACT_FINDING_CODE, STATUS } from '@attestkern/app-contracts';
import type { ImpactCollaborationView } from '@attestkern/app-contracts';
import { CollaborationStore } from '../src/apps/server/services/collaboration/CollaborationStore.ts';
import { CollaborationAccess } from '../src/apps/server/services/collaboration/CollaborationAccess.ts';
import { CollaborationBudget } from '../src/apps/server/services/collaboration/CollaborationBudget.ts';
import { CollaborationPlans } from '../src/apps/server/services/collaboration/CollaborationPlans.ts';
import { ImpactCollaborationMatcher } from '../src/apps/server/services/impact/ImpactCollaborationMatcher.ts';
import { ImpactCollaborationReader } from '../src/apps/server/services/impact/ImpactCollaborationReader.ts';
import { ImpactDeliveryMatcher } from '../src/apps/server/services/impact/ImpactDeliveryMatcher.ts';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-impact-dep-'));
  const repoA = join(root, 'repoA');
  const repoB = join(root, 'repoB');
  mkdirSync(repoA);
  mkdirSync(repoB);
  const projectId = createHash('sha256').update(process.platform === 'win32' ? repoA.toLowerCase() : repoA).digest('hex').slice(0, 24);
  const store = new CollaborationStore(join(root, 'state.sqlite'));
  const access = new CollaborationAccess(store);
  const budget = new CollaborationBudget(store, access, projectId);
  const plans = new CollaborationPlans(store, access, budget, projectId);
  store.change((state) => {
    state.repositories.push({ id: 'repo-a', projectId, organizationId: 'default-organization', path: repoA, name: '接口仓', target: 'main', checks: [], active: true });
    state.repositories.push({ id: 'repo-b', projectId, organizationId: 'default-organization', path: repoB, name: '前端仓', target: 'main', checks: [], active: true });
    state.projectOrganizations[projectId] = 'default-organization';
    state.organizations[0]!.projectIds.push(projectId);
    state.organizations[0]!.repositoryIds.push('repo-a', 'repo-b');
    state.members[0]!.memberships[0]!.repositoryIds.push('repo-a', 'repo-b');
  });
  const order = plans.create('local-owner', {
    requestId: 'dep-order',
    budgetMicros: 1000000,
    goal: 'cross repo delivery',
    acceptance: ['pass'],
    tasks: [
      { id: 'api', repositoryId: 'repo-a', title: 'api', prompt: 'api', acceptance: ['api works'], dependencies: [], contract: '`packages/contracts/src/RpcMethods.ts`' },
      { id: 'web', repositoryId: 'repo-b', title: 'web', prompt: 'web', acceptance: ['web works'], dependencies: [{ taskId: 'api', kind: 'contract' }], contract: 'web consumer' },
    ],
  }, store.read().version);
  return { root, repoA, repoB, store, order, dbPath: join(root, 'state.sqlite') };
}

test('read-only collaboration reader returns project view without writing or networking', () => {
  const { store, repoA, dbPath } = fixture();
  try {
    const view = ImpactCollaborationReader.read(dbPath, repoA);
    assert.ok(view !== undefined);
    assert.equal(view.repositories.length, 2);
    assert.equal(view.orders.length, 1);
    const before = store.read();
    const again = ImpactCollaborationReader.read(dbPath, repoA);
    assert.ok(again !== undefined);
    assert.deepEqual(store.read(), before);
  } finally {
    store.close();
  }
});

test('collaboration matcher propagates upstream contract change to downstream task', () => {
  const { store, repoA, dbPath } = fixture();
  try {
    const view = ImpactCollaborationReader.read(dbPath, repoA);
    assert.ok(view !== undefined);
    const result = ImpactCollaborationMatcher.match(view, repoA, ['packages/contracts/src/RpcMethods.ts']);
    assert.equal(result.missingRepository, false);
    const downstream = result.affected.find((item) => item.taskId === 'web');
    assert.ok(downstream !== undefined);
    assert.equal(downstream.match, IMPACT_AFFECTED_MATCH.upstreamDependency);
    assert.equal(downstream.dependencyKind, 'contract');
    const finding = ImpactCollaborationMatcher.finding(result);
    assert.ok(finding !== undefined);
    assert.equal(finding.code, IMPACT_FINDING_CODE.crossRepoDependency);
    assert.deepEqual(finding.taskIds?.sort(), ['api', 'web']);
  } finally {
    store.close();
  }
});

test('unrelated repository paths produce no cross-repo matches and missing view is safe', () => {
  const view: ImpactCollaborationView = {
    projectId: 'project',
    organizationId: 'org',
    repositories: [{ id: 'other', name: 'other', path: '/nonexistent/other', active: true }],
    orders: [],
  };
  const unmatched = ImpactCollaborationMatcher.match(view, '/tmp/repo', ['a.ts']);
  assert.equal(unmatched.missingRepository, true);
  assert.equal(unmatched.affected.length, 0);
  const empty = ImpactCollaborationMatcher.match(undefined, '/tmp/repo', ['a.ts']);
  assert.equal(empty.affected.length, 0);
  const db = new DatabaseSync(':memory:');
  db.close();
});

test('delivery matcher maps task outputs overlapping changed paths', async () => {
  const orders = [{
    id: 'order-1',
    tasks: [
      { id: 'a', outputs: ['web/src/a.ts'], status: STATUS.ready, title: 'a', prompt: '', acceptance: [], dependsOn: [], checkNames: [], attempts: [] },
    ],
  }] as unknown as Parameters<typeof ImpactDeliveryMatcher.match>[0];
  const matched = await ImpactDeliveryMatcher.match(orders, ['web/src/a.ts', 'docs/x.md']);
  assert.equal(matched.length, 1);
  assert.equal(matched[0]!.source, 'delivery');
  assert.equal(matched[0]!.match, IMPACT_AFFECTED_MATCH.changedFile);
  assert.deepEqual(matched[0]!.paths, ['web/src/a.ts']);
});

test('delivery matcher matches task artifact and candidate commits within base..head', async () => {
  const range = { inRange: async (commit: string): Promise<boolean> => commit === 'b'.repeat(40) || commit === 'c'.repeat(40) };
  const orders = [
    {
      id: 'order-2',
      candidate: { commit: 'c'.repeat(40) },
      tasks: [
        { id: 'by-artifact', outputs: [], status: STATUS.ready, title: 'a', prompt: '', acceptance: [], dependsOn: [], checkNames: [], attempts: [{ artifact: 'b'.repeat(40) }] },
        { id: 'by-candidate', outputs: [], status: STATUS.ready, title: 'b', prompt: '', acceptance: [], dependsOn: [], checkNames: [], attempts: [] },
      ],
    },
    {
      id: 'order-3',
      tasks: [
        { id: 'unrelated', outputs: [], status: STATUS.ready, title: 'c', prompt: '', acceptance: [], dependsOn: [], checkNames: [], attempts: [{ artifact: 'd'.repeat(40) }] },
      ],
    },
  ] as unknown as Parameters<typeof ImpactDeliveryMatcher.match>[0];
  const matched = await ImpactDeliveryMatcher.match(orders, ['docs/x.md'], range);
  const artifact = matched.find((item) => item.taskId === 'by-artifact');
  assert.ok(artifact !== undefined);
  assert.equal(artifact.match, IMPACT_AFFECTED_MATCH.commitRange);
  assert.equal(artifact.commit, 'b'.repeat(40));
  const candidate = matched.find((item) => item.taskId === 'by-candidate');
  assert.ok(candidate !== undefined);
  assert.equal(candidate.match, IMPACT_AFFECTED_MATCH.commitRange);
  assert.equal(candidate.commit, 'c'.repeat(40));
  assert.equal(matched.some((item) => item.taskId === 'unrelated'), false);
});

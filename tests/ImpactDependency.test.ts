import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { test } from 'vitest';
import { IMPACT_AFFECTED_MATCH, IMPACT_FINDING_CODE, STATUS } from '@attestkern/app-contracts';
import type { ImpactCollaborationTask, ImpactCollaborationView } from '@attestkern/app-contracts';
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
  const { root, store, repoA, dbPath } = fixture();
  try {
    const beforeFiles = readdirSync(root).sort();
    const read = ImpactCollaborationReader.read(dbPath, repoA);
    assert.equal(read.kind, 'ok');
    assert.ok(read.view !== undefined);
    assert.equal(read.view.repositories.length, 2);
    assert.equal(read.view.orders.length, 1);
    const before = store.read();
    const again = ImpactCollaborationReader.read(dbPath, repoA);
    assert.equal(again.kind, 'ok');
    assert.deepEqual(store.read(), before);
    assert.deepEqual(readdirSync(root).sort(), beforeFiles, '只读协作读取不得在源目录创建 wal/shm 等文件');
  } finally {
    store.close();
  }
});

test('collaboration reader distinguishes missing and corrupt databases without side effects', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-impact-dep-bad-'));
  const missing = ImpactCollaborationReader.read(join(root, 'missing.sqlite'), join(root, 'repo'));
  assert.equal(missing.kind, 'missing');
  const bad = join(root, 'bad.sqlite');
  writeFileSync(bad, 'not-a-sqlite');
  const corrupt = ImpactCollaborationReader.read(bad, join(root, 'repo'));
  assert.equal(corrupt.kind, 'corrupt');
  assert.equal(corrupt.view, undefined);
  const db = new DatabaseSync(':memory:');
  db.close();
});

test('collaboration matcher propagates upstream contract change to downstream task and keeps matched paths only', () => {
  const { store, repoA, dbPath } = fixture();
  try {
    const read = ImpactCollaborationReader.read(dbPath, repoA);
    assert.ok(read.view !== undefined);
    const result = ImpactCollaborationMatcher.match(read.view, repoA, ['packages/contracts/src/RpcMethods.ts', 'docs/unrelated.md']);
    assert.equal(result.missingRepository, false);
    const downstream = result.affected.find((item) => item.taskId === 'web');
    assert.ok(downstream !== undefined);
    assert.equal(downstream.match, IMPACT_AFFECTED_MATCH.upstreamDependency);
    assert.equal(downstream.dependencyKind, 'contract');
    assert.deepEqual(downstream.paths, ['packages/contracts/src/RpcMethods.ts']);
    const direct = result.affected.find((item) => item.taskId === 'api');
    assert.ok(direct !== undefined);
    assert.equal(direct.match, IMPACT_AFFECTED_MATCH.changedFile);
    assert.deepEqual(direct.paths, ['packages/contracts/src/RpcMethods.ts']);
    const finding = ImpactCollaborationMatcher.finding(result);
    assert.ok(finding !== undefined);
    assert.equal(finding.code, IMPACT_FINDING_CODE.crossRepoDependency);
    assert.deepEqual(finding.taskIds?.sort(), ['api', 'web']);
  } finally {
    store.close();
  }
});

test('a downstream task inherits all paths regardless of task order and skips disabled repositories', () => {
  const task = (id: string, repositoryId: string, ...parents: string[]): ImpactCollaborationTask => ({
    id, repositoryId, title: id, status: STATUS.ready, contract: 'src/' + id + '.ts',
    dependencies: parents.map((taskId) => ({ taskId, kind: 'contract' })),
  });
  const a = task('a', 'source');
  const b = task('b', 'source');
  const c = task('c', 'target', 'b');
  const d = task('d', 'target', 'a', 'c', 'ignored');
  const ignored = task('ignored', 'disabled', 'b');
  for (const tasks of [[a, b, d, c, ignored], [d, c, b, a, ignored], [a, b, c, d, ignored]]) {
    const view: ImpactCollaborationView = {
      projectId: 'p', organizationId: 'org',
      repositories: [
        { id: 'source', name: 'source', path: '/source', active: true },
        { id: 'target', name: 'target', path: '/target', active: true },
        { id: 'disabled', name: 'disabled', path: '/disabled', active: false },
      ],
      orders: [{ id: 'order', status: 'ready', tasks }],
    };
    const { affected } = ImpactCollaborationMatcher.match(view, '/source', ['src/a.ts', 'src/b.ts', 'src/other.ts']);
    assert.deepEqual(affected.find((item) => item.taskId === 'd')?.paths, ['src/a.ts', 'src/b.ts']);
    assert.equal(affected.some((item) => item.taskId === 'ignored'), false);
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
  const inactive: ImpactCollaborationView = {
    projectId: 'project',
    organizationId: 'org',
    repositories: [{ id: 'repo', name: 'repo', path: '/tmp/repo', active: false }],
    orders: [],
  };
  const skipped = ImpactCollaborationMatcher.match(inactive, '/tmp/repo', ['packages/contracts/src/RpcMethods.ts']);
  assert.equal(skipped.affected.length, 0);
  assert.equal(skipped.missingRepository, false);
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


test('delivery matcher queries each commit at most once per analysis and keeps cache local to the call', async () => {
  const artifact = 'a'.repeat(40);
  const candidate = 'b'.repeat(40);
  const output = 'web/src/a.ts';
  const task = (id: string, attempts: readonly { artifact: string }[] = [], outputs: readonly string[] = []) => ({
    id, outputs, status: STATUS.ready, title: id, prompt: '', acceptance: [], dependsOn: [], checkNames: [], attempts,
  });
  const orders = [{
    id: 'order-dedup',
    candidate: { commit: candidate },
    tasks: [
      task('t1', [{ artifact }]),
      task('t2', [{ artifact }]),
      task('t3', [{ artifact }]),
      task('t4', [{ artifact: candidate }]),
      task('t5', [], [output]),
      task('t6', [{ artifact: 'c'.repeat(40) }]),
    ],
  }] as unknown as Parameters<typeof ImpactDeliveryMatcher.match>[0];
  const calls = new Map<string, number>();
  let outputsMatched = false;
  const range = {
    inRange: async (commit: string): Promise<boolean> => {
      calls.set(commit, (calls.get(commit) ?? 0) + 1);
      if (commit === artifact) return true;
      if (commit === candidate) return !outputsMatched;
      return false;
    },
  };
  const first = await ImpactDeliveryMatcher.match(orders, ['web/src/a.ts'], range);
  assert.equal(first.find((item) => item.taskId === 't1')?.match, IMPACT_AFFECTED_MATCH.commitRange);
  assert.equal(calls.get(artifact), 1, '同一 artifact 被多个任务复用时只应查询一次');
  assert.equal(calls.get(candidate), 1, '同一候选提交被多个任务回退复用时只应查询一次');
  assert.equal(first.some((item) => item.taskId === 't5'), true);

  outputsMatched = true;
  const second = await ImpactDeliveryMatcher.match([{ ...orders[0], tasks: [task('only-commit', [{ artifact: candidate }])] }] as unknown as Parameters<typeof ImpactDeliveryMatcher.match>[0], ['web/src/a.ts'], range);
  assert.equal(second.length, 0, '第二次分析重新查询同一候选提交，并看到它已不在范围内');
  assert.equal(calls.get(candidate), 2, '候选提交缓存不得跨 analyze 调用保留');
});

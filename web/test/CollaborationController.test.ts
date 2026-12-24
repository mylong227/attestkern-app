import assert from 'node:assert/strict';
import { test } from 'vitest';
import { COLLAB_RPC } from '@attestkern/app-contracts';
import { CollaborationController } from '../src/ui/features/collaboration/CollaborationController.ts';
import type { CollaborationReply } from '../../src/types/delivery/CollaborationReply.ts';
import type { CollaborationOrder } from '../../src/types/delivery/CollaborationOrder.ts';

function reply(version = 1): CollaborationReply {
  const order: CollaborationOrder = { jointChecks: [], jointEvidence: [], taskHistory: [], baseCandidates: [], id: 'delivery', projectId: 'project', organizationId: 'organization', requestId: 'request', version, createdBy: 'owner', createdAt: '', updatedAt: '', goal: 'goal', acceptance: ['pass'], tasks: [{ id: 'a', repositoryId: 'repo', title: 'a', prompt: 'a', acceptance: ['pass'], contract: '', dependencies: [], status: 'pending', consumed: {} }], readRepositoryIds: [], references: [], repositories: [], diagnoses: [], concurrency: 1, dependencyPolicy: 'manual', status: 'draft', candidates: [], candidateHistory: [], approvals: [], repair: { enabled: false, rounds: 0, maxRounds: 2, budgetMicros: 0, spentMicros: 0, repeated: 0, lastFailure: '', sources: [] } };
  order.jointChecks = []; order.jointEvidence = [];
  return { snapshot: { repo: '/repo', projectId: 'project', actorId: 'owner', model: 'model', actions: ['*'], snapshots: {}, connections: [], teamUrl: null, data: { schema: 3, version, organizations: [{ id: 'organization', name: 'org', ownerId: 'owner', active: true, createdAt: '', projectIds: ['project'], repositoryIds: [], settings: { currency: 'USD', timeZone: 'Asia/Shanghai', organizationLimitMicros: 1000000, projectLimitMicros: 1000000, projectLimits: {}, authorCannotApprove: true, strictBudget: true, prices: [] } }], projectOrganizations: { project: 'organization' }, webhooks: [], repositories: [], orders: [order], members: [], accounts: [], charges: [], pullRequests: [], audit: [], operations: [], settings: { currency: 'USD', timeZone: 'Asia/Shanghai', organizationLimitMicros: 1000000, projectLimitMicros: 1000000, projectLimits: {}, authorCannotApprove: true, strictBudget: true, prices: [], team: { enabled: false, host: '127.0.0.1', port: 0 } } } } };
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
test('polling preserves unsaved plan and sends the version from when editing began', async () => {
  let latest = reply(), sent: Record<string, unknown> | undefined;
  const c = new CollaborationController(async (method, input) => { if (method !== COLLAB_RPC.snapshot) { sent = input; throw new Error('version conflict'); } return latest; });
  const close = c.mount();
  try {
    await new Promise((done) => setTimeout(done, 0)); c.select('delivery'); c.open('plan'); c.task('a', { prompt: 'unsaved edit' });
    latest = reply(2); await c.refresh(); assert.equal(c.snapshot().tasks[0]!.prompt, 'unsaved edit');
    await c.submit(); assert.equal(sent?.['orderVersion'], 1); assert.equal(c.snapshot().tasks[0]!.prompt, 'unsaved edit'); assert.match(c.snapshot().error!, /version conflict/);
  } finally { close(); }
});
test('late request after unmount cannot restore credentials or previous project data', async () => {
  const request = deferred<CollaborationReply>(); const c = new CollaborationController(() => request.promise), close = c.mount();
  c.open('github'); c.draft('token', 'private'); close(); request.resolve(reply()); await request.promise; await Promise.resolve();
  assert.equal(c.snapshot().snapshot, null); assert.deepEqual(c.snapshot().draft, {});
});
test('late inspection from the previous selection does not appear in the next delivery', async () => {
  const inspected = deferred<CollaborationReply>(); const c = new CollaborationController((method) => method === COLLAB_RPC.snapshot ? Promise.resolve(reply()) : inspected.promise), close = c.mount();
  try {
    await new Promise((done) => setTimeout(done, 0)); c.select('delivery'); const task = c.action(COLLAB_RPC.order.inspect, { taskId: 'a' }); c.select('other'); inspected.resolve({ ...reply(2), result: { private: 'previous evidence' } }); await task;
    assert.equal(c.snapshot().selectedId, 'other'); assert.equal(c.snapshot().result, null);
  } finally { close(); }
});

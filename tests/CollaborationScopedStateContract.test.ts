import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { COLLAB_OP, NOTIFY, STATUS } from '@attestkern/app-contracts';
import { DeliveryOrderState } from '../src/apps/server/services/delivery/DeliveryOrderState.ts';
import { SqliteDeliveryRepository } from '../src/apps/server/services/delivery/SqliteDeliveryRepository.ts';
import { StorageRuntime } from '../src/apps/server/storage/StorageRuntime.ts';
import { CollaborationCommandValidator } from '../packages/contracts/src/collaboration/CollaborationCommandValidator.ts';
import { CollaborationRpcMethods } from '../packages/contracts/src/collaboration/CollaborationRpcMethods.ts';
import { CollaborationInput } from '../src/apps/server/services/collaboration/CollaborationInput.ts';
import { READ_ONLY_RPC_METHODS } from '../src/apps/server/core/RpcAccessPolicy.ts';
import { RPC } from '@attestkern/app-contracts';
import type { DeliveryOrder } from '../src/types/delivery/DeliveryOrder.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

function order(id: string, requestId: string): DeliveryOrder {
  const now = '2026-12-18T00:00:00.000Z';
  return {
    id, repo: '/repo', base: 'a'.repeat(40), createdAt: now, requestId, title: 'title', goal: 'goal',
    acceptance: ['accept'], checks: [{ name: 'unit', command: 'echo ok', timeoutMs: 120000 }], concurrency: 1, planVersion: 1, version: 1, updatedAt: now,
    status: STATUS.draft, tasks: [{ id: 'a', title: 'a', prompt: 'do', acceptance: ['ok'], dependsOn: [], checkNames: [], status: STATUS.pending, attempts: [] }],
    plans: [], candidateHistory: [],
  };
}

test('delivery order state matrix rejects skipping lifecycle and freezes accepted evidence', () => {
  const orderState = order('o1', 'r1');
  assert.throws(() => DeliveryOrderState.applyChange(orderState, (draft) => { draft.tasks[0]!.status = STATUS.ready; }), /非法任务状态迁移/);
  assert.equal(orderState.tasks[0]!.status, STATUS.pending);

  orderState.status = STATUS.awaitingAcceptance;
  orderState.candidate = { id: 'c1', workspace: '/w', branch: 'b', commit: 'c'.repeat(40), evidence: [], findings: [], status: 'awaiting_acceptance' };
  // awaitingAcceptance is not terminal: a rejected candidate may return to execution.
  const restarted = DeliveryOrderState.applyChange(structuredClone(orderState), (draft) => { draft.status = STATUS.running; });
  assert.equal(restarted.status, STATUS.running);
  assert.equal(orderState.status, STATUS.awaitingAcceptance);
  const fresh = order('o2', 'r2');
  assert.throws(() => DeliveryOrderState.applyChange(fresh, (draft) => { draft.status = STATUS.accepted; draft.acceptedCommit = 'c'.repeat(40); }), /非法交付单状态迁移/);
  assert.equal(fresh.status, STATUS.draft);
  assert.throws(() => DeliveryOrderState.applyChange(orderState, (draft) => {
    draft.status = STATUS.accepted; draft.acceptedCommit = 'd'.repeat(40); draft.candidate!.status = STATUS.accepted;
  }), /已评审候选提交/);
  assert.throws(() => DeliveryOrderState.applyChange(orderState, (draft) => {
    draft.status = STATUS.accepted; draft.acceptedCommit = draft.candidate!.commit;
  }), /冻结当前候选/);
  const accepted = DeliveryOrderState.applyChange(orderState, (draft) => {
    draft.status = STATUS.accepted; draft.acceptedCommit = draft.candidate!.commit; draft.candidate!.status = STATUS.accepted;
  });
  assert.equal(accepted.status, STATUS.accepted);
  assert.throws(() => DeliveryOrderState.applyChange(accepted, (draft) => { draft.title = 'rewritten history'; }), /已验收交付单不可修改/);
  assert.throws(() => DeliveryOrderState.applyChange(accepted, (draft) => { draft.acceptedCommit = 'd'.repeat(40); }), /已验收交付单不可修改/);
  const archived = DeliveryOrderState.applyChange(accepted, (draft) => { draft.status = STATUS.archived; draft.workspacesDiscarded = true; });
  assert.equal(archived.status, STATUS.archived);
  assert.throws(() => DeliveryOrderState.applyChange(archived, (draft) => { draft.workspacesDiscarded = false; }), /已归档交付单不可修改/);
});

test('collaboration scoped commands reject unknown fields and legacy op smuggling', () => {
  assert.equal(CollaborationRpcMethods.find('collaboration.order.start')?.op, COLLAB_OP.delivery.start);
  assert.equal(CollaborationRpcMethods.readOnly().includes('collaboration.order.start'), false);
  assert.equal(CollaborationRpcMethods.readOnly().includes('collaboration.snapshot'), false, 'snapshot persists refresh receipts and cannot be exposed to read-only instances');
  assert.equal(CollaborationRpcMethods.readOnly().includes('collaboration.pr.sync'), false, 'PR sync writes remote check state and cannot be exposed to read-only instances');
  assert.equal(READ_ONLY_RPC_METHODS.has(RPC.collaboration.snapshot), false);
  assert.equal(READ_ONLY_RPC_METHODS.has(RPC.collaboration.pr.sync), false);
  const valid = CollaborationCommandValidator.scoped('collaboration.order.start', { id: 'o1', orderVersion: 1 });
  assert.equal(valid.op, COLLAB_OP.delivery.start);
  assert.throws(() => CollaborationCommandValidator.scoped('collaboration.order.start', { id: 'o1', orderVersion: 1, unexpected: true }), /Invalid collaboration command/);
  assert.throws(() => CollaborationCommandValidator.scoped('collaboration.order.start', { id: 'o1', orderVersion: 1, op: 'delivery.accept' }), /not allowed/);
  assert.throws(() => CollaborationCommandValidator.scoped('collaboration.repository.add', { name: 'r', path: '/repo', checks: [] }), /Invalid collaboration command/);
  assert.throws(() => CollaborationInput.scoped('collaboration.budget.estimate', { model: 'm', inputTokens: -1 }), /Invalid collaboration command/);
  assert.equal(CollaborationInput.scoped('collaboration.budget.estimate', { model: 'm', inputTokens: 1 }).op, COLLAB_OP.budget.estimate);
});

test('SQLite delivery commands replay idempotent, version-checked mutations and publish scoped outbox events', () => {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-w8-outbox-'));
  const storage = StorageRuntime.open({ home });
  try {
    const root = join(home, 'project');
    const first = new SqliteDeliveryRepository(storage.database, storage.metadata, root, join(home, 'deliveries', 'one'), root);
    const second = new SqliteDeliveryRepository(storage.database, storage.metadata, root, join(home, 'deliveries', 'two'), root);
    const events: Array<{ event: string; params: Record<string, unknown> }> = [];
    first.bindNotifier((event, params) => { events.push({ event, params }); });
    second.bindNotifier((event, params) => { events.push({ event, params }); });
    first.add(order('o1', 'r1'));
    second.add(order('o1', 'r1'));
    assert.equal(first.list().length, 1);
    assert.equal(second.list().length, 1);
    assert.equal(events.length, 2);
    assert.equal(events[0]!.event, NOTIFY.delivery.changed);
    assert.deepEqual(Object.keys(events[0]!.params).sort(), ['orderId', 'outboxSeq', 'repo', 'sequence']);
    assert.equal(events[0]!.params['orderId'], 'o1');

    const committed = first.commandChange('o1', (current) => { current.title = 'once'; }, { expectedVersion: 1, idempotencyKey: 'rename-1', intent: { title: 'once' } });
    assert.equal(committed.version, 2);
    const replay = first.commandChange('o1', () => { throw new Error('must not rerun'); }, { expectedVersion: 1, idempotencyKey: 'rename-1', intent: { title: 'once' } });
    assert.equal(replay.version, 2);
    assert.equal(replay.title, 'once');
    assert.throws(() => first.commandChange('o1', () => {}, { expectedVersion: 1, idempotencyKey: 'rename-1', intent: { title: 'other' } }), /幂等键已用于不同/);
    assert.throws(() => first.commandChange('o1', () => {}, { expectedVersion: 1 }), /版本已变化/);
    assert.equal(first.sequence(), 2);

    let failDelivery = true;
    first.bindNotifier((event, params) => {
      if (failDelivery) throw new Error('transport unavailable');
      events.push({ event, params });
    });
    first.commandChange('o1', (current) => { current.title = 'pending publish'; }, { expectedVersion: 2 });
    const pending = storage.database.get<{ attempts: number }>("SELECT attempts FROM outbox WHERE event_type='delivery.order.changed' AND published_at IS NULL");
    assert.equal(Number(pending?.attempts), 1);
    failDelivery = false;
    first.recover();
    assert.equal(storage.database.get("SELECT seq FROM outbox WHERE event_type='delivery.order.changed' AND published_at IS NULL"), undefined);
    assert.equal(storage.database.get<{ count: number }>("SELECT COUNT(*) AS count FROM outbox WHERE aggregate_type='delivery'")?.count, 4);
    first.close(); second.close();
  } finally {
    storage.close();
    rmRfSync(home);
  }
});

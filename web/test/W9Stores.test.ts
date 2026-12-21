// W9 领域 store 与 SSE 接线判据（真 store，无网络/无 React 渲染）。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ConnectionStore } from '../src/ui/stores/ConnectionStore.ts';
import { ApprovalStore, QuestionStore } from '../src/ui/stores/ApprovalStore.ts';
import { SessionsStore } from '../src/ui/stores/SessionsStore.ts';
import { ComposerStore } from '../src/ui/stores/ComposerStore.ts';
import { StorePublisher } from '../src/ui/stores/StorePublisher.ts';
import { ChatQueueController } from '../src/ui/controllers/ChatQueueController.ts';
import type { SessionEntry } from '../src/ui/Shared.ts';

test('StorePublisher：仅引用变化时发布，退订后不再收到通知', () => {
  const publisher = new StorePublisher({ count: 0 });
  let notifications = 0;
  const unsubscribe = publisher.subscribe(() => { notifications += 1; });
  const initial = publisher.getSnapshot();
  publisher.publish(initial);
  assert.equal(notifications, 0);
  const next = { count: 1 };
  publisher.publish(next);
  assert.equal(notifications, 1);
  assert.equal(publisher.getSnapshot(), next);
  unsubscribe();
  publisher.publish({ count: 2 });
  assert.equal(notifications, 1);
});

test('ConnectionStore：open → interrupted（dropped）→ closed → reconnecting； consumed dropped 只报告一次', () => {
  const store = new ConnectionStore();
  const seen: string[] = [];
  store.subscribe(() => seen.push(store.getSnapshot().streamState));
  assert.deepEqual(store.getSnapshot(), { connected: false, streamState: 'connecting', dropped: false, reconnects: 0 });
  assert.equal(store.opened(), false);
  assert.equal(store.opened(), false, '重放 open 不伪报断线');
  store.interrupted();
  assert.equal(store.getSnapshot().connected, true);
  assert.equal(store.getSnapshot().streamState, 'connecting');
  assert.equal(store.getSnapshot().dropped, true);
  store.closed();
  assert.equal(store.getSnapshot().connected, false);
  assert.equal(store.getSnapshot().streamState, 'closed');
  assert.equal(store.opened(), true, '恢复连接报告曾断线供组合根 resync');
  store.reconnecting();
  assert.equal(store.getSnapshot().reconnects, 1);
  store.opened();
  assert.deepEqual(seen, ['open', 'connecting', 'closed', 'open', 'connecting', 'open']);
});

test('ApprovalStore：单槽占用不覆盖、失败保留可重试、成功后释放并只清同一请求', () => {
  const store = new ApprovalStore();
  const changes: number[] = [];
  store.subscribe(() => changes.push(store.getSnapshot().queued));
  const first = { requestId: 'r1', toolName: 'write_file' };
  const second = { requestId: 'r2', toolName: 'bash' };
  assert.equal(store.arrive(first), false);
  assert.equal(store.getSnapshot().current, first);
  assert.equal(store.arrive(second), true);
  assert.equal(store.getSnapshot().current, first, '后到卡片不能顶掉正在显示的审批');
  assert.equal(store.getSnapshot().queued, 1);
  assert.equal(store.restore(second), undefined);
  assert.equal(store.getSnapshot().current, first, '重连恢复不覆盖现有卡片');
  assert.equal(store.beginSubmit('r1'), true);
  assert.equal(store.beginSubmit('r1'), false, '提交进行中双击不重复发 RPC');
  store.submitFailed();
  assert.equal(store.getSnapshot().current, first, '失败保留卡片');
  assert.equal(store.getSnapshot().submitting, null, '失败后可重试');
  assert.equal(store.beginSubmit('r2'), false, '非当前卡不可提交');
  assert.equal(store.beginSubmit('r1'), true);
  assert.equal(store.settled('r3'), false);
  assert.equal(store.settled('r1'), true);
  assert.deepEqual(store.getSnapshot(), { current: null, queued: 0, submitting: null });
  assert.ok(changes.length >= 6, '每次状态变化均通知订阅者');
});

test('QuestionStore：到期只收自己的请求；恢复填空槽，不覆盖已占用槽', () => {
  const store = new QuestionStore();
  const q1 = { requestId: 'q1', questions: [] };
  const q2 = { requestId: 'q2', questions: [] };
  assert.equal(store.expire('missing'), false);
  store.restore(q1);
  assert.equal(store.getSnapshot().current, q1);
  store.restore(q2);
  assert.equal(store.getSnapshot().current, q1, '重连恢复不得覆盖当前卡');
  assert.equal(store.expire('q2'), false);
  assert.equal(store.expire('q1'), true);
  assert.equal(store.getSnapshot().current, null);
  assert.equal(store.arrive(q2), false);
  assert.equal(store.beginSubmit('q2'), true);
  assert.equal(store.beginSubmit('q2'), false);
  store.submitFailed();
  assert.equal(store.getSnapshot().current, q2);
  assert.equal(store.settled('q2'), true);
  assert.equal(store.getSnapshot().current, null);
});

test('SessionsStore：合并保留归档、删除先摘行、置顶乐观更新与回滚、工作区代数只增', () => {
  const initial: SessionEntry[] = [
    { id: 'a', label: 'A', archived: true, pinned: false },
    { id: 'b', label: 'B', pinned: true },
  ];
  const store = new SessionsStore({ sessions: initial, workspaceEpoch: 0 });
  let notifications = 0;
  store.subscribe(() => { notifications += 1; });
  store.useMergeReducer((prev, fromDisk) => [...prev.filter((row) => row.archived === true && !fromDisk.some((fresh) => fresh.id === row.id)), ...fromDisk]);
  const disk: SessionEntry[] = [{ id: 'c', label: 'C', pinned: false }];
  const merged = store.mergeDisk(store.getSnapshot().sessions, disk);
  assert.deepEqual(merged.map((row) => row.id), ['a', 'c']);
  assert.equal(store.getSnapshot().sessions, merged, '镜像与 store 是同一数组引用');
  assert.equal(notifications, 1);
  const pinned = store.patch('c', { pinned: true });
  assert.deepEqual(pinned.find((row) => row.id === 'c')?.pinned, true);
  const rollback = store.replace(disk);
  assert.deepEqual(rollback.find((row) => row.id === 'c')?.pinned, false, '回滚以点击前快照为准');
  assert.deepEqual(store.remove('a').map((row) => row.id), ['c']);
  store.replace([{ id: 'old', label: 'old' }]);
  store.mergeDisk(store.getSnapshot().sessions, []);
  assert.deepEqual(store.getSnapshot().sessions, [], '切项目后旧项目非归档行必须消失');
  assert.equal(store.advanceFrom(undefined), 1, '旧测试 host 无 workspaceEpoch 时按 0 前进且不回退 store 代数');
  assert.equal(store.getSnapshot().workspaceEpoch, 1);
  assert.equal(store.advanceFrom(5), 6);
  assert.equal(store.getSnapshot().workspaceEpoch, 6);
  store.reorder([{ id: 'x', label: 'X' }, { id: 'y', label: 'Y' }]);
  assert.deepEqual(store.getSnapshot().sessions.map((row) => row.id), ['x', 'y']);
});

test('ComposerStore：FIFO 可见性按会话/草稿代隔离、暂停与清空规则由 store 保证', () => {
  const store = new ComposerStore();
  const a = store.enqueue({ prompt: 'A1', images: [], files: [], threadId: 'tA' });
  const b = store.enqueue({ prompt: 'B1', images: [], files: [], threadId: 'tB' });
  const draft = store.enqueue({ prompt: 'draft', images: [], files: [], threadId: null, draftEpoch: 3 });
  assert.deepEqual(store.forThread('tA').map((item) => item.prompt), ['A1']);
  assert.deepEqual(store.forThread(null, 3).map((item) => item.prompt), ['draft']);
  store.pause();
  assert.equal(store.getSnapshot().paused, true);
  assert.equal(store.remove('missing'), false);
  store.remove(a.id);
  assert.equal(store.getSnapshot().paused, true, '队列仍非空，暂停保持');
  assert.equal(store.promote(draft.id), true);
  assert.deepEqual(store.all()[0]?.prompt, 'draft');
  assert.equal(store.takeNext('tB')?.id, b.id);
  assert.equal(store.takeNext('tB'), null);
  assert.equal(store.clear(null, 3), 1);
  assert.equal(store.size(), 0);
  assert.equal(store.getSnapshot().paused, false, '队列清空后暂停态自动复位');
  store.enqueue({ prompt: 'later', images: [], files: [], threadId: null, draftEpoch: 4 });
  store.bindDraft(4, 't-new');
  assert.deepEqual(store.forThread('t-new').map((item) => item.prompt), ['later']);
  assert.equal(store.getSnapshot(), store.getSnapshot(), '稳定快照引用');
});

test('ChatQueueController：队列真相已迁到 ComposerStore，既有同步镜像/暂停/续发行为不变', () => {
  const state: Record<string, unknown> = { chatMode: 'queue', queuedMessages: [], queuePaused: false };
  const patches: Record<string, unknown>[] = [];
  const sent: string[] = [];
  let busy = false;
  const host = {
    patch: (input: unknown) => {
      const next = typeof input === 'function' ? (input as (s: Record<string, unknown>) => Record<string, unknown>)(state) : input;
      Object.assign(state, next);
      patches.push(next as Record<string, unknown>);
    },
    getState: () => state,
  } as unknown as import('../src/ui/controllers/AppController.ts').AppHost;
  const controller = new ChatQueueController({
    host,
    api: { updateConfig: async () => ({ ok: true, autoApprove: false }) },
    toast: () => {},
    isBusy: () => busy,
    viewEpoch: () => 1,
    threadId: () => 't1',
    sendQueued: (message) => { sent.push(message.prompt); },
  });
  controller.enqueue('first', [], [], false);
  assert.equal(controller.messagesForThread('t1').length, 1);
  assert.deepEqual(state.queuedMessages, controller.getSnapshot().items);
  assert.equal(controller.getSnapshot().items.length, 1);
  busy = true;
  controller.drain();
  assert.deepEqual(sent, []);
  controller.pauseIfPending('t1');
  assert.equal(state.queuePaused, true);
  assert.equal(controller.getSnapshot().paused, true);
  busy = false;
  controller.drain();
  assert.deepEqual(sent, [], '暂停时不自动续发');
  controller.resume();
  assert.deepEqual(sent, ['first']);
  assert.equal(controller.messagesForThread('t1').length, 0);
  assert.deepEqual(state.queuedMessages, []);
  controller.enqueue('second', [], [], false);
  controller.action('clear');
  assert.equal(controller.messagesForThread('t1').length, 0);
});

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { TaskCenterController } from '../src/ui/features/delivery/TaskCenterController.ts';
import type { DeliveryApi } from '../src/core/api/DeliveryApi.ts';
import type { DeliveryOrder } from '../../src/types/delivery/DeliveryOrder.ts';
import type { DeliverySnapshot } from '../../src/types/delivery/DeliverySnapshot.ts';

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
function order(id: string, version = 1): DeliveryOrder { return { id, repo: '/repo', base: 'a'.repeat(40), requestId: id, createdAt: '', updatedAt: '', title: id, goal: id, acceptance: [], checks: [], concurrency: 2, planVersion: version, version, status: 'draft', tasks: [], plans: [] }; }
function snapshot(repo = '/repo'): DeliverySnapshot { return { repo, sequence: 1, orders: [], active: 0 }; }
function apiOf(overrides: object = {}): DeliveryApi { return { subscribe: () => () => {}, list: async () => snapshot(), get: async (_repo: string, id: string) => order(id), ...overrides } as unknown as DeliveryApi; }

test('late order A response cannot overwrite newly selected order B', async () => {
  const a = deferred<DeliveryOrder>(); const controller = new TaskCenterController(apiOf({ get: (_repo: string, id: string) => id === 'a' ? a.promise : Promise.resolve(order('b')) })); const unmount = controller.mount();
  try { await controller.refresh(); const first = controller.select('a'); await controller.select('b'); a.resolve(order('a')); await first; assert.equal(controller.snapshot().order?.id, 'b'); } finally { unmount(); }
});

test('background refresh preserves edited plan and its original base version', async () => {
  let latest = order('a'); let sentVersion: number | undefined;
  const controller = new TaskCenterController(apiOf({ get: async () => latest, plan: async (_repo: string, _id: string, _tasks: unknown, version: number) => { sentVersion = version; throw new Error('计划已变化'); } })); const unmount = controller.mount();
  try { await controller.refresh(); await controller.select('a'); controller.addTask(); const draft = controller.snapshot().planDraft; latest = order('a', 2); await controller.refresh(); assert.equal(controller.snapshot().planDraft, draft); assert.equal(controller.snapshot().planBaseVersion, 1); await controller.savePlan(); assert.equal(sentVersion, 1); assert.match(controller.snapshot().error!, /计划已变化/); } finally { unmount(); }
});

test('late stop result for order A cannot replace order B', async () => {
  const stopped = deferred<DeliveryOrder>(); const controller = new TaskCenterController(apiOf({ stop: () => stopped.promise })); const unmount = controller.mount();
  try { await controller.refresh(); await controller.select('a'); const stopping = controller.stop(); await controller.select('b'); stopped.resolve(order('a', 2)); await stopping; assert.equal(controller.snapshot().order?.id, 'b'); } finally { unmount(); }
});

test('workspace change clears previous project selection and detached responses', async () => {
  let repo = '/repo'; const controller = new TaskCenterController(apiOf({ list: async () => snapshot(repo) })); const unmount = controller.mount();
  try { await controller.refresh(); await controller.select('a'); repo = '/other'; await controller.refresh(); assert.equal(controller.snapshot().snapshot?.repo, '/other'); assert.equal(controller.snapshot().order, null); } finally { unmount(); }
});


test('remote HTTP context without randomUUID can create and edit a task draft', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis.crypto, 'randomUUID');
  Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: undefined });
  const controller = new TaskCenterController(apiOf()); const unmount = controller.mount();
  try { await controller.refresh(); controller.addTask(); assert.match(controller.plannedTasks()[0]!.id, /^task_[a-f0-9]+$/); controller.draft({ goal: 'goal' }); }
  finally { unmount(); if (descriptor !== undefined) Object.defineProperty(globalThis.crypto, 'randomUUID', descriptor); else Reflect.deleteProperty(globalThis.crypto, 'randomUUID'); }
});

test('AI plan generation confirms the edited delivery criteria before requesting tasks', async () => {
  let latest = order('a'); const calls: string[] = [];
  const controller = new TaskCenterController(apiOf({ get: async () => latest,
    plan: async (_repo: string, id: string, tasks: DeliveryOrder['tasks'], _version: number, acceptance: string[]) => { calls.push('save'); latest = { ...latest, id, acceptance, tasks, version: latest.version + 1 }; return latest; },
    propose: async () => { calls.push('propose'); assert.deepEqual(latest.acceptance, ['edited criterion']); return { ...latest, version: latest.version + 1 }; },
  })); const unmount = controller.mount();
  try { await controller.refresh(); await controller.select('a'); controller.criteriaDraft('edited criterion'); await controller.propose(); assert.deepEqual(calls, ['save', 'propose']); assert.equal(controller.snapshot().criteriaDraft, 'edited criterion'); assert.equal(controller.snapshot().planDirty, false); } finally { unmount(); }
});

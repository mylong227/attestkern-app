import assert from 'node:assert/strict';
import { test } from 'vitest';
import { DeliveryAttentionService } from '../src/ui/features/delivery/DeliveryAttentionService.ts';
import type { DeliveryApi } from '../src/core/api/DeliveryApi.ts';
import type { ControlApi } from '../src/core/api/ControlApi.ts';

test('delivery attention filters another project session and rechecks ownership before answering', async () => {
  let active = true; let responses = 0;
  const delivery = { list: async () => ({ sessionBindings: active ? [{ orderId: 'order', taskId: 'a', attemptId: 'run', sessionId: 'owned', title: 'owned task' }] : [] }) } as unknown as DeliveryApi;
  const control = { pendingApprovals: async () => [{ requestId: 'foreign-approval', threadId: 'foreign' }], pendingQuestions: async () => [{ requestId: 'question', threadId: 'owned', questions: [] }, { requestId: 'foreign-question', threadId: 'foreign', questions: [] }], respondQuestion: async () => { responses++; return { ok: true }; } } as unknown as ControlApi;
  const service = new DeliveryAttentionService(delivery, control); const pending = await service.load('repo'); assert.equal(pending.approvals.length, 0); assert.deepEqual(pending.questions.map((question) => question.requestId), ['question']);
  active = false; await assert.rejects(service.answer('repo', 'question', []), /不属于/); assert.equal(responses, 0);
});

test('a rejected answer remains an error instead of closing the request in the delivery UI', async () => {
  const delivery = { list: async () => ({ sessionBindings: [{ sessionId: 'owned' }] }) } as unknown as DeliveryApi;
  const control = { pendingApprovals: async () => [], pendingQuestions: async () => [{ requestId: 'question', threadId: 'owned', questions: [] }], respondQuestion: async () => ({ ok: false, error: 'invalid answer' }) } as unknown as ControlApi;
  await assert.rejects(new DeliveryAttentionService(delivery, control).answer('repo', 'question', []), /invalid answer/);
});

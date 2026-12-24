import assert from 'node:assert/strict';
import { test } from 'vitest';
import { COLLAB_RPC } from '@attestkern/app-contracts';
import { CollaborationController } from '../src/ui/features/collaboration/CollaborationController.ts';
import { CollaborationTransport } from '../src/ui/features/collaboration/CollaborationTransport.ts';
import { DeliveryApi } from '../src/core/api/DeliveryApi.ts';
import type { ApiTransport } from '../src/core/api/RpcTransport.ts';
import type { CollaborationReply } from '../../src/types/delivery/CollaborationReply.ts';

test('member transport sends scoped method plus params and rejects an aggregate-style response', async () => {
  const original = globalThis.fetch;
  const calls: { url: string; body: Record<string, unknown>; credentials?: string }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown>, credentials: init?.credentials });
    return new Response(JSON.stringify({ snapshot: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    const reply = await new CollaborationTransport('private-member-token').call(COLLAB_RPC.order.start, { id: 'order', orderVersion: 1 });
    assert.ok(reply.snapshot);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, '/api');
    assert.deepEqual(calls[0]!.body, { method: COLLAB_RPC.order.start, params: { id: 'order', orderVersion: 1 } });
    assert.equal(Object.prototype.hasOwnProperty.call(calls[0]!.body, 'op'), false);
    assert.equal(calls[0]!.credentials, 'omit');
  } finally {
    globalThis.fetch = original;
  }
});

test('web DeliveryApi routes scoped methods directly with typed params and no legacy aggregate method', async () => {
  const calls: { method: string; params: unknown }[] = [];
  const rpc = (async (method: string, params: unknown): Promise<unknown> => {
    calls.push({ method, params });
    return { snapshot: { data: { version: 1 }, snapshots: {}, repo: 'repo' } };
  }) as ApiTransport;
  const api = new DeliveryApi(rpc);
  await api.collaboration(COLLAB_RPC.order.start, { id: 'order', orderVersion: 1 }, 'repo');
  await api.collaboration(COLLAB_RPC.snapshot, {});
  assert.deepEqual(calls, [
    { method: 'collaboration.order.start', params: { id: 'order', orderVersion: 1, repo: 'repo' } },
    { method: 'collaboration.snapshot', params: {} },
  ]);
});

test('controller maps semantic UI intent to its scoped method before transport', async () => {
  const methods: string[] = [];
  const c = new CollaborationController(async (method) => {
    methods.push(method);
    return { snapshot: { data: { version: 1, orders: [] }, snapshots: {}, repo: '/repo' }, result: null } as unknown as CollaborationReply;
  });
  await c.action(COLLAB_RPC.order.inspect, { taskId: 'a' });
  assert.deepEqual(methods, [COLLAB_RPC.order.inspect]);
});

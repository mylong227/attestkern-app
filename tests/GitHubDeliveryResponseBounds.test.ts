import assert from 'node:assert/strict';
import { test } from 'vitest';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { GitHubDeliveryClient } from '../src/apps/server/services/collaboration/GitHubDeliveryClient.ts';

const MAX_BYTES = 4_000_000;
const encoder = new TextEncoder();

function clientOf(make: () => Response): GitHubDeliveryClient {
  return new GitHubDeliveryClient(async () => make());
}

function tooLarge(error: unknown, marker = ''): boolean {
  assert.ok(error instanceof AppError);
  if (!(error instanceof AppError)) return false;
  assert.equal(error.appCode, 'internal');
  assert.equal(error.effect, 'none');
  assert.equal(error.retryable, false);
  assert.equal(error.message, 'GitHub response too large');
  if (marker !== '') assert.equal(error.message.includes(marker), false);
  return true;
}

test('GitHub responses enforce the limit in UTF-8 bytes and accept valid JSON at or below it', async () => {
  const marker = 'response-secret-marker';
  const multibyte = JSON.stringify({ message: '中'.repeat(1_500_000), secret: marker });
  assert.ok(multibyte.length < MAX_BYTES, 'code units alone are under the old cap');
  assert.ok(encoder.encode(multibyte).byteLength > MAX_BYTES);
  const oversized = clientOf(() => new Response(multibyte, { status: 200 }));
  try {
    await assert.rejects(oversized.call('private-token', '/repos/test/repo'), (error: unknown) => tooLarge(error, marker));
  } finally {
    oversized.close();
  }

  const nearlyFull = JSON.stringify({ message: 'a'.repeat(1_500_000) });
  assert.ok(encoder.encode(nearlyFull).byteLength < MAX_BYTES);
  const accepted = clientOf(() => new Response(nearlyFull, { status: 200 }));
  try {
    const value = await accepted.call('private-token', '/repos/test/repo') as { message: string };
    assert.equal(value.message.length, 1_500_000);
  } finally {
    accepted.close();
  }
  const exact = `{"value":"${'a'.repeat(MAX_BYTES - 12)}"}`;
  assert.equal(encoder.encode(exact).byteLength, MAX_BYTES);
  const boundary = clientOf(() => new Response(exact, { status: 200 }));
  try {
    const value = await boundary.call('private-token', '/repos/test/repo') as { value: string };
    assert.equal(value.value.length, MAX_BYTES - 12);
  } finally {
    boundary.close();
  }
});

test('a chunked response crossing budget stops without letting a failed cancel replace the fixed size error', async () => {
  let cancelled = 0;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(MAX_BYTES).fill(0x61));
      controller.enqueue(new Uint8Array(1).fill(0x62));
    },
    cancel() {
      cancelled += 1;
      return Promise.reject(new Error('cancel failed'));
    },
  });
  const client = clientOf(() => new Response(stream, { status: 200 }));
  try {
    await assert.rejects(client.call('private-token', '/repos/test/repo'), (error: unknown) => tooLarge(error));
    assert.equal(cancelled, 1, 'the reader cancels once on budget overflow');
  } finally {
    client.close();
  }
});

test('declared overlarge content is rejected without reading its body and existing response errors stay bounded', async () => {
  let pulled = 0;
  let cancelled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(16).fill(0x61));
    },
    cancel() { cancelled += 1; },
  });
  const declaredResponse = new Response(stream, {
    status: 200, headers: { 'content-length': String(MAX_BYTES + 1) },
  });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  const prefetched = pulled;
  const declared = clientOf(() => declaredResponse);
  try {
    await assert.rejects(declared.call('private-token', '/repos/test/repo'), (error: unknown) => tooLarge(error));
    assert.equal(cancelled, 1);
    assert.equal(pulled, prefetched, 'the client never pulls the oversized body for decoding');
  } finally {
    declared.close();
  }

  const marker = 'bad-upstream-body-marker';
  const malformed = clientOf(() => new Response(`{"secret":"${marker}"`, { status: 200 }));
  try {
    await assert.rejects(malformed.call('private-token', '/repos/test/repo'), (error: unknown) => {
      assert.ok(error instanceof AppError);
      if (!(error instanceof AppError)) return false;
      assert.equal(error.message, 'Invalid GitHub JSON response');
      assert.equal(error.message.includes(marker), false);
      return true;
    });
  } finally {
    malformed.close();
  }
  const empty = clientOf(() => new Response('', { status: 200 }));
  try {
    assert.deepEqual(await empty.call('private-token', '/repos/test/repo'), {});
  } finally {
    empty.close();
  }
});

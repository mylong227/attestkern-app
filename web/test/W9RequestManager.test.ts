// W9 传输请求策略判据：取消/超时/幂等读重试与关联 ID 复用。零网络，全部经注入传输。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { HEADER } from '@attestkern/app-contracts';
import { RequestManager, type HttpTransport } from '../src/core/RequestManager.ts';
import { RequestPolicy } from '../src/core/transport/RequestPolicy.ts';
import { RpcError } from '../src/core/RpcError.ts';
import { ApiClient } from '../src/core/ApiClient.ts';

const init = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
const jsonResponse = (result: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status, headers });

test('读请求网络失败按退避重试，复用 requestId 与同一 trace-id', async () => {
  const sent: { requestId: string | undefined; trace: string | undefined }[] = [];
  const transport: HttpTransport = {
    async send(_url, request) {
      sent.push({ requestId: request.headers[HEADER.requestId], trace: request.headers[HEADER.traceparent] });
      if (sent.length < 3) throw new TypeError('fetch failed');
      return jsonResponse({ ok: true }, 200, { [HEADER.traceId]: 'a'.repeat(32) });
    },
  };
  let ids = 0;
  const manager = new RequestManager(() => `req-${(ids += 1)}`, () => {}, transport);
  const outcome = await manager.request('/rpc', init, RequestPolicy.forMethod('config.get', { retry: { maxAttempts: 3, baseDelayMs: 1 } }));
  assert.deepEqual(outcome.value, { ok: true });
  assert.equal(sent.length, 3);
  assert.deepEqual(sent.map((item) => item.requestId), ['req-1', 'req-1', 'req-1'], '重试必须复用逻辑请求 ID');
  const firstTrace = sent[0]?.trace ?? '';
  assert.match(firstTrace, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/u);
  assert.deepEqual(sent.map((item) => item.trace), [firstTrace, firstTrace, firstTrace], '同一逻辑请求的重试共享 trace');
  assert.ok((outcome.traceId ?? '').length === 32, '错误/成功响应应回传服务端 traceId');
});

test('RequestPolicy 只给幂等读自动重试；写和长操作不重放，长任务预算 30 分钟', () => {
  const read = RequestPolicy.forMethod('config.get', {});
  assert.equal(read.timeoutMs, 60_000);
  assert.deepEqual(read.retry, { maxAttempts: 3, baseDelayMs: 150 });
  for (const method of ['config.update', 'operations.start', 'operations.cancel', 'operations.retry', 'turns.run']) {
    const policy = RequestPolicy.forMethod(method, {});
    assert.equal(policy.retry, undefined, `${method} 不得自动重试`);
  }
  const turn = RequestPolicy.forMethod('turns.run', {});
  assert.equal(turn.timeoutMs, 1_800_000);
  assert.equal(RequestPolicy.forMethod('operations.get', { timeoutMs: 5000, retry: { maxAttempts: 1 } }).timeoutMs, 5000);
});

test('写请求经 RequestPolicy 即使声明 retry 也只尝试一次；仅底层显式授权才可重试', async () => {
  let calls = 0;
  const transport: HttpTransport = {
    async send() {
      calls += 1;
      return jsonResponse(undefined, 503);
    },
  };
  const manager = new RequestManager(() => 'write-1', () => {}, transport);
  await assert.rejects(
    () => manager.request('/rpc', init, RequestPolicy.forMethod('config.update', { retry: { maxAttempts: 3, baseDelayMs: 1 } })),
    (error: unknown) => error instanceof RpcError && error.kind === 'http-status' && error.status === 503 && error.requestId === 'write-1',
  );
  // 传递显式 retry 是 manager 的底层能力；方法策略本身永不为 write 生成它（见上一判据）。
  assert.equal(calls, 1, 'RequestPolicy 不得覆盖为写请求授予重试');
  await assert.rejects(() => manager.request('/rpc', init, { retry: { maxAttempts: 1 } }));
  assert.equal(calls, 2);
});

test('401 鉴权失败不重试且触发一次 auth 通知；404/400 同样不重试', async () => {
  for (const status of [401, 403, 404, 400]) {
    let calls = 0;
    let unauthorized = 0;
    const transport: HttpTransport = {
      async send() {
        calls += 1;
        return new Response('{}', { status });
      },
    };
    const manager = new RequestManager(() => 'id', () => { unauthorized += 1; }, transport);
    await assert.rejects(
      () => manager.request('/rpc', init, { retry: { maxAttempts: 3, baseDelayMs: 1 } }),
      (error: unknown) => error instanceof RpcError && error.status === status,
    );
    assert.equal(calls, 1, `HTTP ${status} 不得重试`);
    assert.equal(unauthorized, status === 401 ? 1 : 0);
  }
});

test('401 带结构化 error 响应体：仍先走 auth 分类并触发通知，不被 envelope.error 分支抢跑', async () => {
  let calls = 0;
  let unauthorized = 0;
  const transport: HttpTransport = {
    async send() {
      calls += 1;
      return new Response(JSON.stringify({
        error: {
          code: 'unauthorized',
          category: 'authentication',
          message: '需要授权：请用服务端新输出的一次性地址重新打开',
          messageKey: 'error.auth.unauthorized',
          retryable: false,
          effect: 'none',
        },
      }), { status: 401, headers: { 'content-type': 'application/json' } });
    },
  };
  const manager = new RequestManager(() => 'auth-envelope-1', () => { unauthorized += 1; }, transport);
  await assert.rejects(
    () => manager.request('/rpc', init, RequestPolicy.forMethod('config.get', {})),
    (error: unknown) => error instanceof RpcError
      && error.kind === 'auth'
      && error.status === 401
      && error.appCode === 'unauthorized'
      && error.message.includes('会话缺失或已失效'),
  );
  assert.equal(calls, 1, '401 不得重试');
  assert.equal(unauthorized, 1, '401 必须触发全局换会话通知（AuthRequiredBanner）');
});

test('parse:text 的 401（/metrics）也按 auth 分类并触发通知，不回落为 http-status', async () => {
  let calls = 0;
  let unauthorized = 0;
  const transport: HttpTransport = {
    async send() {
      calls += 1;
      return new Response(JSON.stringify({
        error: {
          code: 'unauthorized',
          category: 'authentication',
          message: '需要授权：请用服务端新输出的一次性地址重新打开',
          messageKey: 'error.auth.unauthorized',
          retryable: false,
          effect: 'none',
        },
      }), { status: 401, headers: { 'content-type': 'application/json' } });
    },
  };
  const manager = new RequestManager(() => 'metrics-auth-1', () => { unauthorized += 1; }, transport);
  await assert.rejects(
    () => manager.request('/metrics', { method: 'GET', headers: {} }, { parse: 'text', retry: { maxAttempts: 3, baseDelayMs: 1 } }),
    (error: unknown) => error instanceof RpcError
      && error.kind === 'auth'
      && error.status === 401
      && error.appCode === 'unauthorized',
  );
  assert.equal(calls, 1, '401 不得重试');
  assert.equal(unauthorized, 1, 'text 解析路径的 401 也必须触发授权通知');
});

test('读请求在响应体读取期间超时 ⇒ 有界 RpcError(timeout)，不泄漏 DOMException', async () => {
  const transport: HttpTransport = {
    send(_url, request) {
      const body = {
        ok: true, status: 200, headers: new Headers(),
        text: () => new Promise<string>((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')), { once: true });
        }),
        json: () => Promise.reject(new TypeError('not json')),
      };
      return Promise.resolve(body as unknown as Response);
    },
  };
  const manager = new RequestManager(() => 'body-timeout', () => {}, transport);
  await assert.rejects(
    () => manager.request('/metrics', { method: 'GET', headers: {} }, { parse: 'text', timeoutMs: 15 }),
    (error: unknown) => error instanceof RpcError && error.appCode === 'timeout' && error.kind === 'network' && error.requestId === 'body-timeout',
  );
});

test('取消传播到底层 signal，且在读取响应体时被取消标记为 aborted 而非 timeout/不重试', async () => {
  let transportCalls = 0;
  let sawAbort = false;
  const transport: HttpTransport = {
    send(_url, request) {
      transportCalls += 1;
      const json = (): Promise<unknown> => new Promise((_resolve, reject) => {
        request.signal?.addEventListener('abort', () => {
          sawAbort = request.signal?.aborted === true;
          reject(new DOMException('aborted', 'AbortError'));
        }, { once: true });
      });
      return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json } as unknown as Response);
    },
  };
  const manager = new RequestManager(() => 'cancel-id', () => {}, transport);
  const controller = new AbortController();
  const pending = manager.request('/rpc', init, { signal: controller.signal, timeoutMs: 5_000, retry: { maxAttempts: 3, baseDelayMs: 1 } });
  await new Promise((resolve) => setTimeout(resolve, 1));
  controller.abort();
  await assert.rejects(
    () => pending,
    (error: unknown) => error instanceof RpcError && error.appCode === 'aborted' && error.category === 'cancellation' && error.retryable === false,
  );
  assert.equal(sawAbort, true, '调用方取消必须传到 fetch 的 AbortSignal');
  assert.equal(transportCalls, 1);
});

test('已取消的 signal 不再发请求；取消读重试之间的退避等待不发起后续尝试', async () => {
  let calls = 0;
  const transport: HttpTransport = { async send() { calls += 1; throw new TypeError('down'); } };
  const manager = new RequestManager(() => 'id', () => {}, transport);
  const already = new AbortController();
  already.abort();
  await assert.rejects(() => manager.request('/rpc', init, { signal: already.signal, retry: { maxAttempts: 3, baseDelayMs: 50 } }),
    (error: unknown) => error instanceof RpcError && error.appCode === 'aborted');
  assert.equal(calls, 0);
  const pendingAbort = new AbortController();
  const pending = manager.request('/rpc', init, { signal: pendingAbort.signal, retry: { maxAttempts: 3, baseDelayMs: 200 } });
  await new Promise((resolve) => setTimeout(resolve, 5));
  pendingAbort.abort();
  await assert.rejects(() => pending, (error: unknown) => error instanceof RpcError && error.appCode === 'aborted');
  assert.equal(calls, 1, '退避期间被取消后不得再发第二次');
});

test('畸形 JSON 响应标记为 bad-json 并可对幂等读重试（第二次成功）', async () => {
  let calls = 0;
  const transport: HttpTransport = {
    async send() {
      calls += 1;
      return new Response(calls === 1 ? 'not-json' : JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), { status: 200 });
    },
  };
  const manager = new RequestManager(() => 'id', () => {}, transport);
  const out = await manager.request('/rpc', init, { retry: { maxAttempts: 2, baseDelayMs: 1 } });
  assert.equal(calls, 2);
  assert.deepEqual(out.value, { ok: true });
});

test('ApiClient：只读 rpc 在 5xx 后重试，写 rpc 一次就报错；请求头始终带 requestId/traceparent', async () => {
  const captured: RequestInit[] = [];
  let readAttempts = 0;
  globalThis.fetch = async (_url, init) => {
    captured.push(init ?? {});
    const isRead = JSON.parse(String(init?.body)).method === 'config.get';
    if (!isRead) return new Response('{}', { status: 503 });
    readAttempts += 1;
    if (readAttempts === 1) return new Response('{}', { status: 503 });
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), { status: 200 });
  };
  const api = new ApiClient();
  await api.config.getConfig();
  await new Promise((resolve) => setTimeout(resolve, 180));
  assert.equal(captured.length, 2, '只读 config.get 遇 503 重试一次');
  const headers = (captured[0]?.headers ?? {}) as Record<string, string>;
  assert.ok((headers[HEADER.requestId] ?? '').length > 0);
  assert.match(headers[HEADER.traceparent] ?? '', /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/u);
  const beforeWrite = captured.length;
  await assert.rejects(() => api.rpc('config.update', { model: 'x' }), (error: unknown) => error instanceof RpcError && error.status === 503);
  assert.equal(captured.length, beforeWrite + 1);
});

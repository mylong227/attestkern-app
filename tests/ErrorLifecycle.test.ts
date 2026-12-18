import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AUTH, ENV, HEADER, JSONRPC_VERSION, ROUTE } from '@attestkern/app-contracts';
import { createAttestKernel, defineModule } from '../src/apps/embed/CreateAttestKernel.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { RequestContext } from '../src/apps/server/runtime/RequestContext.ts';
import { DeliveryProcess } from '../src/apps/server/services/delivery/DeliveryProcess.ts';
import { HttpBridgeTransport } from '../src/apps/server/transport/HttpBridgeTransport.ts';

const TRACE_ID = 'a'.repeat(32);
const TRACEPARENT = `00-${TRACE_ID}-${'b'.repeat(16)}-01`;

/** 等到条件成立；只用于观察异步落盘，不替代业务断言。 */
async function until(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error('condition timeout');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** 生成带唯一运行根目录的嵌入模块。 */
function errorModule(): ReturnType<typeof defineModule> {
  return defineModule({
    name: 'test.errors',
    register(ctx) {
      ctx.rpc('test.conflict', async () => {
        throw new AppError({
          code: 'conflict',
          message: 'workspace busy',
          details: { reason: 'workspace_owned' },
        });
      });
      ctx.rpc('test.context', async (_params, context) => ({
        requestId: context.requestId,
        traceId: context.traceId,
      }));
    },
  });
}

test('RequestContext 解析安全请求头，只向子进程传播允许字段', () => {
  const context = RequestContext.fromHeaders(
    {
      [HEADER.requestId.toLowerCase()]: 'client-request-123',
      [HEADER.traceparent.toLowerCase()]: TRACEPARENT,
      authorization: 'Bearer must-not-leak',
    },
    new AbortController().signal,
  );
  assert.equal(context.requestId, 'client-request-123');
  assert.equal(context.traceId, TRACE_ID);
  assert.equal(context.traceparent, TRACEPARENT);

  const env = RequestContext.run(context, () => RequestContext.propagationEnv());
  assert.deepEqual(env, {
    [ENV.requestId]: 'client-request-123',
    [ENV.traceId]: TRACE_ID,
    [ENV.traceparent]: TRACEPARENT,
  });
  assert.equal(JSON.stringify(env).includes('must-not-leak'), false);

  const unsafe = RequestContext.fromHeaders(
    {
      [HEADER.requestId.toLowerCase()]: 'bad\r\nvalue',
      [HEADER.traceparent.toLowerCase()]: `00-${'0'.repeat(32)}-${'b'.repeat(16)}-01`,
    },
    new AbortController().signal,
  );
  assert.notEqual(unsafe.requestId, 'bad\r\nvalue');
  assert.notEqual(unsafe.traceId, '0'.repeat(32));
});

test('实际子进程仅继承 RequestContext 的允许字段', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-trace-child-'));
  const context = RequestContext.create({
    requestId: 'child-request',
    traceId: TRACE_ID,
    traceparent: TRACEPARENT,
  });
  try {
    const command =
      `"${process.execPath}" -e "console.log(process.env.${ENV.requestId}+'|'+` +
      `process.env.${ENV.traceId}+'|'+process.env.${ENV.traceparent})"`;
    const result = await RequestContext.run(context, () =>
      new DeliveryProcess().run(
        command,
        root,
        join(root, 'tmp'),
        60_000,
        new AbortController().signal,
      ),
    );
    assert.equal(result.exitCode, 0, result.output);
    assert.equal(result.output.trim(), `child-request|${TRACE_ID}|${TRACEPARENT}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('桥接等待超时返回结构化 timeout，并把截止信号传播给处理上下文', async () => {
  const bridge = new HttpBridgeTransport(undefined, { normalMs: 25 });
  let seen: ReturnType<typeof RequestContext.current>;
  let abortedReason: unknown;
  bridge.onMessageWithContext((_message, context) => {
    seen = context;
    context?.signal.addEventListener(
      'abort',
      () => {
        abortedReason = context.signal.reason;
      },
      { once: true },
    );
  });
  const response = (await bridge.handlePost(
    JSON.stringify({ jsonrpc: JSONRPC_VERSION, id: 'timeout-1', method: 'test.slow', params: {} }),
    undefined,
    undefined,
    { requestId: 'req-timeout', traceparent: TRACEPARENT },
  )) as {
    error: {
      code: number;
      data: {
        appError: {
          code: string;
          category: string;
          retryable: boolean;
          effect: string;
          requestId: string;
          traceId: string;
        };
      };
    };
  };
  assert.equal(response.error.code, -32002);
  assert.equal(response.error.data.appError.code, 'timeout');
  assert.equal(response.error.data.appError.category, 'availability');
  assert.equal(response.error.data.appError.retryable, true);
  assert.equal(response.error.data.appError.effect, 'possible');
  assert.equal(response.error.data.appError.requestId, 'req-timeout');
  assert.equal(response.error.data.appError.traceId, TRACE_ID);
  assert.equal(seen?.deadlineAt !== undefined, true);
  assert.equal(seen?.signal.aborted, true);
  assert.equal(abortedReason instanceof AppError && abortedReason.appCode, 'timeout');
});

test('客户端断连只结束等待，不取消已经进入业务层的提交动作', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-abort-commit-'));
  const home = join(root, 'runtime-home');
  const workspace = join(root, 'workspace');
  const marker = join(root, 'committed.txt');
  const bridge = new HttpBridgeTransport(undefined, { normalMs: 1000 });
  let startedResolve: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    startedResolve = resolve;
  });
  const committed = defineModule({
    name: 'test.committed',
    register(ctx) {
      ctx.rpc('test.commit', async () => {
        startedResolve?.();
        await new Promise((resolve) => setTimeout(resolve, 35));
        writeFileSync(marker, 'committed', 'utf8');
        return { ok: true };
      });
    },
  });
  let harness: Awaited<ReturnType<typeof createAttestKernel>> | undefined;
  try {
    harness = await createAttestKernel({
      workspace,
      runtimeHome: home,
      transport: bridge,
      modules: [committed],
      pluginsDir: join(root, 'plugins'),
    });
    const controller = new AbortController();
    const waiting = bridge.handlePost(
      JSON.stringify({ jsonrpc: JSONRPC_VERSION, id: 'abort-1', method: 'test.commit', params: {} }),
      undefined,
      undefined,
      { requestId: 'req-abort', signal: controller.signal },
    );
    await started;
    controller.abort(AppError.aborted('client disconnected'));
    const response = (await waiting) as {
      error?: { data?: { appError?: { code?: string; effect?: string } } };
    };
    assert.equal(response.error?.data?.appError?.code, 'aborted');
    assert.equal(response.error?.data?.appError?.effect, 'none');
    await until(() => existsSync(marker));
    assert.equal(existsSync(marker), true);
  } finally {
    await harness?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('HTTP、嵌入传输与错误响应头共享同一稳定错误语义', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-error-parity-'));
  const workspace = join(root, 'workspace');
  const token = 'structured-error-token-0123456789';
  let httpHarness: Awaited<ReturnType<typeof createAttestKernel>> | undefined;
  let embeddedHarness: Awaited<ReturnType<typeof createAttestKernel>> | undefined;
  try {
    httpHarness = await createAttestKernel({
      workspace,
      runtimeHome: join(root, 'http-home'),
      pluginsDir: join(root, 'plugins-http'),
      transport: { http: { port: 0, token } },
      modules: [errorModule()],
    });
    const origin = new URL(httpHarness.url!).origin;
    const response = await fetch(`${origin}${ROUTE.rpc}`, {
      method: 'POST',
      headers: {
        [HEADER.contentType]: 'application/json',
        [AUTH.header]: `${AUTH.bearerPrefix}${token}`,
        [HEADER.requestId]: 'http-request-123',
        [HEADER.traceparent]: TRACEPARENT,
      },
      body: JSON.stringify({
        jsonrpc: JSONRPC_VERSION,
        id: 'http-conflict',
        method: 'test.conflict',
        params: {},
      }),
    });
    const body = (await response.json()) as {
      error: {
        code: number;
        data: {
          appError: {
            code: string;
            category: string;
            retryable: boolean;
            effect: string;
            requestId: string;
            traceId: string;
            details: { reason: string };
          };
        };
      };
    };
    assert.equal(response.headers.get(HEADER.requestId), 'http-request-123');
    assert.equal(response.headers.get(HEADER.traceId), TRACE_ID);
    assert.equal(body.error.data.appError.code, 'conflict');
    assert.equal(body.error.data.appError.category, 'conflict');
    assert.equal(body.error.data.appError.retryable, false);
    assert.equal(body.error.data.appError.effect, 'none');
    assert.equal(body.error.data.appError.requestId, 'http-request-123');
    assert.equal(body.error.data.appError.traceId, TRACE_ID);
    assert.equal(body.error.data.appError.details.reason, 'workspace_owned');

    const malformed = await fetch(`${origin}${ROUTE.rpc}`, {
      method: 'POST',
      headers: {
        [HEADER.contentType]: 'application/json',
        [AUTH.header]: `${AUTH.bearerPrefix}${token}`,
        [HEADER.requestId]: 'http-malformed-1',
      },
      body: '{"jsonrpc":"2.0"',
    });
    const malformedBody = (await malformed.json()) as {
      error: { code: number; data: { appError: { code: string; category: string; effect: string } } };
    };
    assert.equal(malformedBody.error.code, -32700);
    assert.equal(malformedBody.error.data.appError.code, 'parse_error');
    assert.equal(malformedBody.error.data.appError.category, 'protocol');
    assert.equal(malformedBody.error.data.appError.effect, 'none');

    const authError = await fetch(`${origin}${ROUTE.authSession}`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        [HEADER.requestId]: 'http-auth-error-1',
      },
    });
    const authErrorBody = (await authError.json()) as {
      error: {
        code: string;
        category: string;
        effect: string;
        requestId: string;
        message: string;
      };
    };
    assert.equal(authError.status, 403);
    assert.equal(authError.headers.get(HEADER.requestId), 'http-auth-error-1');
    assert.equal(authErrorBody.error.code, 'forbidden');
    assert.equal(authErrorBody.error.category, 'authorization');
    assert.equal(authErrorBody.error.effect, 'none');
    assert.equal(authErrorBody.error.requestId, 'http-auth-error-1');
    assert.ok(authErrorBody.error.message.length > 0);

    const embeddedBridge = new HttpBridgeTransport(undefined, { normalMs: 1000 });
    embeddedHarness = await createAttestKernel({
      workspace,
      runtimeHome: join(root, 'embedded-home'),
      pluginsDir: join(root, 'plugins-embedded'),
      transport: embeddedBridge,
      modules: [errorModule()],
    });
    const embedded = (await embeddedBridge.handlePost(
      JSON.stringify({
        jsonrpc: JSONRPC_VERSION,
        id: 'embedded-conflict',
        method: 'test.conflict',
        params: {},
      }),
      undefined,
      undefined,
      { requestId: 'embedded-request-123' },
    )) as { error: { data: { appError: Record<string, unknown> } } };
    assert.equal(embedded.error.data.appError['code'], body.error.data.appError.code);
    assert.equal(embedded.error.data.appError['category'], body.error.data.appError.category);
    assert.equal(embedded.error.data.appError['retryable'], body.error.data.appError.retryable);
    assert.equal(embedded.error.data.appError['effect'], body.error.data.appError.effect);
  } finally {
    await embeddedHarness?.close();
    await httpHarness?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('真实 HTTP 客户端断开不会误杀已开始且不响应取消的写操作', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-http-abort-'));
  const workspace = join(root, 'workspace');
  const token = 'http-abort-token-0123456789';
  const started = join(root, 'started');
  const committed = join(root, 'committed');
  const writeModule = defineModule({
    name: 'test.http-commit',
    register(ctx) {
      ctx.rpc('test.httpCommit', async () => {
        writeFileSync(started, 'started', 'utf8');
        await new Promise((resolve) => setTimeout(resolve, 45));
        writeFileSync(committed, 'committed', 'utf8');
        return { ok: true };
      });
    },
  });
  let harness: Awaited<ReturnType<typeof createAttestKernel>> | undefined;
  try {
    harness = await createAttestKernel({
      workspace,
      runtimeHome: join(root, 'home'),
      pluginsDir: join(root, 'plugins'),
      transport: { http: { port: 0, token } },
      modules: [writeModule],
    });
    const origin = new URL(harness.url!);
    const payload = JSON.stringify({
      jsonrpc: JSONRPC_VERSION,
      id: 'http-abort-commit',
      method: 'test.httpCommit',
      params: {},
    });
    const client = httpRequest({
      hostname: origin.hostname,
      port: origin.port,
      path: ROUTE.rpc,
      method: 'POST',
      headers: {
        [HEADER.contentType]: 'application/json',
        [AUTH.header]: `${AUTH.bearerPrefix}${token}`,
        'Content-Length': Buffer.byteLength(payload),
      },
    });
    client.on('error', () => {});
    client.end(payload);
    await until(() => existsSync(started));
    client.destroy();
    await until(() => existsSync(committed));
    assert.equal(existsSync(committed), true);
  } finally {
    await harness?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

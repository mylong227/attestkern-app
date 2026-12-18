import assert from 'node:assert/strict';
import { test } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request, type IncomingMessage } from 'node:http';
import { randomBytes } from 'node:crypto';
import { HttpBridgeTransport } from '../src/apps/server/transport/HttpBridgeTransport.ts';
import { ServerAuthGuard } from '../src/apps/server/transport/ServerAuthGuard.ts';
import { jsonRpc, type RpcRequest } from '../src/host/kernel/runtime.ts';
import { createAttestKernel } from '../src/apps/embed/CreateAttestKernel.ts';

test('不同客户端重复使用同一请求 id 时分别收到自己的响应，字符串 id 原样保留', async () => {
  const bridge = new HttpBridgeTransport(undefined, { normalMs: 1000, longMs: 1000 });
  const calls: RpcRequest[] = [];
  bridge.onMessage((message) => { if (jsonRpc.isRequest(message)) calls.push(message); });
  const invoke = (id: number | string, label: string) => bridge.handlePost(JSON.stringify({ jsonrpc: '2.0', id, method: 'test', params: { label } }));
  const a = invoke(7, 'A');
  const b = invoke(7, 'B');
  const c = invoke('7', 'C');
  assert.equal(new Set(calls.map((message) => message.id)).size, 3);
  bridge.send(jsonRpc.response(calls[1]!.id, { label: 'B' }));
  bridge.send(jsonRpc.response(calls[0]!.id, { label: 'A' }));
  bridge.send(jsonRpc.response(calls[2]!.id, { label: 'C' }));
  assert.deepEqual(await a, jsonRpc.response(7, { label: 'A' }));
  assert.deepEqual(await b, jsonRpc.response(7, { label: 'B' }));
  assert.deepEqual(await c, jsonRpc.response('7', { label: 'C' }));
});

function incoming(host: string, origin: string | undefined, token = 'secret'): IncomingMessage {
  return { url: '/rpc', headers: { host, ...(origin === undefined ? {} : { origin }), authorization: 'Bearer ' + token } } as unknown as IncomingMessage;
}

test('守卫矩阵：无凭据/仅 Cookie/仅查询串，以及非回环必须显式声明 TLS 反代', () => {
  const guard = new ServerAuthGuard('secret', '127.0.0.1', (id) => id === 'browser-session');
  const make = (headers: Record<string, string>, url = '/rpc'): IncomingMessage =>
    ({ url, headers } as unknown as IncomingMessage);
  assert.equal(guard.verify(make({ host: '127.0.0.1:8787' })), false, '无凭据拒绝');
  assert.equal(
    guard.verify(make({ host: '127.0.0.1:8787', cookie: 'attestkern_session=browser-session' })),
    true,
    '仅已登记会话 Cookie 放行（同源浏览器）',
  );
  assert.equal(
    guard.verify(make({ host: '127.0.0.1:8787', cookie: 'attestkern_session=secret' })),
    false,
    '长期令牌即使放进 Cookie 也不再等价于浏览器会话',
  );
  assert.equal(guard.verify(make({ host: '127.0.0.1:8787' }, '/rpc?token=secret')), false, '查询串永不承载凭据');
  assert.equal(guard.verify(make({ host: '127.0.0.1:8787' }, '/healthz')), true, '存活探针公开');
  assert.equal(guard.authorized(make({ host: '127.0.0.1:8787' }, '/healthz')), false, '匿名探针不算已认证');
  const previous = process.env[ServerAuthGuard.TLS_PROXY_ENV];
  try {
    delete process.env[ServerAuthGuard.TLS_PROXY_ENV];
    assert.throws(() => ServerAuthGuard.assertBindSafe('192.0.2.2', 'secret'), /TLS/u);
    process.env[ServerAuthGuard.TLS_PROXY_ENV] = '1';
    assert.doesNotThrow(() => ServerAuthGuard.assertBindSafe('192.0.2.2', 'secret'));
    delete process.env[ServerAuthGuard.TLS_PROXY_ENV];
    assert.throws(() => ServerAuthGuard.assertBindSafe('192.0.2.2', ''), /令牌/u, '无令牌仍拒绝');
  } finally {
    if (previous === undefined) delete process.env[ServerAuthGuard.TLS_PROXY_ENV];
    else process.env[ServerAuthGuard.TLS_PROXY_ENV] = previous;
  }
});

test('只接受实际工作台来源，拒绝其他回环端口并兼容远程同源和开发代理', () => {
  const local = new ServerAuthGuard('secret');
  assert.equal(local.verify(incoming('127.0.0.1:8787', 'http://127.0.0.1:8787')), true);
  assert.equal(local.verify(incoming('127.0.0.1:8787', 'http://127.0.0.1:9000')), false);
  assert.equal(local.verify(incoming('127.0.0.1:8787', 'https://127.0.0.1:8787')), false);
  assert.equal(local.verify(incoming('evil.example:8787', 'http://evil.example:8787')), false);
  assert.equal(local.verify(incoming('localhost:5173', 'http://localhost:5173')), true);
  assert.equal(local.verify(incoming('[::1]:8787', 'http://[::1]:8787')), true);
  assert.equal(local.verify(incoming('127.0.0.1:8787', undefined)), true);
  const remote = new ServerAuthGuard('secret', '0.0.0.0');
  assert.equal(remote.verify(incoming('192.0.2.2:8787', 'http://192.0.2.2:8787')), true);
  assert.equal(remote.verify(incoming('192.0.2.2:8787', 'http://192.0.2.2:9000')), false);
  assert.equal(remote.verify(incoming('192.0.2.2:8787', 'http://192.0.2.2:8787', 'wrong')), false);
});

test('嵌入工作区贯穿 RPC 和预览，预览来源不能借 Cookie 升级 WebSocket', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-http-boundary-'));
  const token = 'http-isolation-test-token';
  writeFileSync(join(workspace, 'preview.html'), '<!doctype html><title>preview</title>');
  const harness = await createAttestKernel({ workspace, pluginsDir: join(workspace, 'empty-plugins'), transport: { http: { port: 0, token } } });
  const origin = new URL(harness.url!).origin;
  // 浏览器先以一次性交换建立 opaque 会话；后续数据面只携带 HttpOnly Cookie。
  const exchange = await fetch(origin + '/auth/session', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token },
  });
  assert.equal(exchange.status, 204);
  const sessionCookie = exchange.headers.get('set-cookie')?.split(';')[0] ?? '';
  assert.match(sessionCookie, /^attestkern_session=/);
  const upgrade = (source: string): Promise<number | undefined> => new Promise((resolve, reject) => {
    const req = request(origin + '/ws', { headers: {
      Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': randomBytes(16).toString('base64'), Origin: source,
      Cookie: sessionCookie,
    } });
    req.on('upgrade', (response, socket) => { socket.destroy(); resolve(response.statusCode); });
    req.on('response', (response) => { response.resume(); resolve(response.statusCode); });
    req.on('error', reject);
    req.setTimeout(2000, () => req.destroy(new Error('upgrade timeout')));
    req.end();
  });
  try {
    const response = await fetch(origin + '/rpc', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'workspace.list', params: {} }),
    });
    const body = await response.json() as { result: { current: string } };
    assert.equal(body.result.current, workspace);
    // 匿名探针只回存活状态：previewPort 属于内部拓扑，公开会让任意网页拿到无鉴权预览源。
    const anonymous = await (await fetch(origin + '/healthz')).json() as { previewPort?: number };
    assert.equal(anonymous.previewPort, undefined);
    const health = await (await fetch(origin + '/healthz', {
      headers: { authorization: 'Bearer ' + token },
    })).json() as { previewPort: number };
    const previewOrigin = 'http://127.0.0.1:' + health.previewPort;
    assert.equal((await fetch(previewOrigin + '/preview.html')).status, 200);
    assert.equal(await upgrade(previewOrigin), 401);
    assert.equal(await upgrade(origin), 101);
    assert.equal((await fetch(origin + '/rpc?token=' + token, { method: 'POST' })).status, 401);
  } finally {
    await harness.close();
  }
});


test('delivery model and integration requests can outlive the ordinary RPC budget without affecting ordinary reads', async () => {
  const bridge = new HttpBridgeTransport(undefined, { normalMs: 5, longMs: 5000 });
  bridge.onMessage((message) => {
    if (jsonRpc.isRequest(message) && message.method.startsWith('delivery.')) setTimeout(() => bridge.send(jsonRpc.response(message.id, { complete: true })), 40);
  });
  for (const method of ['delivery.propose', 'delivery.criteria', 'delivery.integrate']) {
    assert.deepEqual(await bridge.handlePost(JSON.stringify({ jsonrpc: '2.0', id: method, method, params: {} })), jsonRpc.response(method, { complete: true }));
  }
  const ordinary = await bridge.handlePost(JSON.stringify({ jsonrpc: '2.0', id: 'read', method: 'delivery.list', params: {} })) as { error?: { code: number; message: string } };
  assert.equal(ordinary.error?.code, -32002); assert.match(ordinary.error!.message, /超时|timeout/i);
});

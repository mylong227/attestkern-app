// @vitest-environment jsdom
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import { AUTH, ROUTE } from '@attestkern/app-contracts';
import {
  establishBrowserSessionFromFragment,
  exchangeBrowserCredential,
} from '../src/core/AuthSession.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

test('fragment bootstrap 只 POST 一次交换会话，清除自身并保留其它深链 hash', async () => {
  window.history.replaceState(null, '', '/workspace?x=1#thread=abc&bootstrap=ticket%2B1&view=trace');
  const captured: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    captured.push({ url, init });
    return new Response(null, { status: 204 });
  });

  assert.equal(await establishBrowserSessionFromFragment(), true);
  assert.equal(captured.length, 1);
  assert.equal(captured[0]!.url, ROUTE.authSession);
  assert.equal(captured[0]!.init?.method, 'POST');
  assert.equal(captured[0]!.init?.credentials, 'same-origin');
  assert.equal(
    (captured[0]!.init?.headers as Record<string, string>)[AUTH.bootstrapHeader],
    'ticket+1',
  );
  assert.equal(window.location.hash, '#thread=abc&view=trace');
  assert.equal(sessionStorage.length, 0);
  assert.equal(await establishBrowserSessionFromFragment(), false, '交换码从地址栏清除后不可重放');
  assert.equal(captured.length, 1);
});

test('无 bootstrap 时启动不发请求；横幅访问令牌仅用于一次 Bearer 交换', async () => {
  window.history.replaceState(null, '', '/');
  const fetchStub = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetchStub);
  assert.equal(await establishBrowserSessionFromFragment(), false);
  assert.equal(fetchStub.mock.calls.length, 0);

  assert.equal(await exchangeBrowserCredential('secret-token'), true);
  const call = fetchStub.mock.calls[0] as unknown as [string, RequestInit];
  assert.equal(call[0], ROUTE.authSession);
  assert.equal((call[1].headers as Record<string, string>)[AUTH.header], 'Bearer secret-token');
});

test('交换失败返回 false，不以 JS 覆盖层假装认证成功', async () => {
  window.history.replaceState(null, '', '/#bootstrap=bad');
  vi.stubGlobal('fetch', async () => new Response(null, { status: 401 }));
  assert.equal(await establishBrowserSessionFromFragment(), false);
  assert.equal(window.location.hash, '');
});

import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { IncomingMessage } from 'node:http';
import { AUTH } from '@attestkern/app-contracts';
import { BrowserAuthSession } from '../src/apps/server/transport/BrowserAuthSession.ts';

test('bootstrap 只能交换一次，并创建可校验/可撤销的 opaque 会话', () => {
  let now = 1_000;
  let seq = 0;
  const auth = new BrowserAuthSession({
    now: () => now,
    randomId: () => `id-${String(++seq)}`,
  });
  const ticket = auth.issueBootstrapTicket();
  const session = auth.exchangeBootstrap(ticket);
  assert.equal(session, 'id-2');
  assert.equal(auth.validateSession(session!), true);
  assert.equal(auth.exchangeBootstrap(ticket), null, '同一 bootstrap 重放必须拒绝');
  auth.revokeSession(session!);
  assert.equal(auth.validateSession(session!), false);
});

test('bootstrap 与会话均有过期时间，Cookie 使用 HttpOnly 且不装长期令牌', () => {
  let now = 5_000;
  let seq = 0;
  const auth = new BrowserAuthSession({
    bootstrapTicket: 'daemon-ticket',
    now: () => now,
    randomId: () => `opaque-${String(++seq)}`,
    bootstrapTtlMs: 100,
    sessionTtlMs: 200,
  });
  assert.equal(auth.exchangeBootstrap('daemon-ticket'), 'opaque-1');
  const cookie = auth.cookieHeader('opaque-1', false);
  assert.match(cookie, new RegExp(`^${AUTH.sessionCookieName}=opaque-1;`));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.doesNotMatch(cookie, /daemon-ticket/);

  now = 5_201;
  assert.equal(auth.validateSession('opaque-1'), false, '过期会话必须失效');
  const stale = auth.issueBootstrapTicket();
  now += 101;
  assert.equal(auth.exchangeBootstrap(stale), null, '过期 bootstrap 必须拒绝');
});

test('内存集合有硬上限，旧会话会被淘汰', () => {
  let seq = 0;
  const auth = new BrowserAuthSession({
    randomId: () => `session-${String(++seq)}`,
    maxSessions: 2,
  });
  const first = auth.createSession();
  auth.createSession();
  auth.createSession();
  assert.equal(auth.validateSession(first), false, '超过上限必须淘汰最早会话');
});

test('Cookie 解析只认会话 Cookie 名，畸形编码 fail-closed', () => {
  const auth = new BrowserAuthSession();
  const request = (cookie: string): IncomingMessage =>
    ({ headers: { cookie } }) as unknown as IncomingMessage;
  assert.equal(auth.sessionIdOf(request(`${AUTH.sessionCookieName}=abc%2D123`)), 'abc-123');
  assert.equal(auth.sessionIdOf(request('attestkern_serve_token=long-lived-token')), null);
  assert.equal(auth.sessionIdOf(request(`${AUTH.sessionCookieName}=%E0%A4%A`)), null);
});

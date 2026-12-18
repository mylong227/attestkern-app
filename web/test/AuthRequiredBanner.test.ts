// 授权失效横幅判据：401 → 横幅出现 → 提交访问令牌 → 只 POST 一次交换 HttpOnly 会话
// → attestkern:token-updated 派发 + 横幅收起；令牌不进入内存覆盖/浏览器存储；重复事件幂等。
//
// 直跑（web 测试统一入口）：npm run web:test
// @vitest-environment jsdom

import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import { AUTH, ROUTE } from '@attestkern/app-contracts';

const { installAuthRequiredBanner, dismissAuthBanner } = await import(
  '../src/ui/AuthRequiredBanner.ts'
);
const { authToken } = await import('../src/core/AuthToken.ts');

afterEach(() => {
  dismissAuthBanner();
  authToken.set('');
  vi.unstubAllGlobals();
});

test('attestkern:auth-required ⇒ 横幅出现（含令牌输入与「连接」按钮）；重复事件幂等', () => {
  installAuthRequiredBanner();
  window.dispatchEvent(new CustomEvent('attestkern:auth-required'));
  const banner = document.getElementById('attestkern-auth-banner');
  assert.notEqual(banner, null, '401 后必须出现横幅');
  assert.notEqual(banner?.querySelector('input'), null, '必须提供就地换令牌的输入框');
  assert.equal(
    [...(banner?.querySelectorAll('button') ?? [])].some((b) => b.textContent === '连接'),
    true,
  );

  window.dispatchEvent(new CustomEvent('attestkern:auth-required'));
  assert.equal(document.querySelectorAll('#attestkern-auth-banner').length, 1, '重复事件只挂一次');
});

test('提交访问令牌 ⇒ 只交换会话 Cookie + attestkern:token-updated 派发 + 横幅收起', async () => {
  installAuthRequiredBanner();
  let updated = 0;
  window.addEventListener('attestkern:token-updated', () => {
    updated += 1;
  });

  window.dispatchEvent(new CustomEvent('attestkern:auth-required'));
  const captured: { url: string; init: RequestInit | undefined } = { url: '', init: undefined };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    captured.url = url;
    captured.init = init;
    return new Response(null, { status: 204 });
  });
  const input = document.querySelector('#attestkern-auth-banner input') as HTMLInputElement;
  input.value = ' brand-new-token ';
  const button = [...document.querySelectorAll('#attestkern-auth-banner button')].find(
    (b) => b.textContent === '连接',
  ) as HTMLButtonElement;
  button.click();
  await vi.waitFor(() => assert.equal(updated, 1));

  assert.equal(captured.url, ROUTE.authSession);
  assert.equal(captured.init?.method, 'POST');
  assert.equal(captured.init?.credentials, 'same-origin');
  assert.equal(
    (captured.init?.headers as Record<string, string>)[AUTH.header],
    AUTH.bearerPrefix + 'brand-new-token',
  );
  assert.equal(authToken.resolve(), '', '浏览器正常路径不得把访问令牌留在 JS 覆盖层');
  assert.equal(sessionStorage.length, 0, '访问令牌不得进入 sessionStorage');
  assert.equal(updated, 1, '必须派发 attestkern:token-updated（AppController 据此重建 SSE 流）');
  assert.equal(document.getElementById('attestkern-auth-banner'), null, '提交后横幅收起');

  // 空值提交不得误触发换令牌流程。
  window.dispatchEvent(new CustomEvent('attestkern:auth-required'));
  (document.querySelector('#attestkern-auth-banner input') as HTMLInputElement).value = '   ';
  const submit2 = [...document.querySelectorAll('#attestkern-auth-banner button')].find(
    (b) => b.textContent === '连接',
  ) as HTMLButtonElement;
  submit2.click();
  await Promise.resolve();
  assert.equal(updated, 1, '空令牌提交必须被忽略');
  assert.notEqual(document.getElementById('attestkern-auth-banner'), null, '横幅保持等待有效输入');
});

test('dismissAuthBanner：流重连成功后收起残留横幅；无横幅时无害', () => {
  installAuthRequiredBanner();
  dismissAuthBanner(); // 无横幅时调用不得抛
  window.dispatchEvent(new CustomEvent('attestkern:auth-required'));
  assert.notEqual(document.getElementById('attestkern-auth-banner'), null);
  dismissAuthBanner();
  assert.equal(document.getElementById('attestkern-auth-banner'), null);
});

test('交换端点拒绝时保留横幅和输入，不派发成功事件', async () => {
  installAuthRequiredBanner();
  let updated = 0;
  const onUpdated = (): void => { updated += 1; };
  window.addEventListener('attestkern:token-updated', onUpdated);
  vi.stubGlobal('fetch', async () => new Response(null, { status: 401 }));
  window.dispatchEvent(new CustomEvent('attestkern:auth-required'));
  const input = document.querySelector('#attestkern-auth-banner input') as HTMLInputElement;
  input.value = 'wrong-token';
  const submit = [...document.querySelectorAll('#attestkern-auth-banner button')].find(
    (b) => b.textContent === '连接',
  ) as HTMLButtonElement;
  submit.click();
  await vi.waitFor(() => assert.equal(submit.disabled, false));
  window.removeEventListener('attestkern:token-updated', onUpdated);
  assert.equal(updated, 0);
  assert.notEqual(document.getElementById('attestkern-auth-banner'), null);
  assert.equal(input.value, 'wrong-token');
});

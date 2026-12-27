// 容量面板首回合（尚未拿到 sessionId）的 context.usage 参数回归。
//
// 真机故障：新会话第一回合进行中 UseCapacityReport 传 `sessionId ?? ''`，而契约把
// context.usage.threadId 钉为必填 `id` 格式，边界层直接拒「必须是稳定 id」，
// 容量浮层于是显示「刷新失败：Invalid context.usage params ... / 容量数据暂不可用」，
// 服务端 `ServerServices.usageThreadId('')` 的回落逻辑根本没机会执行。
// 本判据钉住：省略/空串均合法、非空仍受 id 约束、hook 在无会话时省略 threadId。
//
// @vitest-environment jsdom
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { validateRpcParams } from '@attestkern/app-contracts';
import { ContextApi } from '../src/core/api/ContextApi.ts';
import type { ApiTransport } from '../src/core/api/RpcTransport.ts';
import { renderUi, waitFor } from './RtlHarness.ts';
import { CapacityDock } from '../src/ui/components/CapacityDock.tsx';

test('无 sessionId 时容量 hook 省略 threadId，不再发非法空串', async () => {
  const ui = renderUi(CapacityDock); // RtlHarness 默认 sessionId=null
  await waitFor(() => {
    if (!ui.app.calls.some((c) => c.method === 'contextUsage')) throw new Error('尚未取数');
  });
  const call = ui.app.calls.find((c) => c.method === 'contextUsage');
  assert.ok(call !== undefined);
  assert.equal(call.args.length, 1);
  assert.equal(call.args[0], undefined, '无会话时必须省略 threadId 而不是传空串');
  assert.doesNotMatch(ui.container.textContent ?? '', /刷新失败|容量数据暂不可用/u);
});

test('ContextApi.contextUsage 发出的参数始终通过协议参数校验', async () => {
  const sent: unknown[] = [];
  const transport = (async (_method: string, params?: unknown) => {
    sent.push(params);
    return {};
  }) as ApiTransport;
  const api = new ContextApi(transport);
  for (const input of [undefined, '', 'thread-1'] as const) {
    await api.contextUsage(input);
  }
  assert.deepEqual(sent, [{}, {}, { threadId: 'thread-1' }]);
  for (const params of sent) {
    assert.equal(validateRpcParams('context.usage', params), null, `非法参数：${JSON.stringify(params)}`);
  }
  // 空串哨兵由契约放行（兼容旧客户端），非空非法 id 仍须拒绝。
  assert.equal(validateRpcParams('context.usage', { threadId: '' }), null);
  assert.ok(validateRpcParams('context.usage', { threadId: '../bad' }) !== null);
});

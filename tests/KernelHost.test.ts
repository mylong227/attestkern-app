import assert from 'node:assert/strict';
import { test } from 'vitest';
import { kernelHost } from '../src/apps/composition/KernelHost.ts';
import { appModelAdapters } from '../src/apps/composition/ModelAdapters.ts';
import { MODEL_ADAPTER_IDS } from '../src/host/kernel/contracts.ts';
import { SdkPreferredMcpConnector } from '../src/host/kernel/adapters-misc.ts';
import { McpServeRunner } from '../src/host/kernel/adapters-misc.ts';

test('standalone CLI protocols can obtain the kernel host facade without an Agent runtime', async () => {
  const host = await kernelHost();
  assert.equal(host, await kernelHost());
  assert.equal(typeof host.ids.next, 'function');
  assert.equal(typeof host.env.raw, 'function');
  assert.equal(typeof host.ports.acquire, 'function');
  assert.equal(typeof host.auth.create, 'function');
  // 内核 alpha.66 起这两个协议构造器在缺宿主机门面时立即 fail-closed。
  assert.doesNotThrow(() => new SdkPreferredMcpConnector({ host }));
  assert.doesNotThrow(() => new McpServeRunner({ host }));
});

test('app model adapter table covers every kernel built-in adapter id', () => {
  assert.deepEqual([...appModelAdapters.ids()], [...MODEL_ADAPTER_IDS]);
});

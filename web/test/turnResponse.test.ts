import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ThreadsApi } from '../src/core/api/ThreadsApi.ts';
import type { ApiTransport } from '../src/core/api/rpcTransport.ts';

function apiOf(result: unknown): ThreadsApi {
  const transport: ApiTransport = async <T>() => result as T;
  return new ThreadsApi(transport);
}

test('回合业务拒绝不得当作成功结果返回给输入控制器', async () => {
  await assert.rejects(apiOf({ ok: false, error: 'session_running' }).runTurn({ prompt: 'task' }), /session_running/);
  for (const result of [undefined, null, {}, { threadId: '' }]) {
    await assert.rejects(apiOf(result).runTurn({ prompt: 'task' }));
  }
  assert.deepEqual(await apiOf({ threadId: 's', finalText: 'done' }).runTurn({ prompt: 'task' }), {
    threadId: 's', finalText: 'done',
  });
});

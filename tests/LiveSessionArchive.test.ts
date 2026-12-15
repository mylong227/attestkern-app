import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'vitest';
import { createAttestKernel } from '../src/apps/embed/CreateAttestKernel.ts';
import { JsonlStorage } from '../src/host/kernel/adapters-misc.ts';
import type { ModelPort, ModelRequest, ModelOutput } from '../src/host/kernel/contracts.ts';

class HeldModel implements ModelPort {
  public readonly name = 'live-archive-test';
  public started = 0;
  private releaseGate!: () => void;
  private readonly gate = new Promise<void>((resolve) => { this.releaseGate = resolve; });

  public async generate(_request: ModelRequest): Promise<ModelOutput> {
    this.started++;
    await this.gate;
    return { text: 'done' };
  }

  public release(): void { this.releaseGate(); }
}

test('首次模型返回前列出全部运行中会话，完成落盘后不重复且工作区隔离', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-session-archive-'));
  const model = new HeldModel();
  const token = 'live-session-archive-test';
  const harness = await createAttestKernel({
    workspace: root, model, storage: new JsonlStorage(join(root, 'sessions')),
    pluginsDir: join(root, 'empty-plugins'), transport: { http: { port: 0, token } },
  });
  const rpc = async (method: string, params: Record<string, unknown> = {}) => {
    const response = await fetch(new URL('/rpc', harness.url), {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const body = await response.json() as { result: { sessions?: { sessionId: string; label: string; running: boolean }[] }; error?: unknown };
    assert.equal(body.error, undefined);
    return body.result;
  };
  const ids = ['sess_live_a', 'sess_live_b', 'sess_live_c'];
  const pending = ids.map((threadId) => rpc('turns.run', { threadId, prompt: 'Task ' + threadId }));
  try {
    const deadline = Date.now() + 5000;
    while (model.started < 3 && Date.now() < deadline) await delay(10);
    assert.equal(model.started, 3);
    assert.equal(existsSync(join(root, 'sessions', ids[0] + '.jsonl')), false);
    const listed = (await rpc('sessions.list')).sessions!;
    assert.deepEqual(new Set(listed.map((row) => row.sessionId)), new Set(ids));
    assert.ok(listed.every((row) => row.running && row.label.includes(row.sessionId)));
    assert.deepEqual((await rpc('sessions.list', { workspace: join(root, 'other-project') })).sessions, []);
    model.release();
    await Promise.all(pending);
    const saved = (await rpc('sessions.list')).sessions!;
    assert.equal(saved.length, 3);
    assert.ok(saved.every((row) => !row.running));
  } finally {
    model.release();
    await Promise.allSettled(pending);
    await harness.close();
  }
});

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { PluginHost } from '../src/apps/server/services/PluginHost.ts';

test('W11 不可信已安装插件在独立 Worker 进程执行：崩溃不带走宿主，重启后调用恢复', { timeout: 60000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-w11-plugin-worker-'));
  const workspace = join(root, 'workspace');
  const pluginsDir = join(workspace, '.attestkern', 'plugins');
  const pluginDir = join(pluginsDir, 'worker-probe');
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(join(pluginDir, 'attestkern.plugin.json'), JSON.stringify({
    name: 'worker-probe',
    version: '1.0.0',
    source: 'local',
    entry: 'index.js',
    permissions: [],
  }), 'utf8');
  writeFileSync(join(pluginDir, 'index.js'), [
    'export default {',
    '  meta: { name: "worker-probe", permissions: [] },',
    '  activate(context) {',
    '    context.tools.register({ name: "echo", description: "echo worker pid", parameters: { type: "object", properties: {} } }, async (call) => ({ callId: call.id, ok: true, output: "worker:" + process.pid }));',
    '    context.tools.register({ name: "crash", description: "crash worker", parameters: { type: "object", properties: {} } }, async () => { process.exit(23); });',
    '  },',
    '};',
    '',
  ].join('\n'), 'utf8');
  const previousSandbox = process.env['ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX'];
  const previousPermission = process.env['ATTESTKERN_PLUGIN_WORKER_PERMISSION'];
  // No OS-level sandbox wrapper is available on this host; the process boundary is still real.
  process.env['ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX'] = '0';
  process.env['ATTESTKERN_PLUGIN_WORKER_PERMISSION'] = '1';
  const registered = new Map<string, (call: { id: string; name: string; arguments: Record<string, unknown> }, context: { sessionId: string; workspaceRoot: string }) => Promise<{ ok: boolean; output?: string; error?: string; callId?: string }>>();
  let sent = 0;
  const tools = {
    list: () => [...registered.keys()].map((name) => ({ name, description: name, parameters: { type: 'object', properties: {} } })),
    register: (definition: { name: string }, handler: (call: { id: string; name: string; arguments: Record<string, unknown> }, context: { sessionId: string; workspaceRoot: string }) => Promise<{ ok: boolean; output?: string; error?: string; callId?: string }>) => {
      registered.set(definition.name, handler);
    },
    unregister: (name: string) => { registered.delete(name); },
  };
  const host = new PluginHost({
    pluginsDir,
    baseConfig: () => ({ workspaceRoot: workspace, model: {}, tools, storage: {}, events: {}, sandbox: {}, approvals: {} } as never),
    transport: { send: () => { sent += 1; }, onMessage: () => undefined } as never,
    registry: {} as never,
    messageOf: (error) => error instanceof Error ? error.message : String(error),
  });
  try {
    await host.ensure();
    const echoName = 'worker_probe__echo';
    const crashName = 'worker_probe__crash';
    assert.ok(registered.has(echoName), `worker tool must be bridged under the plugin prefix; registered=${[...registered.keys()].join(',')}`);
    assert.ok(registered.has(crashName), 'worker crash tool must be bridged');
    const context = { sessionId: 'worker-test', workspaceRoot: workspace };
    const first = await registered.get(echoName)!({ id: 'c1', name: echoName, arguments: {} }, context);
    assert.equal(first.ok, true, JSON.stringify(first));
    const match = /^worker:(\d+)$/u.exec(first.output ?? '');
    assert.ok(match?.[1] !== undefined, `expected worker pid output, got ${String(first.output)}`);
    const workerPid = Number(match[1]);
    assert.notEqual(workerPid, process.pid, 'tool handler must execute in a separate worker process');
    assert.equal(registered.has(echoName), true);

    const crashed = await registered.get(crashName)!({ id: 'c2', name: crashName, arguments: {} }, context);
    assert.equal(crashed.ok, false, 'worker death must be returned as a tool failure, not kill the host');
    assert.ok(process.pid > 0, 'host process remains alive after worker crash');
    const second = await registered.get(echoName)!({ id: 'c3', name: echoName, arguments: {} }, context);
    assert.equal(second.ok, true, JSON.stringify(second));
    const secondPid = Number(/^worker:(\d+)$/u.exec(second.output ?? '')?.[1]);
    assert.ok(Number.isInteger(secondPid) && secondPid !== workerPid, 'supervisor must restart the crashed worker with a fresh process');
    assert.ok(sent > 0, 'loaded plugin notification remains host-owned');
  } finally {
    await host.shutdown();
    assert.equal(registered.size, 0, 'host shutdown unloads worker tools');
    if (previousSandbox === undefined) delete process.env['ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX'];
    else process.env['ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX'] = previousSandbox;
    if (previousPermission === undefined) delete process.env['ATTESTKERN_PLUGIN_WORKER_PERMISSION'];
    else process.env['ATTESTKERN_PLUGIN_WORKER_PERMISSION'] = previousPermission;
    // Windows 收尾（EBUSY 实测）：worker 子进程的 cwd 是插件目录（kernel spawnWorker 固定
    // `cwd: dirname(entryPath)`），supervisor 停机宽限（1s）返回后句柄释放略有滞后；
    // 且本机沙箱 shim 会拦截 fs.rm，使 rmSync 的 maxRetries/retryDelay 失效（单发即抛）。
    // 因此在这里自旋重试删除，只容忍「暂时被锁」类错误，其余立即上抛。
    const cleanupDeadline = Date.now() + 15_000;
    for (;;) {
      try {
        rmSync(root, { recursive: true, force: true });
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const transient = code === 'EBUSY' || code === 'ENOTEMPTY' || code === 'EPERM' || code === 'EMFILE' || code === 'ENFILE';
        if (!transient || Date.now() > cleanupDeadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  }
});

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { SdkCommand } from '../src/apps/cli/SdkCommand.ts';
import type { SdkSocket } from '../src/host/kernel/runtime.ts';

class FakeSdkSocket implements SdkSocket {
  public readonly sent: string[] = [];
  public closed = 0;
  private messageHandler: ((text: string) => void) | undefined;
  private readonly result: unknown;

  public constructor(result: unknown) {
    this.result = result;
  }

  public send(text: string): void {
    this.sent.push(text);
    const request = JSON.parse(text) as { readonly id: number };
    this.messageHandler?.(
      JSON.stringify({ jsonrpc: '2.0', id: request.id, result: this.result }),
    );
  }

  public close(): void {
    this.closed += 1;
  }

  public onOpen(handler: () => void): void {
    queueMicrotask(handler);
  }

  public onMessage(handler: (text: string) => void): void {
    this.messageHandler = handler;
  }

  public onClose(_handler: () => void): void {}

  public onError(_handler: (error: Error) => void): void {}
}

function captureStderr(run: (stderr: () => string, reset: () => void) => Promise<void>): Promise<void> {
  const originalWrite = process.stderr.write;
  let text = '';
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    text += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stderr.write;
  return run(() => text, () => { text = ''; }).finally(() => {
    process.stderr.write = originalWrite;
  });
}

test('sdk call rejects malformed and non-object --params with one fixed error before opening a connection', async () => {
  const marker = 'sdk-params-secret-marker';
  const malformed = [
    `bad-json-${marker}`,
    `{"query":"${marker}"`,
    `{"query":"echo"} ${marker}`,
    `"${marker}\\q"`,
    `\ufeff{"query":"echo"}`,
  ];
  let connections = 0;
  const outputs: string[] = [];
  const command = new SdkCommand({
    connect: () => {
      connections += 1;
      throw new Error('transport should not be opened');
    },
    write: (text) => { outputs.push(text); },
  });
  await captureStderr(async (stderr, reset) => {
    for (const raw of [...malformed, '[]', `["${marker}"]`, 'null', 'true', '7', `"${marker}"`]) {
      reset();
      const code = await command.run([
        'call', '--url', 'ws://127.0.0.1:6553/ws', '--method', 'probe.echo', '--params', raw,
      ]);
      assert.equal(code, 1, raw);
      assert.equal(stderr(), '[attestkern] SDK 调用失败: --params 必须是 JSON 对象\n');
      assert.equal(stderr().includes(marker), false);
      assert.equal(/Unexpected|position|column|token|escape|JSON at/iu.test(stderr()), false);
      assert.equal(connections, 0, 'invalid params never open a WebSocket transport');
      assert.deepEqual(outputs, [], 'invalid params never emit a result');
    }
  });
});

test('sdk call preserves valid JSON objects, empty defaults, response output, close and ping dispatch', async () => {
  const connections: string[] = [];
  const sockets: FakeSdkSocket[] = [];
  const outputs: string[] = [];
  const command = new SdkCommand({
    connect: (url) => {
      connections.push(url);
      const socket = new FakeSdkSocket({ echoed: 'ok', nested: [1, true, null] });
      sockets.push(socket);
      return socket;
    },
    write: (text) => { outputs.push(text); },
  });
  const validParams = { query: 'echo hi', nested: { count: 2, flags: [true, null] } };
  const args = [
    'call', '--url', 'ws://fake.invalid/ws', '--method', 'probe.echo', '--params', JSON.stringify(validParams),
  ];
  await captureStderr(async (stderr) => {
    assert.equal(await command.run(args), 0);
    assert.deepEqual(JSON.parse(outputs[0] ?? 'null'), { echoed: 'ok', nested: [1, true, null] });
    assert.equal(stderr(), '');
    assert.deepEqual(sockets[0]?.sent.map((text) => JSON.parse(text)), [
      { jsonrpc: '2.0', id: 1, method: 'probe.echo', params: validParams },
    ]);
    assert.equal(sockets[0]?.closed, 1, 'the transport is closed after a successful response');

    // Omitted or blank --params retain the empty-object default.
    assert.equal(await command.run(['call', '--url', 'ws://fake.invalid/ws', '--method', 'probe.list']), 0);
    assert.deepEqual(JSON.parse(sockets[1]?.sent[0] ?? 'null'), {
      jsonrpc: '2.0', id: 1, method: 'probe.list', params: {},
    });
    assert.equal(await command.run(['call', '--url', 'ws://fake.invalid/ws', '--method', 'probe.list', '--params', '   ']), 0);
    assert.deepEqual(JSON.parse(sockets[2]?.sent[0] ?? 'null'), {
      jsonrpc: '2.0', id: 1, method: 'probe.list', params: {},
    });

    // ping keeps its built-in method and empty params, and missing --method stays a distinct usage failure.
    assert.equal(await command.run(['ping', '--url', 'ws://fake.invalid/ws']), 0);
    assert.equal(sockets.length, 4);
    const pingFrame = JSON.parse(sockets[3]?.sent[0] ?? 'null') as { readonly id: number; readonly method: string };
    assert.equal(typeof pingFrame.method, 'string');
    assert.notEqual(pingFrame.method, 'probe.list');
    assert.deepEqual(JSON.parse(sockets[3]?.sent[0] ?? 'null'), { ...pingFrame, params: {} });

    assert.equal(await command.run(['call', '--url', 'ws://fake.invalid/ws', '--params', '{}']), 1);
    assert.equal(stderr(), '[attestkern] SDK 调用失败: sdk call 需要 --method\n');
    assert.equal(sockets.length, 4, 'missing method does not open a transport');
    assert.deepEqual(connections, [
      'ws://fake.invalid/ws', 'ws://fake.invalid/ws', 'ws://fake.invalid/ws', 'ws://fake.invalid/ws',
    ]);
    assert.equal(sockets.every((socket) => socket.closed === 1), true);
  });
});

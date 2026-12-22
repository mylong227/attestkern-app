import assert from 'node:assert/strict';
import { test } from 'vitest';
import { CliBuildConfig } from '../src/apps/cli/CliBuildConfig.ts';
import { CliMcpCmds } from '../src/apps/cli/CliMcpCmds.ts';
import { CliNativeCmds } from '../src/apps/cli/CliNativeCmds.ts';
import { ConfigError } from '../src/host/kernel/config.ts';

const OBJECT_ERROR = '配置错误: JSON 参数必须是合法的对象（数组或标量无效）';
const SUBMISSION_ERROR = '配置错误: native --submission 必须是合法 JSON';

class JsonArgsProbe extends CliBuildConfig {
  public decode(raw: string | undefined, allowBlank?: boolean): Record<string, unknown> {
    return this.parseJsonObject(raw, allowBlank);
  }
}

class McpProbe extends CliMcpCmds {
  public invoke(args: readonly string[]): Promise<number> {
    return this.runMcp(args);
  }
}

class NativeProbe extends CliNativeCmds {
  public invoke(args: readonly string[]): Promise<number> {
    return this.runNative(args);
  }
}

test('CLI JSON object arguments reject syntax errors and non-object values with one fixed ConfigError', () => {
  const probe = new JsonArgsProbe();
  const marker = 'cli-json-arg-secret-marker';
  const malformed = [
    `bad-json-${marker}`,
    `{"command":"${marker}"`,
    `{"command":"echo"} ${marker}`,
    `"${marker}\\q"`,
    `\ufeff{"command":"echo"}`,
    '',
  ];
  for (const raw of malformed) {
    assert.throws(
      () => probe.decode(raw, false),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError, raw);
        assert.equal(error.message, OBJECT_ERROR);
        assert.equal(error.message.includes(marker), false);
        assert.equal(/Unexpected|position|column|token|escape|JSON at/iu.test(error.message), false);
        return true;
      },
    );
  }
  for (const raw of ['[]', `["${marker}"]`, 'null', 'true', '7', `"${marker}"`]) {
    assert.throws(
      () => probe.decode(raw),
      (error: unknown) => error instanceof ConfigError && error.message === OBJECT_ERROR,
      raw,
    );
  }
  // Compatibility: omitted/blank MCP args are {}, valid nested objects retain every key, and explicit blank native args remain malformed JSON.
  assert.deepEqual(probe.decode(undefined), {});
  assert.deepEqual(probe.decode(''), {});
  assert.deepEqual(probe.decode('   '), {});
  const valid = { command: 'echo hi', nested: { count: 2, list: [true, null, 'x'] } };
  assert.deepEqual(probe.decode(JSON.stringify(valid)), valid);
  assert.throws(() => probe.decode('', false), (error: unknown) => error instanceof ConfigError && error.message === OBJECT_ERROR);
});

test('mcp call rejects malformed JSON arguments before opening a connection and keeps usage errors distinct', async () => {
  const probe = new McpProbe();
  const marker = 'mcp-args-secret-marker';
  const originalError = console.error;
  const lines: string[] = [];
  console.error = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  try {
    const code = await probe.invoke([
      'call', '--server', 'probe=missing-mcp-command', '--tool', 'echo', '--args', `{"text":"${marker}"`,
    ]);
    assert.equal(code, 1);
    assert.deepEqual(lines, [`MCP 操作失败: ${OBJECT_ERROR}`]);
    assert.equal(lines.some((line) => line.includes(marker)), false);
    assert.equal(lines.some((line) => /Unexpected|position|column|token|escape|ENOENT|spawn/iu.test(line)), false);
    // Missing required flags remains a usage error with no JSON attempt.
    lines.length = 0;
    assert.equal(await probe.invoke(['call', '--tool', 'echo']), 2);
    assert.deepEqual(lines, []);
  } finally {
    console.error = originalError;
  }
});

test('native CLI normalizes malformed approval/tool-call/submission input while keeping valid object decoding and kernel shape checks', async () => {
  const probe = new NativeProbe();
  const marker = 'native-args-secret-marker';
  const originalError = console.error;
  const originalWrite = process.stdout.write;
  const errors: string[] = [];
  let stdout = '';
  console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };
  process.stdout.write = ((chunk: string | Uint8Array): boolean => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stdout.write;
  const run = async (args: readonly string[]) => {
    errors.length = 0;
    stdout = '';
    return { code: await probe.invoke(args), errors: [...errors], stdout };
  };
  try {
    for (const [args, message] of [
      [['approval', '--name', 'shell.run', '--args', `{"command":"${marker}"`], OBJECT_ERROR],
      [['approval', '--name', 'shell.run', '--args', '[]'], OBJECT_ERROR],
      [['approval', '--name', 'shell.run', '--args', ''], OBJECT_ERROR],
      [['tool-call', '--name', 'shell.run', '--args', `7${marker}`], OBJECT_ERROR],
      [['session-submit', '--submission', `{"kind":"${marker}"`], SUBMISSION_ERROR],
      [['session-submit', '--submission', `bad-json-${marker}`], SUBMISSION_ERROR],
    ] as const) {
      const result = await run(args);
      assert.equal(result.code, 1);
      assert.deepEqual(result.errors, [`原生内核操作失败: ${message}`]);
      assert.equal(result.stdout, '');
      assert.equal(result.errors.some((line) => line.includes(marker)), false);
      assert.equal(result.errors.some((line) => /Unexpected|position|column|token|escape|JSON at/iu.test(line)), false);
    }
    // A valid object still reaches NativeKernel.approvalCheck unchanged (real local kernel, no external access).
    const allow = await run(['approval', '--name', 'shell.run', '--args', '{"command":"echo hi"}']);
    assert.equal(allow.code, 0);
    assert.deepEqual(JSON.parse(allow.stdout), { decision: 'allow' });
    assert.deepEqual(allow.errors, []);
    // Valid JSON scalar reaches the kernel's own submission shape check instead of being treated as a JSON syntax error.
    const scalar = await run(['session-submit', '--submission', '7']);
    assert.equal(scalar.code, 1);
    assert.deepEqual(scalar.errors, ['原生内核操作失败: kind must be a string']);
    assert.equal(scalar.errors.some((line) => line.includes(SUBMISSION_ERROR)), false);
  } finally {
    console.error = originalError;
    process.stdout.write = originalWrite;
  }
});

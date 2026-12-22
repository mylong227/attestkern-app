import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ArgParser } from '../src/apps/cli/ArgParser.ts';
import { FLAG_TABLE } from '../src/apps/cli/CliFlagTable.ts';
import type { ModelRouterConfig } from '../src/host/kernel/config.ts';

test('inline --model-router rejects malformed JSON and non-object top levels with one fixed error without echoing input', () => {
  const marker = 'inline-router-secret-marker';
  const malformed = [
    `bad-json-${marker}`,
    `{"default":{"model":"${marker}"`,
    `{"default":{"model":"x"}} ${marker}`,
    `"${marker}\\q"`,
    `\ufeff{"default":{"model":"x"}}`,
    '',
    '   ',
    'null',
    '[]',
    `["${marker}"]`,
    'true',
    '7',
    `"${marker}"`,
  ];
  const expected = '--model-router 参数不是合法 JSON 对象（数组或标量无效）';
  for (const raw of malformed) {
    for (const args of [
      ['--model-router', raw, 'task'],
      [`--model-router=${raw}`, 'task'],
    ]) {
      assert.throws(
        () => ArgParser.parseArgs(args),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error.message, expected, raw);
          assert.equal(error.message.includes(marker), false, raw);
          assert.equal(/Unexpected|SyntaxError|position|column|token|escape|JSON at|示例|默认模型|--model-router-file/iu.test(error.message), false, raw);
          return true;
        },
      );
    }
  }
  const handler = FLAG_TABLE['--model-router'];
  assert.ok(handler !== undefined);
  const cliArgs = {} as Parameters<typeof handler>[0];
  assert.throws(
    () => handler(cliArgs, ['--model-router'], 0),
    (error: unknown) => error instanceof Error && /缺少参数值: --model-router/u.test(error.message),
    'existing missing-value handling remains distinct',
  );
});

test('inline --model-router retains valid JSON objects, equals syntax, positionals and file flag separation', () => {
  const inline: ModelRouterConfig = {
    strategy: 'round-robin',
    entries: [{ model: 'probe-model', adapter: 'openai' }],
    roles: { default: 'probe-model' },
  };
  const raw = JSON.stringify(inline);
  const separated = ArgParser.parseArgs(['--model-router', raw, 'task']);
  assert.ok(separated !== undefined);
  assert.deepEqual(separated.modelRouter, inline);
  assert.equal(separated.prompt, 'task');
  assert.equal(separated.modelRouterFile, undefined);
  const equals = ArgParser.parseArgs([`--model-router=${raw}`, 'task with spaces']);
  assert.ok(equals !== undefined);
  assert.deepEqual(equals.modelRouter, inline);
  assert.equal(equals.prompt, 'task with spaces');
  // --model-router-file remains a separate raw path string; file decoding is handled later by CliBuildConfig.
  const fromFile = ArgParser.parseArgs(['--model-router-file', 'router-missing-file.json', 'task']);
  assert.ok(fromFile !== undefined);
  assert.equal(fromFile.modelRouterFile, 'router-missing-file.json');
  assert.equal(fromFile.modelRouter, undefined);
  assert.equal(fromFile.prompt, 'task');
  // Absence of the flag remains undefined, and shell token parsing does not mutate the parsed object.
  const absent = ArgParser.parseArgs(['task']);
  assert.ok(absent !== undefined);
  assert.equal(absent.modelRouter, undefined);
  assert.deepEqual(separated.modelRouter, inline);
});

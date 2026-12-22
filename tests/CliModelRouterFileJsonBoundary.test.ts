import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import type { CliArgs } from '../src/apps/cli/ArgParser.ts';
import { CliBuildConfig } from '../src/apps/cli/CliBuildConfig.ts';
import { ConfigError, type ModelRouterConfig } from '../src/host/kernel/config.ts';

class RouterFileProbe extends CliBuildConfig {
  public resolve(args: Pick<CliArgs, 'modelRouter' | 'modelRouterFile'>) {
    return this.resolveModelRouter(args as CliArgs);
  }
}

test('CLI model-router file turns malformed JSON into a fixed ConfigError without outputting file content', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-router-file-json-'));
  try {
    const marker = 'router-file-secret-marker';
    const file = join(root, 'router.json');
    const malformed: readonly [string, string][] = [
      ['plain text', `not-json-${marker}`],
      ['truncated object', `{"strategy":"auto","entries":[{"model":"${marker}"}`],
      ['trailing garbage', `{"strategy":"auto","entries":[]} ${marker}`],
      ['bad escape', `"${marker}\\q"`],
      ['BOM prefix', `\ufeff{"strategy":"auto","entries":[]}`],
    ];
    for (const [label, raw] of malformed) {
      writeFileSync(file, raw, 'utf8');
      await assert.rejects(
        () => new RouterFileProbe().resolve({ modelRouterFile: file }),
        (error: unknown) => {
          assert.ok(error instanceof ConfigError, `${label}: syntax failures must be ConfigError`);
          assert.equal(error.message, `配置错误: --model-router-file ${file}: 模型路由文件不是合法 JSON`);
          assert.equal(error.message.includes(marker), false, label);
          assert.equal(/Unexpected|position|token|escape|invalid JSON|not valid JSON/iu.test(error.message), false, label);
          return true;
        },
      );
      assert.equal(readFileSync(file, 'utf8'), raw, `${label}: rejected bytes stay intact`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('CLI model-router file retains valid file, inline override merge, absent arguments and read errors', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-router-file-compatible-'));
  try {
    const file = join(root, 'router.json');
    const fileConfig: ModelRouterConfig = {
      strategy: 'least-cost', entries: [{ model: 'file-model', adapter: 'openai' }], roles: { default: 'file-model' },
    };
    const raw = JSON.stringify(fileConfig);
    writeFileSync(file, raw, 'utf8');
    const probe = new RouterFileProbe();
    assert.deepEqual(await probe.resolve({ modelRouterFile: file }), fileConfig);
    assert.equal(readFileSync(file, 'utf8'), raw, 'valid reads do not rewrite the file');
    const inline: ModelRouterConfig = { strategy: 'round-robin', entries: [{ model: 'cli-model', adapter: 'openai' }] };
    assert.deepEqual(await probe.resolve({ modelRouterFile: file, modelRouter: inline }), {
      ...fileConfig, ...inline,
    });
    assert.deepEqual(await probe.resolve({ modelRouter: inline }), inline);
    assert.equal(await probe.resolve({}), undefined);
    await assert.rejects(
      () => probe.resolve({ modelRouterFile: join(root, 'missing.json') }),
      (error: unknown) => error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT',
      'existing missing-file read failure remains distinct from JSON syntax rejection',
    );
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

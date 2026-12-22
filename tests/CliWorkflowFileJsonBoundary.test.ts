import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { CliAgentCmds } from '../src/apps/cli/CliAgentCmds.ts';

class WorkflowProbe extends CliAgentCmds {
  public workflow(args: readonly string[]): Promise<number> {
    return this.runWorkflow(args);
  }
}

test('CLI workflow files turn malformed JSON into a fixed diagnostic without echoing fragments or rewriting bytes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-workflow-file-json-'));
  try {
    const marker = 'workflow-file-secret-marker';
    const file = join(root, 'workflow.json');
    const malformed = [
      `bad-json-${marker}`,
      `{"nodes":[{"id":"${marker}"}`,
      `{"nodes":[]} ${marker}`,
      `"${marker}\\q"`,
      `\ufeff{"nodes":[]}`,
      '',
    ];
    for (const raw of malformed) {
      writeFileSync(file, raw, 'utf8');
      const originalError = console.error;
      const originalWrite = process.stdout.write;
      const errors: string[] = [];
      let stdout = '';
      console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };
      process.stdout.write = ((chunk: string | Uint8Array): boolean => {
        stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        return true;
      }) as typeof process.stdout.write;
      try {
        const result = await new WorkflowProbe().workflow(['--file', file]);
        assert.equal(result, 1);
        assert.deepEqual(errors, ['工作流文件读取/解析失败: 工作流文件不是合法 JSON']);
        assert.equal(stdout, '');
        assert.equal(errors.some((line) => line.includes(marker)), false);
        assert.equal(errors.some((line) => /Unexpected|position|column|token|escape|JSON at/iu.test(line)), false);
        assert.equal(readFileSync(file, 'utf8'), raw, 'rejected workflow input is never rewritten by parsing');
      } finally {
        console.error = originalError;
        process.stdout.write = originalWrite;
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('CLI workflow file loading retains real JSON decode, read failures, help precedence, and missing-argument usage', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-workflow-file-compatible-'));
  try {
    const file = join(root, 'workflow.json');
    const definition = { name: 'probe', nodes: [] };
    const raw = JSON.stringify(definition);
    writeFileSync(file, raw, 'utf8');
    const probe = new WorkflowProbe();
    const originalError = console.error;
    const originalWrite = process.stdout.write;
    const errors: string[] = [];
    let stdout = '';
    console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };
    process.stdout.write = ((chunk: string | Uint8Array): boolean => {
      stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stdout.write;
    try {
      // A valid file is decoded and reaches the existing --help short-circuit without starting a run.
      assert.equal(await probe.workflow(['--file', file, '--help']), 0);
      assert.match(stdout, /^用法: attestkern workflow --file/u);
      assert.deepEqual(errors, []);
      assert.equal(readFileSync(file, 'utf8'), raw, 'valid reads never rewrite workflow input');
      // Invalid JSON still fails before --help, matching the existing read/decode ordering.
      writeFileSync(file, '{"nodes":', 'utf8');
      errors.length = 0;
      stdout = '';
      assert.equal(await probe.workflow(['--file', file, '--help']), 1);
      assert.deepEqual(errors, ['工作流文件读取/解析失败: 工作流文件不是合法 JSON']);
      assert.equal(stdout, '');
      // Missing files retain their I/O error, not the JSON syntax message.
      errors.length = 0;
      stdout = '';
      const missing = join(root, 'missing-workflow.json');
      assert.equal(await probe.workflow(['--file', missing]), 1);
      assert.equal(errors.length, 1);
      const reported = errors.join('\n');
      assert.match(reported, /ENOENT/u);
      assert.equal(reported.includes('工作流文件不是合法 JSON'), false);
      assert.equal(stdout, '');
      // No file or resume id is still a usage error; no console error output is produced.
      errors.length = 0;
      stdout = '';
      assert.equal(await probe.workflow([]), 2);
      assert.match(stdout, /^用法: attestkern workflow/u);
      assert.deepEqual(errors, []);
    } finally {
      console.error = originalError;
      process.stdout.write = originalWrite;
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

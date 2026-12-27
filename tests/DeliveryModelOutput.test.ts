import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { DeliveryInput } from '../src/apps/server/services/delivery/DeliveryInput.ts';
import { DeliveryGit } from '../src/apps/server/services/delivery/DeliveryGit.ts';
import { TaskReviewService } from '../src/apps/server/services/delivery/TaskReviewService.ts';
import type { ModelPort } from '../src/host/kernel/contracts.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

const malformed = '{"findings":[{"message":"sk-model-output-must-not-echo"}] trailing';

test('model JSON parser returns structured stable errors without echoing malformed model text', () => {
  for (const text of [
    '{"findings":[{"message":"sk-model-output-must-not-echo"}',
    '{"findings":[{"message":"sk-model-output-must-not-echo"}] trailing',
    '{"a": invalid-sk-model-output}',
    '{unquoted-sk-model-output: 1}',
    '{"nested": {"broken": }}',
  ]) {
    assert.throws(
      () => DeliveryInput.modelJson(text),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.appCode, 'internal');
        assert.equal(error.effect, 'none');
        assert.equal(error.retryable, false);
        assert.equal(JSON.stringify(error).includes('sk-model-output'), false);
        assert.equal(error.message.includes('sk-model-output'), false);
        return /模型未返回有效 JSON/u.test(error.message);
      },
    );
  }
  assert.deepEqual(DeliveryInput.modelJson('```json\n{"tasks": []}\n```'), { tasks: [] });
});

test('task review rejects malformed model JSON as a structured error after reading a real patch', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-model-review-'));
  try {
    const git = (args: readonly string[]): string => {
      const result = spawnSync('git', args, { cwd: directory, encoding: 'utf8', windowsHide: true });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    git(['init', '--quiet']);
    writeFileSync(join(directory, 'sample.txt'), 'broken before\n');
    git(['add', '--', 'sample.txt']);
    git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'base']);
    const base = git(['rev-parse', 'HEAD']).trim();
    writeFileSync(join(directory, 'sample.txt'), 'changed before ' + malformed + '\n');
    let prompts = 0;
    const model: ModelPort = { name: 'controlled', generate: async (request) => { prompts += 1; assert.equal(request.tools?.length ?? 0, 0); return { text: malformed }; } };
    const service = new TaskReviewService(new DeliveryGit(join(directory, 'indices')));
    await assert.rejects(
      () => service.review(directory, base, ['accepted'], model, new AbortController().signal),
      (error: unknown) => {
        assert.ok(error instanceof AppError, 'the raw SyntaxError must not escape the model-output boundary');
        assert.equal(error.appCode, 'internal');
        assert.equal(error.effect, 'none');
        assert.equal(error.retryable, false);
        assert.equal(JSON.stringify(error).includes('sk-model-output'), false);
        return /模型未返回有效 JSON/u.test(error.message);
      },
    );
    assert.equal(prompts, 1);
    assert.equal(git(['rev-parse', 'HEAD']).trim(), base, 'review does not change the revision');
  } finally { rmRfSync(directory); }
});

test('missing model JSON keeps the existing boundary error', () => {
  assert.throws(
    () => DeliveryInput.modelJson('not json'),
    (error: unknown) => error instanceof AppError && error.appCode === 'internal' && error.effect === 'none' && /模型未返回有效 JSON/u.test(error.message),
  );
});

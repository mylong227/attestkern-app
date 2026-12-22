import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AppText } from '../src/apps/i18n/AppText.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { DeliveryEnvironmentManager } from '../src/apps/server/services/delivery/DeliveryEnvironmentManager.ts';
import type { DeliveryProcess } from '../src/apps/server/services/delivery/DeliveryProcess.ts';
import type { DeliveryProcessResult } from '../src/types/delivery/DeliveryProcessResult.ts';

test('lockfile preparation rejects malformed package.json JSON without echoing manifest content or starting package managers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-delivery-manifest-'));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const manifestFile = join(workspace, 'package.json');
  const calls: string[] = [];
  const runner: DeliveryProcess = {
    run: async (command: string): Promise<DeliveryProcessResult> => {
      calls.push(command);
      return { exitCode: 0, canceled: false, reason: 'completed', output: '10.0.0\n' };
    },
  };
  const manager = new DeliveryEnvironmentManager(join(root, 'environment'), runner);
  const signal = new AbortController().signal;
  const environment = await manager.create('attempt-a', 'lockfile', signal);
  const marker = 'manifest-secret-marker';
  const malformed = [
    `not-json-${marker}`,
    `{"name":"${marker}"} trailing`,
    `{"name":"${marker}`,
    `{"name":"\\q${marker}"}`,
    `\ufeff${JSON.stringify({ name: marker })}`,
  ];
  try {
    for (const text of malformed) {
      writeFileSync(manifestFile, text, 'utf8');
      await assert.rejects(manager.prepare(workspace, environment, signal), (error: unknown) => {
        assert.ok(error instanceof AppError);
        if (!(error instanceof AppError)) return false;
        assert.equal(error.appCode, 'validation_failed', text);
        assert.equal(error.effect, 'none', text);
        assert.equal(error.retryable, false, text);
        assert.equal(error.message, 'package.json 不是有效 JSON，请修正项目清单', text);
        assert.equal(error.message.includes(marker), false, 'manifest content or parser details must not escape');
        return true;
      });
      assert.equal(calls.length, 0, 'malformed manifest must not launch package-manager inspection or install');
      assert.equal(environment.preparation, undefined, 'no preparation evidence may be fabricated');
      assert.equal(readFileSync(manifestFile, 'utf8'), text, 'source manifest remains unchanged evidence');
    }
    // Valid and non-object manifests keep the existing preparation and validation behavior.
    for (const [value, message] of [['null', '需要对象'], ['[]', '需要对象'], ['7', '需要对象']] as const) {
      writeFileSync(manifestFile, value, 'utf8');
      await assert.rejects(manager.prepare(workspace, environment, signal), (error: unknown) =>
        error instanceof AppError && error.appCode === 'validation_failed' && error.message === message);
      assert.equal(calls.length, 0);
    }
    // Valid JSON objects with no declared manager or lockfile still reach the existing validation error.
    writeFileSync(manifestFile, JSON.stringify({ name: marker }));
    await assert.rejects(manager.prepare(workspace, environment, signal), (error: unknown) =>
      error instanceof AppError && error.appCode === 'validation_failed'
      && error.message === '无法确定唯一锁文件，请明确项目包管理器或选择手动准备环境');
    assert.equal(calls.length, 0);
    writeFileSync(manifestFile, JSON.stringify({ name: 'fixture', version: '1.0.0', packageManager: 'npm@10.0.0' }));
    writeFileSync(join(workspace, 'package-lock.json'), JSON.stringify({ name: 'fixture', lockfileVersion: 3 }));
    const versionRunner: DeliveryProcess = {
      run: async (command: string): Promise<DeliveryProcessResult> => {
        calls.push(command);
        return { exitCode: 0, canceled: false, reason: 'completed', output: command.endsWith(' --version') ? '10.0.0\n' : 'prepared\n' };
      },
    };
    const validManager = new DeliveryEnvironmentManager(join(root, 'environment'), versionRunner);
    const validEnvironment = await validManager.create('attempt-b', 'lockfile', signal);
    try {
      await validManager.prepare(workspace, validEnvironment, signal);
      assert.equal(calls.length, 2);
      assert.match(calls[0]!, / --version$/);
      assert.equal(calls[1], 'npm ci');
      assert.deepEqual(validEnvironment.preparation, {
        command: 'npm ci', exitCode: 0, reason: 'completed', output: 'prepared\n',
      });
    } finally {
      validManager.release(validEnvironment);
    }
    // Manual preparation and absent manifests remain explicit no-ops even if another manifest exists.
    const manual = await manager.create('attempt-manual', 'manual', signal);
    const absentRoot = join(root, 'absent');
    mkdirSync(absentRoot);
    try {
      const before = calls.length;
      await manager.prepare(workspace, manual, signal);
      await manager.prepare(absentRoot, environment, signal);
      assert.equal(calls.length, before);
    } finally {
      manager.release(manual);
    }
  } finally {
    manager.release(environment);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('package manifest syntax error follows the application locale and restores it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-delivery-manifest-locale-'));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'package.json'), 'not-json-manifest-marker');
  const manager = new DeliveryEnvironmentManager(join(root, 'environment'));
  const environment = await manager.create('attempt-en', 'lockfile', new AbortController().signal);
  const locale = AppText.locale;
  try {
    AppText.setLocale('en');
    await assert.rejects(manager.prepare(workspace, environment, new AbortController().signal), (error: unknown) =>
      error instanceof AppError && error.appCode === 'validation_failed'
      && error.message === 'package.json is not valid JSON; fix the project manifest');
    assert.equal(environment.preparation, undefined);
  } finally {
    AppText.setLocale(locale);
    manager.release(environment);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

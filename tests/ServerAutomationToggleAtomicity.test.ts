import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { RoutineScheduler } from '../src/apps/daemon/RoutineScheduler.ts';
import { ServerAutomations } from '../src/apps/server/services/ServerAutomations.ts';

test('server automation toggle keeps persisted data intact when the store has a cross-scope name conflict', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-automation-toggle-conflict-'));
  try {
    const file = join(dir, 'routines.json');
    const createdAt = '2026-12-22T00:00:00.000Z';
    const shared = {
      name: 'shared-automation',
      prompt: 'inspect',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 5 },
      enabled: true,
      createdAt,
    };
    const original = JSON.stringify({ routines: [
      { ...shared, id: 'server-task', scope: 'server', lastRun: 1700000000000 },
      { ...shared, id: 'daemon-task', scope: 'daemon' },
    ] }, null, 2);
    writeFileSync(file, original, 'utf8');
    const scheduler = new RoutineScheduler(file);
    const automations = new ServerAutomations(scheduler, undefined, () => Date.parse('2026-12-22T01:00:00.000Z'));
    assert.equal(automations.get('server-task')?.enabled, true);
    assert.equal(automations.list().length, 1);
    assert.equal(scheduler.list().length, 2);

    assert.throws(
      () => automations.setEnabled('server-task', false),
      (error: unknown) => error instanceof Error && error.message === 'Routine name exists in another scope: shared-automation',
    );
    assert.equal(readFileSync(file, 'utf8'), original, 'failed toggle must not remove or rewrite either scope');
    assert.equal(automations.get('server-task')?.enabled, true, 'server task remains enabled after rejected conflict');
    assert.equal(scheduler.list().length, 2, 'both persisted scopes remain visible after conflict');
    assert.equal(scheduler.list().find((routine) => routine.id === 'daemon-task')?.enabled, true);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('server automation toggle updates in place, preserves lastRun and durable scheduler scope isolation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-automation-toggle-in-place-'));
  try {
    const file = join(dir, 'routines.json');
    const t0 = Date.parse('2026-12-22T00:00:00.000Z');
    const scheduler = new RoutineScheduler(file);
    const automations = new ServerAutomations(scheduler, undefined, () => t0);
    const created = automations.create({ name: 'every-five', prompt: 'check', intervalMinutes: 5 });
    automations.markRun(created.id);
    const lastRun = JSON.parse(readFileSync(file, 'utf8')) as { routines: Array<{ lastRun: number }> };
    assert.equal(lastRun.routines[0]?.lastRun, t0, 'markRun persists timestamp before toggle');

    const disabled = automations.setEnabled(created.id, false);
    assert.equal(disabled?.enabled, false);
    assert.equal(disabled?.lastRunAt, new Date(t0).toISOString());
    assert.deepEqual(automations.due(t0 + 10 * 60_000), [], 'disabled task is not due');
    const storedDisabled = JSON.parse(readFileSync(file, 'utf8')) as {
      routines: Array<{ id: string; scope: string; enabled: boolean; lastRun: number; prompt: string }>;
    };
    assert.equal(storedDisabled.routines.length, 1);
    assert.equal(storedDisabled.routines[0]?.id, created.id);
    assert.equal(storedDisabled.routines[0]?.scope, 'server');
    assert.equal(storedDisabled.routines[0]?.enabled, false);
    assert.equal(storedDisabled.routines[0]?.lastRun, t0);
    assert.equal(storedDisabled.routines[0]?.prompt, 'check');

    const enabled = automations.setEnabled(created.id, true);
    assert.equal(enabled?.enabled, true);
    assert.equal(enabled?.lastRunAt, new Date(t0).toISOString());
    assert.deepEqual(automations.due(t0 + 4 * 60_000), [], 'enabling must not reset the previous run timestamp');
    assert.deepEqual(automations.due(t0 + 5 * 60_000).map((item) => item.id), [created.id]);
    const reopened = new ServerAutomations(new RoutineScheduler(file), undefined, () => t0);
    assert.deepEqual(reopened.list(), automations.list(), 'durable row round-trips without a delete window');
    assert.equal(automations.setEnabled('missing', false), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

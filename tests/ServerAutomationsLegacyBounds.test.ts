import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { RoutineScheduler } from '../src/apps/daemon/RoutineScheduler.ts';
import { ServerAutomations } from '../src/apps/server/services/ServerAutomations.ts';

function isolated(label: string): string {
  return mkdtempSync(join(tmpdir(), `attestkern-automations-legacy-${label}-`));
}

test('legacy automation import retains only valid 5-1440 minute intervals and does not insert rejected records', () => {
  const root = isolated('interval');
  try {
    const dir = join(root, 'case');
    mkdirSync(dir);
    const legacy = join(dir, 'automations.json');
    const target = join(dir, 'routines.json');
    const t0 = Date.parse('2026-12-22T01:00:00.000Z');
    const bad = [-5, 0, 0.5, 4, 1441, 1e309];
    const raw = JSON.stringify({ automations: [
      { id: 'legacy-bad', name: 'bad-interval', prompt: 'never schedule', intervalMinutes: 5, enabled: true, createdAt: new Date(t0).toISOString() },
    ] });
    for (const minutes of bad) {
      writeFileSync(legacy, JSON.stringify({
        automations: [
          { id: 'legacy-valid', name: 'valid-interval', prompt: 'still works', intervalMinutes: 30, enabled: true, createdAt: new Date(t0 - 60_000).toISOString(), lastRunAt: new Date(t0 - 10_000).toISOString() },
          { id: `legacy-${minutes}`, name: `invalid-${minutes}`, prompt: 'skip me', intervalMinutes: minutes, enabled: true, createdAt: new Date(t0).toISOString() },
        ],
      }), 'utf8');
      const scheduler = new RoutineScheduler(target);
      const automations = new ServerAutomations(scheduler, legacy, () => t0);
      assert.deepEqual(automations.list().map((item) => item.id), ['legacy-valid'], String(minutes));
      assert.deepEqual(scheduler.list().map((routine) => routine.id), ['legacy-valid'], String(minutes));
      assert.equal(automations.get('legacy-bad'), undefined);
      assert.deepEqual(automations.due(t0 + 10 * 60_000), [], 'valid imported record keeps lastRun and is not yet due');
      assert.deepEqual(automations.due(t0 + 30 * 60_000 - 10_001), [], 'imported lastRun starts the 30 minute interval');
      assert.deepEqual(automations.due(t0 + 30 * 60_000 - 10_000).map((item) => item.id), ['legacy-valid']);
      assert.equal(existsSync(legacy), false);
      assert.equal(existsSync(`${legacy}.migrated`), true);
    }
    const boundDir = join(root, 'bounds');
    mkdirSync(boundDir);
    const boundLegacy = join(boundDir, 'automations.json');
    writeFileSync(boundLegacy, raw, 'utf8');
    const bounds = new RoutineScheduler(join(boundDir, 'routines.json'));
    const store = new ServerAutomations(bounds, boundLegacy, () => t0);
    assert.deepEqual(store.list().map((item) => item.id), ['legacy-bad'], 'valid lower bound legacy record survives');
    assert.deepEqual(bounds.list().map((routine) => routine.id), ['legacy-bad']);
    assert.throws(() => store.create({ name: 'new', prompt: 'x', intervalMinutes: 4.5 }), /5–1440/u);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('duplicate legacy IDs import once idempotently and do not repeat writes on restart', () => {
  const root = isolated('duplicate');
  try {
    const legacy = join(root, 'automations.json');
    const target = join(root, 'routines.json');
    const t0 = Date.parse('2026-12-22T02:00:00.000Z');
    const first = { id: 'legacy-dup', name: 'first-name', prompt: 'first', intervalMinutes: 15, enabled: true, createdAt: new Date(t0).toISOString() };
    const second = { ...first, name: 'second-name', prompt: 'second', intervalMinutes: 25 };
    writeFileSync(legacy, JSON.stringify({ automations: [first, second, { id: 'legacy-other', name: 'two', prompt: 'other', intervalMinutes: 30, enabled: false, createdAt: new Date(t0).toISOString() }] }), 'utf8');
    const scheduler = new RoutineScheduler(target);
    const store = new ServerAutomations(scheduler, legacy, () => t0);
    assert.deepEqual(store.list().map((item) => [item.id, item.name, item.intervalMinutes]), [
      ['legacy-dup', 'first-name', 15],
      ['legacy-other', 'two', 30],
    ]);
    assert.equal(store.get('legacy-dup')?.prompt, 'first');
    assert.equal(existsSync(legacy), false);
    assert.equal(existsSync(`${legacy}.migrated`), true);
    const persisted = JSON.parse(readFileSync(target, 'utf8')) as { routines: Array<{ id: string; name: string; schedule: { minutes: number }; prompt: string }> };
    assert.deepEqual(persisted.routines.map((routine) => [routine.id, routine.name, routine.schedule.minutes, routine.prompt]), [
      ['legacy-dup', 'first-name', 15, 'first'],
      ['legacy-other', 'two', 30, 'other'],
    ]);
    // A migrated legacy file cannot reappear as another import source or change the existing rows.
    const restarted = new ServerAutomations(new RoutineScheduler(target), legacy, () => t0);
    assert.deepEqual(restarted.list(), store.list());
    assert.equal(restarted.delete('legacy-dup'), true);
    assert.deepEqual(scheduler.list().map((routine) => routine.id), ['legacy-other']);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

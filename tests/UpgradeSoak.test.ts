import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'vitest';
import { SoakRunner } from '../scripts/release/SoakRunner.ts';
import { UpgradeVerifier } from '../scripts/release/UpgradeVerifier.ts';

test('oldest supported storage schema upgrades to latest and restores only validated rollback evidence', async () => {
  const report = await new UpgradeVerifier(resolve(import.meta.dirname, '..')).verify();
  assert.equal(report.ok, true);
  assert.equal(report.upgradedSchemaVersion, 3);
  assert.equal(report.migrationsApplied, 2);
  assert.equal(report.rollbackBackupVerified, true);
  assert.equal(report.restoredStateVerified, true);
  assert.equal(report.futureSchemaRejected, true);
});

test('bounded soak reopens real SQLite each cycle and never replays a running operation', async () => {
  const report = await new SoakRunner().run({ iterations: 3, maxSessions: 4 });
  assert.equal(report.ok, true);
  assert.equal(report.iterations, 3);
  assert.equal(report.recoveredRunningOperations, 3);
  assert.equal(report.persistedTerminalOperations, 3);
  assert.ok(report.observedMaxSessions > 0 && report.observedMaxSessions <= 4);
  assert.ok(report.memory.rssPeakBytes > 0);
  assert.match(report.scope, /not a full 24-hour acceptance/u);
});

test('soak rejects zero iterations instead of reporting an empty pass', async () => {
  await assert.rejects(() => new SoakRunner().run({ iterations: 0 }), /positive integer/u);
});

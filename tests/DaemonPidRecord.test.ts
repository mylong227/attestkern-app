import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { DaemonController } from '../src/apps/daemon/DaemonController.ts';
import { DaemonPidRecord } from '../src/apps/server/services/DaemonPidRecord.ts';
import { DaemonStatusProbe } from '../src/apps/server/services/DaemonStatusProbe.ts';

test('canonical legacy and timestamped PID records stay readable through the shared decoder', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-daemon-pid-'));
  const file = join(root, 'daemon.pid');
  const pid = process.pid;
  try {
    const cases: Array<[string, { readonly pid: number; readonly startedAt?: number }]> = [
      [`${pid}`, { pid }],
      [` \n${pid}\r\n`, { pid }],
      [JSON.stringify({ pid }), { pid }],
      [JSON.stringify({ pid, startedAt: 1_700_000_000_000 }), { pid, startedAt: 1_700_000_000_000 }],
    ];
    for (const [text, expected] of cases) {
      writeFileSync(file, text, 'utf8');
      assert.deepEqual(DaemonPidRecord.read(file), expected, text);
      assert.deepEqual(new DaemonStatusProbe({ pidFile: file }).status(), { running: true, pid }, text);
      assert.deepEqual(new DaemonController({ pidFile: file }).status(), { running: true, pid }, text);
      assert.equal(readFileSync(file, 'utf8'), text, 'probing must not rewrite the PID file');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('malformed or out-of-range PID records are not treated as running processes', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-daemon-pid-bad-'));
  const file = join(root, 'daemon.pid');
  const pid = process.pid;
  try {
    const bad = [
      `${pid}garbage`, `${pid}.5`, `${pid} extra`, `+${pid}`, `0${pid}`, 'abc', '0', '-7',
      '9'.repeat(400), 'null', '[]', '{truncated-pid-record',
      JSON.stringify({ pid: process.pid, startedAt: 'not-a-timestamp' }),
      JSON.stringify({ pid: process.pid, startedAt: null }),
      JSON.stringify({ pid: process.pid, startedAt: 123.5 }),
      JSON.stringify({ pid: process.pid, startedAt: -1 }),
      JSON.stringify({ pid: String(process.pid) }),
      JSON.stringify({ pid: 2_147_483_648 }),
      JSON.stringify({ pid: Number.MAX_SAFE_INTEGER }),
      `${JSON.stringify({ pid: process.pid })} trailing`,
    ];
    for (const text of bad) {
      writeFileSync(file, text, 'utf8');
      assert.equal(DaemonPidRecord.read(file), undefined, text);
      assert.deepEqual(new DaemonStatusProbe({ pidFile: file }).status(), { running: false }, text);
      assert.deepEqual(new DaemonController({ pidFile: file }).status(), { running: false }, text);
      assert.equal(readFileSync(file, 'utf8'), text, 'probing a malformed record must preserve its bytes');
    }
    assert.equal(DaemonPidRecord.read(join(root, 'missing.pid')), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('daemon stop refuses a malformed identity record for a live PID instead of signalling it', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-daemon-stop-pid-'));
  const file = join(root, 'daemon.pid');
  try {
    // The live process id is always present; an invalid timestamp must fail closed, not fall back to signalling it.
    for (const value of ['not-a-timestamp', null, 12.5, -1]) {
      const text = JSON.stringify({ pid: process.pid, startedAt: value });
      writeFileSync(file, text, 'utf8');
      const controller = new DaemonController({ pidFile: file });
      assert.equal(controller.status().running, false, text);
      assert.equal(controller.stop(), false, text);
      assert.equal(existsSync(file), false, 'stale unreadable records are still removed like missing PIDs');
      assert.doesNotThrow(() => process.kill(process.pid, 0), 'the live process must not be signalled');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

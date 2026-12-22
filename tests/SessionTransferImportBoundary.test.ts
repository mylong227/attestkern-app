import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { SessionCommand } from '../src/apps/cli/SessionCommand.ts';
import { SessionTransfer } from '../src/apps/cli/SessionTransfer.ts';
import { JsonlStorage } from '../src/host/kernel/adapters-misc.ts';
import type { SessionEvent } from '../src/host/kernel/contracts.ts';

const TARGET_WORKSPACE = 'D:/work/import-target';
const TARGET_SESSION = 'sess_import_target';

test('attestkern envelope rejects malformed and unknown event entries with one fixed import error', () => {
  const marker = 'session-transfer-secret-marker';
  const base = { id: 'old', sessionId: 'old-session', timestamp: '2026-12-22T00:00:00.000Z' };
  const malformed = [
    null,
    7,
    `"${marker}"`,
    [marker],
    { ...base, type: 'user' },
    { ...base, type: 'unexpected-event-type', payload: { content: marker } },
    { ...base, type: 'user', payload: { content: marker }, seq: -1 },
    { ...base, type: 'user', payload: { content: marker }, seq: 1.5 },
    { ...base, type: 'session_meta', payload: { workspace: marker }, seq: -1 },
  ];
  for (const event of malformed) {
    assert.throws(
      () => SessionTransfer.parseImport(
        JSON.stringify({ format: SessionTransfer.FORMAT, events: [event] }),
        { workspace: TARGET_WORKSPACE, sessionId: TARGET_SESSION },
      ),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, 'attestkern 信封含无效会话事件（文件损坏或被截断）');
        assert.equal(error.message.includes(marker), false);
        return true;
      },
    );
  }
  // Existing malformed envelope/missing-field boundaries stay distinct.
  assert.throws(
    () => SessionTransfer.parseImport(
      JSON.stringify({ format: SessionTransfer.FORMAT, events: marker }),
      { workspace: TARGET_WORKSPACE, sessionId: TARGET_SESSION },
    ),
    /attestkern 信封缺 events 数组/u,
  );
  assert.throws(() => SessionTransfer.parseImport('', { workspace: TARGET_WORKSPACE, sessionId: TARGET_SESSION }), /导入文件为空/u);
});

test('session_meta payload arrays and scalars do not spill indexed fields into imported events; valid metadata keeps fields with workspace rebased', () => {
  const timestamp = '2026-12-22T00:00:00.000Z';
  for (const payload of [['array-first', 'array-second'], 'scalar-payload', 41, true, null]) {
    const result = SessionTransfer.parseImport(
      JSON.stringify({
        format: SessionTransfer.FORMAT,
        events: [{ id: 'old', sessionId: 'old', timestamp, type: 'session_meta', payload }],
      }),
      { workspace: TARGET_WORKSPACE, sessionId: TARGET_SESSION },
    );
    assert.deepEqual(result.events, [{
      id: 'evt_imp0001', sessionId: TARGET_SESSION, timestamp, type: 'session_meta', payload: { workspace: TARGET_WORKSPACE },
    }]);
    assert.equal(result.skipped, 0);
    assert.equal(result.source, 'attestkern');
  }
  const result = SessionTransfer.parseImport(
    JSON.stringify({
      format: SessionTransfer.FORMAT,
      events: [{
        id: 'old-meta', sessionId: 'old', timestamp, type: 'session_meta',
        payload: { workspace: 'D:/old', label: 'kept', nested: { flag: true, count: 3 } },
      }],
    }),
    { workspace: TARGET_WORKSPACE, sessionId: TARGET_SESSION },
  );
  assert.deepEqual(result.events[0]?.payload, {
    workspace: TARGET_WORKSPACE, label: 'kept', nested: { flag: true, count: 3 },
  });
});

test('real SDK storage round-trip preserves valid exported events, rewrites identity, and reads them back', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-session-import-roundtrip-'));
  try {
    const storage = new JsonlStorage(root);
    const original: SessionEvent[] = [
      {
        id: 'orig-1', type: 'session_meta', sessionId: 'orig-session', timestamp: '2026-12-22T00:00:00.000Z',
        seq: 0, payload: { workspace: 'D:/old', label: 'kept' },
      },
      {
        id: 'orig-2', type: 'user', sessionId: 'orig-session', timestamp: '2026-12-22T00:00:01.000Z',
        seq: 1, payload: { content: 'hello imported session' },
      },
      {
        id: 'orig-3', type: 'tool_call', sessionId: 'orig-session', timestamp: '2026-12-22T00:00:02.000Z',
        seq: 2, payload: { callId: 'call-1', tool: 'fs.read', args: { path: 'src/a.ts' } },
      },
      {
        id: 'orig-4', type: 'model', sessionId: 'orig-session', timestamp: '2026-12-22T00:00:03.000Z',
        seq: 3, payload: { usage: { input: 10, output: 4 }, nested: [true, null, 'kept'] },
      },
    ];
    await storage.save('orig-session', original);
    const originalPath = join(root, 'orig-session.jsonl');
    const originalBytes = readFileSync(originalPath);
    const envelope = await SessionTransfer.exportSession(storage, 'orig-session');
    const text = JSON.stringify(envelope);
    assert.equal(text.includes('"eventCount":4'), true);

    const parsed = SessionTransfer.parseImport(text, {
      workspace: TARGET_WORKSPACE,
      sessionId: TARGET_SESSION,
    });
    assert.equal(parsed.source, 'attestkern');
    assert.equal(parsed.events.length, 4);
    assert.deepEqual(parsed.events.map((event) => event.id), ['evt_imp0001', 'evt_imp0002', 'evt_imp0003', 'evt_imp0004']);
    assert.equal(parsed.events.every((event) => event.sessionId === TARGET_SESSION), true);
    assert.deepEqual(parsed.events[0]?.payload, { workspace: TARGET_WORKSPACE, label: 'kept' });
    assert.deepEqual(parsed.events[3]?.payload, { usage: { input: 10, output: 4 }, nested: [true, null, 'kept'] });
    assert.equal('seq' in (parsed.events[1] ?? {}), false, 'non-meta seq is reassigned away as before');

    const saved = await SessionTransfer.importSession(storage, parsed.events, TARGET_SESSION);
    assert.deepEqual(saved, { sessionId: TARGET_SESSION, count: 4 });
    assert.deepEqual(readFileSync(originalPath), originalBytes, 'source session storage bytes remain unchanged');
    const loaded = await storage.load(TARGET_SESSION);
    assert.deepEqual(loaded, parsed.events, 'kernel JsonlStorage validates and reads back the imported session');
    assert.equal(existsSync(join(root, `${TARGET_SESSION}.jsonl`)), true);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('session import CLI returns a readable failure for malformed event entries and writes no session file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-session-import-cli-'));
  try {
    const input = join(root, 'bad-envelope.json');
    const storeDir = join(root, 'store');
    const marker = 'cli-session-import-secret';
    writeFileSync(input, JSON.stringify({
      format: SessionTransfer.FORMAT,
      events: [{ id: 'old', sessionId: 'old', timestamp: '2026-12-22T00:00:00.000Z', type: 'user', payload: { content: marker }, seq: -1 }],
    }), 'utf8');
    const originalStdout = process.stdout.write;
    const originalStderr = process.stderr.write;
    let stdout = '';
    let stderr = '';
    process.stdout.write = ((chunk: string | Uint8Array): boolean => {
      stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array): boolean => {
      stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stderr.write;
    try {
      const code = await new SessionCommand().run(['import', input, '--storage-dir', storeDir]);
      assert.equal(code, 1);
      assert.equal(stderr, '✗ 导入失败：attestkern 信封含无效会话事件（文件损坏或被截断）\n');
      assert.equal(stderr.includes(marker), false);
      assert.equal(stdout, '');
      assert.equal(existsSync(storeDir) && readdirSync(storeDir).length > 0, false, 'rejected import writes no session archive');
    } finally {
      process.stdout.write = originalStdout;
      process.stderr.write = originalStderr;
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

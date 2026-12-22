import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { SessionArchive } from '../src/apps/server/services/session/SessionArchive.ts';
import { SessionWorkspaceAssigner } from '../src/apps/server/services/session/SessionWorkspaceAssigner.ts';
import { WorkspaceIdentity } from '../src/host/kernel/util.ts';

test('workspace assignment skips malformed session_meta payloads and appends a clean readable marker', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-assign-payload-'));
  try {
    const target = join(dir, 'assigned-workspace');
    const normalized = WorkspaceIdentity.normalize(target);
    const timestamp = '2026-11-06T00:00:00.000Z';
    const corrupt = '{"type":"session_meta","payload":';
    const userLine = '{"type":"user", "payload":{"content":"keep this spacing"}}';
    const archive = new SessionArchive({
      workspaceRoot: () => dir,
      storageLocation: () => dir,
      configuredStorageDir: () => undefined,
    });
    const payloads: readonly [string, unknown][] = [
      ['string', 'untrusted-assignment-marker'],
      ['array', ['first-entry', 'second-entry']],
      ['number', 41],
      ['boolean', true],
    ];
    for (const [label, payload] of payloads) {
      const sessionId = `malformed-${label}`;
      const malformedMeta = JSON.stringify({ type: 'session_meta', timestamp, payload });
      const file = join(dir, `${sessionId}.jsonl`);
      writeFileSync(file, [corrupt, malformedMeta, userLine].join('\n') + '\n', 'utf8');
      assert.deepEqual(SessionWorkspaceAssigner.assign(dir, sessionId, target), { ok: true, workspace: normalized }, label);
      const after = readFileSync(file, 'utf8');
      const nonEmpty = after.split('\n').filter((line) => line !== '');
      assert.deepEqual(nonEmpty.slice(0, 3), [corrupt, malformedMeta, userLine], `${label}: skipped and unrelated lines must remain verbatim`);
      assert.equal(nonEmpty.length, 4, `${label}: one fallback metadata record must be appended`);
      const appended = JSON.parse(nonEmpty[3]!) as { type?: unknown; timestamp?: unknown; payload?: unknown; [key: string]: unknown };
      assert.deepEqual(Object.keys(appended).sort(), ['payload', 'timestamp', 'type'], label);
      assert.equal(appended.type, 'session_meta', label);
      assert.equal(typeof appended.timestamp, 'string', label);
      assert.ok(Number.isFinite(Date.parse(String(appended.timestamp))), label);
      assert.deepEqual(appended.payload, { workspace: normalized }, `${label}: malformed payload fields must not be spread into the marker`);
      const listed = await archive.list(false, '*') as {
        sessions: ReadonlyArray<{ readonly sessionId: string; readonly workspace?: unknown }>;
      };
      const row = listed.sessions.find((session) => session.sessionId === sessionId);
      assert.equal(row?.workspace, normalized, `${label}: the appended marker makes the archive assignable and listable`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('workspace assignment patches a later valid metadata object in place and leaves malformed candidates and other events untouched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-assign-in-place-'));
  try {
    const target = join(dir, 'assigned-workspace');
    const normalized = WorkspaceIdentity.normalize(target);
    const malformedMeta = JSON.stringify({ type: 'session_meta', payload: ['bad-entry', 'other-entry'] });
    const validRaw = '{"type":"session_meta", "payload":{"workspace":"D:/old","label":"keep", "nested":{"x":1}},"timestamp":"2026-11-06T00:00:00.000Z","custom":["unchanged"]}';
    const userLine = '{"type": "user", "payload":{"content":"question"}}';
    const trailingLine = '{"type":"model","payload":{"usage":123}}';
    const file = join(dir, 'mixed.jsonl');
    writeFileSync(file, [malformedMeta, validRaw, userLine, trailingLine].join('\n') + '\n', 'utf8');
    assert.deepEqual(SessionWorkspaceAssigner.assign(dir, 'mixed', target), { ok: true, workspace: normalized });
    const lines = readFileSync(file, 'utf8').split('\n');
    assert.equal(lines.length, 5, 'in-place patching must not append a duplicate marker or trailing content');
    assert.equal(lines[0], malformedMeta, 'malformed metadata with an array payload must stay verbatim');
    assert.equal(lines[2], userLine);
    assert.equal(lines[3], trailingLine);
    assert.equal(lines[4], '', 'the original trailing newline must be preserved');
    const parsed = JSON.parse(lines[1]!) as { [key: string]: unknown };
    assert.deepEqual(parsed, {
      type: 'session_meta',
      payload: { workspace: normalized, label: 'keep', nested: { x: 1 } },
      timestamp: '2026-11-06T00:00:00.000Z',
      custom: ['unchanged'],
    });
    assert.equal(lines[1]!.includes('bad-entry'), false);
    assert.equal(lines[1]!.includes('other-entry'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('workspace assignment still applies valid object edits and fills absent or null payloads without touching rejected targets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-assign-compatible-'));
  try {
    const target = join(dir, 'assigned-workspace');
    const normalized = WorkspaceIdentity.normalize(target);
    const timestamp = '2026-11-06T00:00:00.000Z';
    const userLine = '{"type":"user","payload":{"content":"question"}}';
    for (const [label, meta] of [
      ['missing', { type: 'session_meta', timestamp }],
      ['null', { type: 'session_meta', timestamp, payload: null }],
      ['object', { type: 'session_meta', timestamp, payload: { workspace: 'D:/old', label: 'kept', extra: { a: 1 } } }],
    ] as const) {
      const file = join(dir, `${label}.jsonl`);
      writeFileSync(file, [JSON.stringify(meta), userLine].join('\n') + '\n', 'utf8');
      assert.deepEqual(SessionWorkspaceAssigner.assign(dir, label, target), { ok: true, workspace: normalized }, label);
      const lines = readFileSync(file, 'utf8').split('\n');
      assert.equal(lines.length, 3, `${label}: metadata is patched in place`);
      assert.equal(lines[1], userLine, `${label}: later events keep their exact bytes`);
      const updated = JSON.parse(lines[0]!) as { type?: unknown; timestamp?: unknown; payload?: unknown };
      assert.equal(updated.type, 'session_meta', label);
      assert.equal(updated.timestamp, timestamp, label);
      const expectedPayload = label === 'object' ? { workspace: normalized, label: 'kept', extra: { a: 1 } } : { workspace: normalized };
      assert.deepEqual(updated.payload, expectedPayload, label);
    }
    const badFile = join(dir, 'missing.jsonl');
    const original = `${JSON.stringify({ type: 'session_meta', payload: 'raw-payload-marker' })}\n`;
    writeFileSync(badFile, original, 'utf8');
    assert.deepEqual(SessionWorkspaceAssigner.assign(dir, 'missing', '   '), { ok: false, error: 'invalid_workspace' });
    assert.equal(readFileSync(badFile, 'utf8'), original, 'invalid target must fail before rewriting malformed metadata');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';
import { SessionCommand } from '../src/apps/cli/SessionCommand.ts';
import { SessionArchive } from '../src/apps/server/services/session/SessionArchive.ts';
import { SessionFileScanner } from '../src/apps/server/services/session/SessionFileScanner.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

test('session scanner rejects top-level JSON arrays and drops array payloads while preserving nested object payload values', () => {
  const marker = 'scanner-shape-marker';
  for (const line of ['[]', '[1,2]', `["${marker}"]`, 'null', '7', 'true', `"${marker}"`, '', '   ']) {
    assert.equal(SessionFileScanner.parseLine(line), undefined, line);
  }
  const payloadArray = SessionFileScanner.parseLine(JSON.stringify({
    type: 'user',
    timestamp: '2026-12-22T00:00:00.000Z',
    payload: [marker, { content: marker }],
  }));
  assert.deepEqual(payloadArray, { type: 'user', timestamp: '2026-12-22T00:00:00.000Z' });
  assert.equal(Object.prototype.hasOwnProperty.call(payloadArray, 'payload'), false);
  for (const payload of [null, 'text payload', 9, true]) {
    const parsed = SessionFileScanner.parseLine(JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-22T00:00:00.000Z',
      payload,
    }));
    assert.deepEqual(parsed, { type: 'assistant', timestamp: '2026-12-22T00:00:00.000Z' }, String(payload));
  }
  // A malformed embedded value does not hide other valid events in the same file.
  const lines = [
    '[]',
    JSON.stringify({ type: 'model', timestamp: '2026-12-22T00:00:00.000Z', payload: [marker] }),
    '{broken',
    JSON.stringify({
      type: 'model',
      timestamp: '2026-12-22T00:00:00.000Z',
      payload: { model: 'alpha', usage: { promptTokens: 7, completionTokens: 2 }, tags: ['nested-array-kept'] },
    }),
  ];
  const parsed = lines.map((line) => SessionFileScanner.parseLine(line)).filter((event) => event !== undefined);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], { type: 'model', timestamp: '2026-12-22T00:00:00.000Z' });
  assert.equal(Object.prototype.hasOwnProperty.call(parsed[0], 'payload'), false);
  assert.deepEqual(parsed[1]?.payload, {
    model: 'alpha', usage: { promptTokens: 7, completionTokens: 2 }, tags: ['nested-array-kept'],
  });
});

test('session list marks non-object JSON lines and invalid sessionId shapes as unreadable and keeps the filename fallback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-session-list-shape-'));
  try {
    const marker = 'list-shape-secret-marker';
    const malformed: readonly [string, string][] = [
      ['plain', `not-json-${marker}`],
      ['truncated', `{"sessionId":"${marker}"`],
      ['array', `["${marker}"]`],
      ['empty-array', '[]'],
      ['null', 'null'],
      ['number', '7'],
      ['boolean', 'true'],
      ['string', `"${marker}"`],
      ['object-number', `{"sessionId":7,"secret":"${marker}"}`],
      ['object-array', `{"sessionId":["${marker}"]}`],
      ['object-nested', `{"sessionId":{"id":"${marker}"}}`],
      ['object-boolean', '{"sessionId":true}'],
      ['object-null', '{"sessionId":null}'],
      ['object-empty', '{"sessionId":"   "}'],
    ];
    for (const [name, line] of malformed) writeFileSync(join(dir, `${name}.jsonl`), `${line}\n`, 'utf8');
    writeFileSync(join(dir, 'valid.jsonl'), `${JSON.stringify({ type: 'session_meta', sessionId: 'valid-id' })}\n`, 'utf8');
    writeFileSync(join(dir, 'no-id.jsonl'), `${JSON.stringify({ type: 'session_meta', payload: { workspace: dir } })}\n`, 'utf8');
    const chunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array): boolean => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stdout.write);
    const code = await new SessionCommand().run(['list', '--storage-dir', dir]);
    assert.equal(code, 0);
    const output = chunks.join('');
    const rows = new Map(output.trim().split('\n').map((row) => {
      const fields = row.split('\t');
      return [fields[0] ?? '', fields] as const;
    }));
    const markerText = '(首行无法解析)';
    for (const [name] of malformed) {
      const fields = rows.get(name);
      assert.ok(fields !== undefined, `${name}: filename fallback should be shown`);
      assert.equal(fields.length, 4, `${name}: unreadable marker expected`);
      assert.equal(fields[3], markerText, `${name}: expected unreadable marker`);
      assert.match(fields[2] ?? '', /^\d{4}-\d{2}-\d{2}T/u, `${name}: mtime remains in column 3`);
      assert.equal(output.includes(marker), false, `${name}: untrusted text should not be echoed`);
    }
    assert.equal(output.includes('[object Object]'), false);
    assert.equal(rows.get('valid-id')?.length, 3, 'valid string sessionId remains accepted without a marker');
    assert.equal(rows.get('no-id')?.length, 3, 'historical first line without sessionId keeps filename without a marker');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('archive list and usage preserve valid neighboring session summaries and measurements', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-session-scan-shape-'));
  try {
    const stamp = '2026-12-22T00:00:00.000Z';
    writeFileSync(join(dir, 'array-only.jsonl'), `[]\n[1,2]\n["shape-marker"]\n`, 'utf8');
    writeFileSync(join(dir, 'valid-session.jsonl'), `${[
      JSON.stringify({ type: 'session_meta', timestamp: stamp, payload: { model: 'beta', workspace: dir } }),
      JSON.stringify({ type: 'user', timestamp: stamp, payload: { content: 'real user message', tags: ['nested'] } }),
      JSON.stringify({ type: 'model', timestamp: stamp, payload: { model: 'alpha', usage: { promptTokens: 7, completionTokens: 2 } } }),
    ].join('\n')}\n`, 'utf8');
    const archive = new SessionArchive({
      workspaceRoot: () => dir,
      storageLocation: () => dir,
      configuredStorageDir: () => undefined,
    });
    const listed = await archive.list(true, undefined, true) as {
      sessions: Array<{ sessionId: string; label: string; turns: number; updatedAt: string; model?: string }>;
    };
    const valid = listed.sessions.find((session) => session.sessionId === 'valid-session');
    assert.ok(valid !== undefined);
    assert.equal(valid.label, 'real user message');
    assert.equal(valid.turns, 1);
    assert.equal(valid.updatedAt, stamp);
    assert.equal(valid.model, 'beta');
    const arrayOnly = listed.sessions.find((session) => session.sessionId === 'array-only');
    assert.ok(arrayOnly !== undefined);
    assert.equal(arrayOnly.turns, 0);
    assert.equal(arrayOnly.label, '');
    assert.equal(arrayOnly.model, undefined);
    assert.equal(arrayOnly.updatedAt, '');
    const usage = await archive.usage() as {
      byModel: Record<string, { calls: number; prompt: number; completion: number; total: number }>;
      total: { calls: number; prompt: number; completion: number; total: number };
    };
    assert.deepEqual(usage.byModel, { alpha: { calls: 1, prompt: 7, completion: 2, total: 9 } });
    assert.deepEqual(usage.total, { calls: 1, prompt: 7, completion: 2, total: 9 });
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

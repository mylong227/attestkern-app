import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { WorkspaceChanges } from '../src/apps/server/services/WorkspaceChanges.ts';
import type { SessionEvent } from '../src/host/kernel/contracts.ts';

function eventOf(index: number, payload: unknown): SessionEvent {
  return {
    id: `diff-event-${String(index)}`,
    type: 'turn_diff',
    sessionId: 'session-diff',
    timestamp: '2026-12-22T08:00:00.000Z',
    payload,
  } as SessionEvent;
}

function serviceWith(root: string, events: readonly SessionEvent[]): WorkspaceChanges {
  return new WorkspaceChanges({
    workspaceRoot: () => root,
    threadIds: () => ['session-diff'],
    events: async () => events,
  });
}

test('non-git turn-diff parsing skips added content that looks like a file header and keeps hunk boundaries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-turn-diff-content-'));
  try {
    // Read-only through the non-git event fallback; the temporary tree need not be a repository.
    const first = [
      'diff --git a/notes.md b/notes.md',
      'index 1111111..2222222 100644',
      '--- a/notes.md',
      '+++ b/notes.md',
      '@@ -1,3 +1,5 @@',
      ' intro',
      '+++ nested heading', // '+' diff marker followed by content '++ nested heading'.
      '+added after marker',
      '--- quoted removal', // '-' diff marker followed by content '-- quoted removal'.
      '-removed line',
      ' end',
      '@@ -8,1 +10,1 @@',
      '-before',
      '+after',
    ].join('\n');
    writeFileSync(join(root, 'notes.md'), 'placeholder', 'utf8');
    const list = await serviceWith(root, [eventOf(1, { diff: first })]).list({}) as {
      source: string;
      files: Array<{ path: string; status: string; additions: number; deletions: number }>;
    };
    assert.equal(list.source, 'session');
    assert.deepEqual(list.files, [{ path: 'notes.md', status: 'M', additions: 3, deletions: 3 }]);
    assert.equal(list.files.some((file) => file.path === 'nested heading' || file.path === 'quoted removal'), false);
    const patch = await serviceWith(root, [eventOf(1, { diff: first })]).list({ path: 'notes.md' }) as {
      source: string;
      patch: string;
    };
    assert.equal(patch.source, 'session');
    assert.ok(patch.patch.startsWith('+++ b/notes.md\n@@ -1,3 +1,5 @@'), 'section begins at the new-file header, before hunk body');
    assert.ok(patch.patch.includes('\n+++ nested heading\n'), 'header-like added content stays in the notes patch');
    assert.ok(patch.patch.includes('\n--- quoted removal\n'), 'header-like removed content stays in the notes patch');
    assert.ok(patch.patch.includes('\n@@ -8,1 +10,1 @@\n-before\n+after'));
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('deleted turn-diff files use their old path for listing and patch lookup instead of /dev/null', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-turn-diff-deleted-'));
  try {
    const deleted = [
      'diff --git a/obsolete.txt b/obsolete.txt',
      'deleted file mode 100644',
      'index 1111111..0000000',
      '--- a/obsolete.txt',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-first',
      '-second',
    ].join('\n');
    const created = [
      'diff --git a/created.txt b/created.txt',
      'new file mode 100644',
      'index 0000000..2222222',
      '--- /dev/null',
      '+++ b/created.txt',
      '@@ -0,0 +1,2 @@',
      '+fresh',
      '+second fresh line',
    ].join('\n');
    const events = [eventOf(1, { diff: deleted }), eventOf(2, { diff: created })];
    writeFileSync(join(root, 'notes.md'), 'keep unrelated workspace files untouched', 'utf8');
    const before = readFileSync(join(root, 'notes.md'), 'utf8');
    const service = serviceWith(root, events);
    const list = await service.list({}) as {
      files: Array<{ path: string; status: string; additions: number; deletions: number }>;
    };
    assert.deepEqual(list.files, [
      { path: 'obsolete.txt', status: 'M', additions: 0, deletions: 2 },
      { path: 'created.txt', status: 'M', additions: 2, deletions: 0 },
    ]);
    assert.equal(list.files.some((file) => file.path === '/dev/null'), false);
    const removedPatch = await service.list({ path: 'obsolete.txt' }) as { source: string; patch: string };
    assert.equal(removedPatch.source, 'session');
    assert.equal(removedPatch.patch, [
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-first',
      '-second',
    ].join('\n'));
    const addedPatch = await service.list({ path: 'created.txt' }) as { patch: string };
    assert.ok(addedPatch.patch.startsWith('+++ b/created.txt\n@@ -0,0 +1,2 @@'));
    assert.ok(addedPatch.patch.includes('\n+fresh\n'));
    assert.equal((await service.list({ path: '/dev/null' }) as { patch: string }).patch, '');
    assert.equal(readFileSync(join(root, 'notes.md'), 'utf8'), before, 'read-only fallback must not change workspace files');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('non-string or absent turn-diff payloads are ignored without failing valid neighboring events', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-turn-diff-shape-'));
  try {
    const valid = [
      'diff --git a/kept.txt b/kept.txt',
      '--- a/kept.txt',
      '+++ b/kept.txt',
      '@@ -1 +1,2 @@',
      ' keep',
      '+added',
    ].join('\n');
    const service = serviceWith(root, [
      eventOf(1, null),
      eventOf(2, { diff: 7 }),
      eventOf(3, { diff: ['not', 'a', 'patch'] }),
      eventOf(4, { diff: valid }),
    ]);
    const list = await service.list({}) as { files: Array<{ path: string; additions: number; deletions: number }> };
    assert.deepEqual(list.files, [{ path: 'kept.txt', status: 'M', additions: 1, deletions: 0 }]);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

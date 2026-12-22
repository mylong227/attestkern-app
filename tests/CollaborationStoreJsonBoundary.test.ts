import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'vitest';
import { CollaborationStore } from '../src/apps/server/services/collaboration/CollaborationStore.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';

function rawDocument(path: string): unknown {
  const db = new DatabaseSync(path);
  try {
    return db.prepare('SELECT document FROM collaboration WHERE id=1').get()!['document'];
  } finally {
    db.close();
  }
}

function replaceDocument(path: string, value: string): void {
  const db = new DatabaseSync(path);
  try {
    db.prepare('UPDATE collaboration SET document=? WHERE id=1').run(value);
  } finally {
    db.close();
  }
}

test('collaboration store rejects malformed persisted JSON with bounded errors and leaves the document unchanged', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-collab-document-json-'));
  const file = join(root, 'state.sqlite');
  try {
    const initialized = new CollaborationStore(file);
    const original = rawDocument(file);
    assert.equal(typeof original, 'string');
    initialized.close();
    const marker = 'persisted-collaboration-marker-do-not-echo';
    const malformed = [`{${marker}`, `[${marker}`, `{"schema":3,"version":1,"${marker}"`];
    for (const text of malformed) {
      replaceDocument(file, text);
      for (const leased of [false, true]) {
        assert.throws(() => new CollaborationStore(file, leased), (error: unknown) => {
          assert.ok(error instanceof AppError, 'the raw SyntaxError must not escape the store boundary');
          if (!(error instanceof AppError)) return false;
          assert.equal(error.appCode, 'internal');
          assert.equal(error.effect, 'none');
          assert.equal(error.retryable, false);
          assert.equal(error.message, 'Malformed collaboration document');
          assert.equal(error.message.includes(marker), false);
          assert.equal(JSON.stringify(error).includes(marker), false);
          return true;
        });
      }
      assert.equal(rawDocument(file), text, 'failed opens must not rewrite the damaged document');
    }
    // A non-text value in the same column is also a storage shape failure, not a coercion success.
    const blobDb = new DatabaseSync(file);
    try {
      blobDb.exec("UPDATE collaboration SET document=CAST('{}' AS BLOB) WHERE id=1");
    } finally {
      blobDb.close();
    }
    assert.throws(() => new CollaborationStore(file), (error: unknown) =>
      error instanceof AppError && error.appCode === 'internal' && error.effect === 'none' && error.message === 'Malformed collaboration document');
    assert.equal(typeof rawDocument(file) === 'string', false, 'blob document is preserved as a blob');

    replaceDocument(file, String(original));
    const reopened = new CollaborationStore(file, true);
    try {
      assert.equal(reopened.read().version, 1);
      assert.equal(reopened.change(() => 'healthy'), 'healthy');
      assert.equal(reopened.read().version, 2, 'failed opens release their lease and leave a usable store');
    } finally {
      reopened.close();
    }
    const persisted = new CollaborationStore(file, true);
    try {
      assert.equal(persisted.read().version, 2);
    } finally {
      persisted.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('a damaged live collaboration document fails reads and rolls back mutations before bytes are restored', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-collab-live-json-'));
  const file = join(root, 'state.sqlite');
  const store = new CollaborationStore(file);
  try {
    const original = rawDocument(file);
    assert.equal(typeof original, 'string');
    const marker = 'live-collaboration-damage-marker';
    const damaged = `{${marker}`;
    replaceDocument(file, damaged);
    assert.throws(() => store.read(), (error: unknown) =>
      error instanceof AppError && error.appCode === 'internal' && error.effect === 'none'
      && error.retryable === false && error.message === 'Malformed collaboration document'
      && !JSON.stringify(error).includes(marker));
    let mutated = false;
    assert.throws(() => store.change(() => { mutated = true; }, 1), (error: unknown) =>
      error instanceof AppError && error.message === 'Malformed collaboration document');
    assert.equal(mutated, false, 'mutation callback must not run on an undecodable document');
    assert.equal(rawDocument(file), damaged, 'rolled-back change leaves the original damaged bytes for diagnosis');

    replaceDocument(file, String(original));
    assert.equal(store.read().version, 1);
    assert.equal(store.change(() => 'restored', 1), 'restored');
    assert.equal(store.read().version, 2);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

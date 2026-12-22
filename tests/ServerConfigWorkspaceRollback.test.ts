import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { ServerConfigStore } from '../src/apps/server/services/ServerConfigStore.ts';

interface WorkspaceFixture {
  readonly home: string;
  readonly file: string;
  readonly alpha: string;
  readonly beta: string;
  readonly extra: string;
  readonly raw: string;
}

function makeFixture(label: string): WorkspaceFixture {
  const home = mkdtempSync(join(tmpdir(), `attestkern-config-workspace-rollback-${label}-`));
  const alpha = join(home, 'alpha');
  const beta = join(home, 'beta');
  const extra = join(home, 'extra');
  for (const path of [alpha, beta, extra]) mkdirSync(path);
  writeFileSync(join(alpha, 'attestkern.json'), '{}', 'utf8');
  const file = join(home, '.attestkern', 'attestkern.json');
  mkdirSync(join(home, '.attestkern'));
  const raw = JSON.stringify({ workspace: alpha, workspaces: [alpha, beta] });
  writeFileSync(file, raw, 'utf8');
  return { home, file, alpha, beta, extra, raw };
}

function storeOf(home: string, alpha: string): ServerConfigStore {
  return new ServerConfigStore({
    displayConfig: { workspace: alpha },
    autoApprove: false,
    probeProvider: async () => undefined,
    onChanged: () => undefined,
    userHomedir: home,
  });
}

function snapshot(store: ServerConfigStore): { current: string; workspaces: string[] } {
  return { current: store.workspace(), workspaces: store.workspaces().workspaces };
}

function lockConfigForWrite(file: string): () => void {
  const originalMode = statSync(file).mode & 0o777;
  chmodSync(file, 0o444);
  return (): void => {
    chmodSync(file, originalMode | 0o200);
  };
}

test('workspace add, remove and switch roll back in-memory state when config persistence fails', () => {
  const fixture = makeFixture('failed-write');
  const { home, file, alpha, beta, extra, raw } = fixture;
  try {
    const store = storeOf(home, alpha);
    const before = snapshot(store);
    assert.deepEqual(before, { current: alpha, workspaces: [alpha, beta] });
    assert.equal(readFileSync(file, 'utf8'), raw);
    const restorePermissions = lockConfigForWrite(file);
    try {
      const operations: Array<[string, () => unknown]> = [
        ['add', () => store.addWorkspace(extra)],
        ['remove', () => store.removeWorkspace(beta)],
        ['switch', () => store.commitWorkspaceSwitch(extra, alpha)],
      ];
      for (const [label, operation] of operations) {
        assert.throws(operation, (error: unknown) =>
          error instanceof Error && ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? ''), label);
        assert.deepEqual(snapshot(store), before, `${label}: in-memory current/list match pre-failure state`);
        const summary = store.get() as Record<string, unknown>;
        assert.equal(summary['workspace'], alpha, `${label}: config summary uses original current workspace`);
        assert.deepEqual(summary['workspaces'], [alpha, beta], `${label}: config summary retains original list`);
        assert.equal(readFileSync(file, 'utf8'), raw, `${label}: failed write leaves existing config bytes untouched`);
      }
    } finally {
      restorePermissions();
    }
    // Dependency injection can fail without depending on host permission semantics.
    const injected = makeFixture('injected');
    const injectedStore = storeOf(injected.home, injected.alpha);
    const persist = injectedStore.persist.bind(injectedStore);
    let attempts = 0;
    injectedStore.persist = (): void => {
      attempts += 1;
      if (attempts <= 3) throw new Error('injected persistence failure');
      persist();
    };
    const injectedBefore = snapshot(injectedStore);
    for (const operation of [
      () => injectedStore.addWorkspace(injected.extra),
      () => injectedStore.removeWorkspace(injected.beta),
      () => injectedStore.commitWorkspaceSwitch(injected.extra, injected.alpha),
    ]) {
      assert.throws(operation, /injected persistence failure/u);
      assert.deepEqual(snapshot(injectedStore), injectedBefore);
    }
    assert.equal(injectedStore.persist.call !== undefined, true);
    // A persisted mutation can commit normally after earlier failed attempts, and no temp state leaks in memory.
    injectedStore.addWorkspace(injected.extra);
    assert.deepEqual(injectedStore.workspaces().workspaces, [injected.alpha, injected.beta, injected.extra]);
    assert.equal(existsSync(injected.file), true);
    rmSync(injected.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } finally {
    try {
      chmodSync(file, 0o600);
    } catch { /* fixture cleanup; mode may already be writable */ }
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('workspace mutations persist normally and reload after a previous persistence failure', () => {
  const fixture = makeFixture('normal');
  const { home, file, alpha, beta, extra } = fixture;
  try {
    const store = storeOf(home, alpha);
    let failed = true;
    const persist = store.persist.bind(store);
    store.persist = (): void => {
      if (failed) throw new Error('temporary persistence failure');
      persist();
    };
    const original = snapshot(store);
    assert.throws(() => store.addWorkspace(extra), /temporary persistence failure/u);
    assert.deepEqual(snapshot(store), original);
    assert.equal(readFileSync(file, 'utf8'), fixture.raw);
    failed = false;
    store.addWorkspace(extra);
    assert.deepEqual(snapshot(store), { current: alpha, workspaces: [alpha, beta, extra] });
    store.commitWorkspaceSwitch(extra, alpha);
    assert.deepEqual(snapshot(store), { current: extra, workspaces: [extra, alpha, beta] });
    store.removeWorkspace(beta);
    assert.deepEqual(snapshot(store), { current: extra, workspaces: [extra, alpha] });
    const reopened = storeOf(home, alpha);
    assert.deepEqual(reopened.workspaces().workspaces, [alpha, extra], 'persisted list includes both selected and added roots');
    assert.deepEqual(reopened.removeWorkspace(beta).workspaces, [alpha, extra], 'removed workspace stays removed after reopen');
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

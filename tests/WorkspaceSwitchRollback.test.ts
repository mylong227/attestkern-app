import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { ServerServices } from '../src/apps/server/core/ServerServices.ts';
import { ServerConfigStore } from '../src/apps/server/services/ServerConfigStore.ts';
import { ConfigFactory } from '../src/host/kernel/config.ts';
import type { ModelPort, ResolvedConfig } from '../src/host/kernel/contracts.ts';

const mockModel = {
  name: 'mock',
  complete: async () => ({}),
  stream: async function* () {},
} as unknown as ModelPort;

interface SwitchFixture {
  readonly root: string;
  readonly home: string;
  readonly alpha: string;
  readonly beta: string;
  readonly file: string;
  readonly raw: string;
  readonly options: { config: ResolvedConfig };
  readonly configStore: ServerConfigStore;
  readonly calls: string[];
  readonly ownershipRoot: () => string;
  readonly switchWorkspace: (raw: unknown) => unknown;
}

function fixture(
  label: string,
  setup?: (configStore: ServerConfigStore, calls: string[]) => (root: string) => void,
): SwitchFixture {
  const root = mkdtempSync(join(tmpdir(), `attestkern-workspace-switch-rollback-${label}-`));
  const home = join(root, 'home');
  const alpha = join(root, 'alpha');
  const beta = join(root, 'beta');
  for (const dir of [home, alpha, beta]) mkdirSync(dir);
  for (const dir of [alpha, beta]) writeFileSync(join(dir, 'attestkern.json'), '{}', 'utf8');
  const file = join(home, '.attestkern', 'attestkern.json');
  mkdirSync(join(home, '.attestkern'));
  const raw = JSON.stringify({ workspace: alpha, workspaces: [alpha, beta] });
  writeFileSync(file, raw, 'utf8');
  const configStore = new ServerConfigStore({
    displayConfig: { workspace: alpha },
    autoApprove: false,
    probeProvider: async () => undefined,
    onChanged: () => undefined,
    userHomedir: home,
  });
  const initial = ConfigFactory.build({ workspaceRoot: alpha, model: mockModel } as never);
  const options = { config: initial };
  const calls: string[] = [];
  let ownershipRoot = alpha;
  const overrideOwnership = setup?.(configStore, calls);
  const shell = Object.assign(Object.create(ServerServices.prototype), {
    configStore,
    options,
    ownership: {
      switchTo: (next: string): void => {
        if (next === alpha) overrideOwnership?.(next);
        ownershipRoot = next;
      },
    },
    runtime: {
      resolveApprovals: (config: ResolvedConfig) => config.approvals,
      invalidateAgent: (): void => {
        calls.push('agent');
      },
      invalidateGraph: (): void => {
        calls.push('graph');
      },
    },
    events: { eventPort: (): unknown => initial.events },
    modelCatalog: { resolveOverride: (): undefined => undefined },
    hasActiveSessionWork: (): boolean => false,
  }) as ServerServices;
  // Smoke the real config/store collaborators before injecting any failure.
  assert.equal(configStore.requireDirectory(beta), beta);
  assert.equal(initial.workspaceRoot, alpha);
  return {
    root,
    home,
    alpha,
    beta,
    file,
    raw,
    options,
    configStore,
    calls,
    ownershipRoot: () => ownershipRoot,
    switchWorkspace: ServerServices.prototype.switchWorkspace.bind(shell),
  };
}

test('failed workspace switch commit restores runtime config, storage identity, ownership and invalidates new caches', () => {
  const context = fixture('commit', (configStore) => {
    const commit = configStore.commitWorkspaceSwitch.bind(configStore);
    let fail = true;
    configStore.commitWorkspaceSwitch = (root, previous) => {
      if (fail) {
        fail = false;
        throw new Error('injected workspace persistence failure');
      }
      return commit(root, previous);
    };
    return () => undefined;
  });
  try {
    const original = context.options.config;
    assert.equal(existsSync(context.file), true);
    assert.throws(
      () => context.switchWorkspace(context.beta),
      /injected workspace persistence failure/u,
    );
    assert.equal(context.options.config, original, 'restore the exact pre-switch runtime snapshot');
    assert.equal(context.options.config.workspaceRoot, context.alpha);
    assert.equal(context.ownershipRoot(), context.alpha, 'ownership returns to the old root');
    assert.equal(context.configStore.workspace(), context.alpha);
    assert.equal((context.configStore.get() as Record<string, unknown>)['workspace'], context.alpha);
    assert.deepEqual(context.configStore.workspaces().workspaces, [context.alpha, context.beta]);
    assert.equal(readFileSync(context.file, 'utf8'), context.raw, 'failed commit preserves user config bytes');
    assert.deepEqual(context.calls, ['agent', 'graph', 'agent', 'graph'], 'caches are invalidated again after restoring config');
    assert.equal(ServerServices.isWorkspaceSwitchNoop(context.beta, context.configStore.workspace(), context.options.config.workspaceRoot), false,
      'a retry must rebuild the target root rather than take the no-op branch');

    const switched = context.switchWorkspace(context.beta) as { ok: boolean; workspace: string; workspaces: string[] };
    assert.equal(switched.ok, true);
    assert.equal(switched.workspace, context.beta);
    assert.deepEqual([...switched.workspaces].sort(), [context.alpha, context.beta].sort());
    assert.notEqual(context.options.config, original);
    assert.equal(context.options.config.workspaceRoot, context.beta);
    assert.equal(context.ownershipRoot(), context.beta);
    assert.equal(context.configStore.workspace(), context.beta);
    assert.equal((context.configStore.get() as Record<string, unknown>)['workspace'], context.beta);
    // commitWorkspaceSwitch persists local state under the file's workspace section.
    assert.equal(JSON.parse(readFileSync(context.file, 'utf8')).workspace.workspace, context.beta);
    assert.deepEqual(context.calls, ['agent', 'graph', 'agent', 'graph', 'agent', 'graph']);
  } finally {
    rmSync(context.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('ownership rollback conflict is contained after runtime restoration and does not mask the persistence error', () => {
  let rollbackAttempts = 0;
  const context = fixture('ownership-conflict', (configStore) => {
    configStore.commitWorkspaceSwitch = () => {
      throw new Error('original persistence failure');
    };
    return (next) => {
      assert.equal(next, context.alpha);
      rollbackAttempts += 1;
      throw new Error('rollback ownership conflict');
    };
  });
  try {
    const original = context.options.config;
    assert.throws(
      () => context.switchWorkspace(context.beta),
      (error: unknown) => error instanceof Error && error.message === 'original persistence failure',
    );
    assert.equal(rollbackAttempts, 1);
    assert.equal(context.options.config, original);
    assert.equal(context.options.config.workspaceRoot, context.alpha);
    assert.deepEqual(context.calls, ['agent', 'graph', 'agent', 'graph'], 'restoration does not depend on ownership rollback succeeding');
    assert.equal(context.configStore.workspace(), context.alpha);
    assert.equal(readFileSync(context.file, 'utf8'), context.raw);
    // This helper deliberately cannot steal back a lease owned elsewhere; the caller still receives the original failure.
    assert.equal(context.ownershipRoot(), context.beta);
  } finally {
    rmSync(context.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

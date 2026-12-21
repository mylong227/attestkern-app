import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import { RPC } from '@attestkern/app-contracts';
import { createAttestKernel } from '../src/apps/embed/CreateAttestKernel.ts';
import { SessionLeaseManager } from '../src/apps/server/runtime/SessionLeaseManager.ts';
import { RuntimeLease } from '../src/apps/server/runtime/RuntimeLease.ts';
import { WorkspaceOwnership } from '../src/apps/server/runtime/WorkspaceOwnership.ts';
import { WorkspaceOwnershipConflict } from '../src/apps/server/runtime/WorkspaceOwnershipConflict.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { ServerServices } from '../src/apps/server/core/ServerServices.ts';
import { AgentRuntimeHost } from '../src/apps/server/core/AgentRuntimeHost.ts';

const PROBE = fileURLToPath(new URL('./helpers/WorkspaceOwnershipProbe.ts', import.meta.url));

function scratch(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `attestkern-${prefix}-`));
}

function probe(mode: 'workspace' | 'session', root: string, home: string, id?: string): {
  ok: boolean;
  code?: string;
  epoch?: number;
} {
  const output = execFileSync(
    process.execPath,
    [
      '--experimental-transform-types',
      PROBE,
      mode,
      root,
      home,
      ...(id === undefined ? [] : [id]),
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  return JSON.parse(output.trim()) as { ok: boolean; code?: string; epoch?: number };
}

function crashProbe(root: string, home: string, leaseMs: number): void {
  execFileSync(
    process.execPath,
    ['--experimental-transform-types', PROBE, 'workspace-crash', root, home, 'none', String(leaseMs)],
    { encoding: 'utf8', windowsHide: true },
  );
}

test('工作区所有权：同身份冲突、释放后可获取且 fencing epoch 单调递增', () => {
  const root = scratch('owner-root-');
  const home = scratch('owner-home-');
  try {
    const first = new WorkspaceOwnership({ root, home });
    first.acquire();
    const firstEpoch = first.status().epoch;
    assert.ok((firstEpoch ?? 0) > 0);
    const alias = join(root, '.');
    const second = new WorkspaceOwnership({ root: alias, home });
    assert.throws(() => second.acquire(), WorkspaceOwnershipConflict);
    first.release();
    second.acquire();
    assert.ok((second.status().epoch ?? 0) > (firstEpoch ?? 0));
    second.release();
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('切换工作区先取得新锁：冲突保留旧所有权，释放后切换且旧工作区可被接管', () => {
  const rootA = scratch('owner-a-');
  const rootB = scratch('owner-b-');
  const home = scratch('owner-switch-home-');
  try {
    const first = new WorkspaceOwnership({ root: rootA, home });
    const blocker = new WorkspaceOwnership({ root: rootB, home });
    first.acquire();
    blocker.acquire();
    assert.throws(() => first.switchTo(rootB), WorkspaceOwnershipConflict);
    assert.equal(first.status().held, true);
    const canonicalRootA = new WorkspaceOwnership({ root: rootA, home }).currentRoot();
    assert.equal(first.currentRoot().toLowerCase(), canonicalRootA.toLowerCase());
    blocker.release();
    first.switchTo(rootB);
    const oldOwner = new WorkspaceOwnership({ root: rootA, home });
    oldOwner.acquire();
    oldOwner.release();
    first.release();
  } finally {
    for (const path of [rootA, rootB, home]) rmSync(path, { recursive: true, force: true });
  }
});

test('真实子进程：父进程持有时工作区/会话冲突，释放后可接管且 epoch 增长', () => {
  const root = scratch('owner-process-');
  const home = scratch('owner-process-home-');
  try {
    const ownership = new WorkspaceOwnership({ root, home });
    ownership.acquire();
    const blockedWorkspace = probe('workspace', root, home);
    assert.equal(blockedWorkspace.ok, false);
    assert.equal(blockedWorkspace.code, 'workspace_owned');
    const firstEpoch = ownership.status().epoch ?? 0;
    ownership.release();
    const acquiredWorkspace = probe('workspace', root, home);
    assert.equal(acquiredWorkspace.ok, true);
    assert.ok((acquiredWorkspace.epoch ?? 0) > firstEpoch);

    const sessions = new SessionLeaseManager({ home });
    const held = sessions.acquire('sess-cross-process');
    assert.notEqual(held, null);
    const blockedSession = probe('session', root, home, 'sess-cross-process');
    assert.equal(blockedSession.ok, false);
    held!.release();
    const acquiredSession = probe('session', root, home, 'sess-cross-process');
    assert.equal(acquiredSession.ok, true);
    assert.ok((acquiredSession.epoch ?? 0) > held!.epoch);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('真实子进程异常退出：租约过期后可接管，旧 epoch 不阻塞新所有者', async () => {
  const root = scratch('owner-crash-');
  const home = scratch('owner-crash-home-');
  try {
    crashProbe(root, home, 100);
    await new Promise((resolve) => setTimeout(resolve, 160));
    const recovered = new WorkspaceOwnership({ root, home, leaseMs: 100 });
    recovered.acquire();
    assert.equal(recovered.status().held, true);
    assert.ok((recovered.status().epoch ?? 0) > 0);
    recovered.release();
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('fencing：旧持有者被接管后 assertHeld 拒绝，release 不得删除新持有者锁', async () => {
  const root = scratch('owner-fencing-');
  const home = scratch('owner-fencing-home-');
  try {
    const stale = new WorkspaceOwnership({ root, home, leaseMs: 100, heartbeatMs: 10_000 });
    stale.acquire();
    await new Promise((resolve) => setTimeout(resolve, 160));
    const current = new WorkspaceOwnership({ root, home, leaseMs: 100 });
    current.acquire();
    assert.throws(() => stale.assertHeld(), /所有权租约已失效/u);
    stale.release();
    assert.equal(current.status().held, true);
    current.assertHeld();
    current.release();
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('会话 fencing：旧租约被接管后 guard 拒绝并触发丢失回调，release 不影响新锁', async () => {
  const home = scratch('session-fencing-home-');
  try {
    let lost = '';
    const staleManager = new SessionLeaseManager({
      home,
      leaseMs: 100,
      heartbeatMs: 10_000,
      onLost: (sessionId) => { lost = sessionId; },
    });
    const stale = staleManager.acquire('sess_fencing');
    assert.notEqual(stale, null);
    await new Promise((resolve) => setTimeout(resolve, 160));
    const currentManager = new SessionLeaseManager({ home, leaseMs: 100 });
    const current = currentManager.acquire('sess_fencing');
    assert.notEqual(current, null);
    assert.throws(() => stale!.guard(), /运行租约已失效/u);
    assert.equal(lost, 'sess_fencing');
    stale!.release();
    current!.guard();
    current!.release();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('throwing lease-lost observers are contained in heartbeat and fencing paths', async () => {
  const home = scratch('lease-observer-home-');
  try {
    let guardNotifications = 0;
    const target = join(home, 'takeover');
    const stale = new RuntimeLease({
      target, leaseMs: 100, heartbeatMs: 10_000,
      onLost: () => { guardNotifications += 1; throw new Error('fence observer failed'); },
    });
    assert.equal(stale.acquire(), true);
    await new Promise<void>((resolve) => setTimeout(resolve, 160));
    const current = new RuntimeLease({ target, leaseMs: 100 });
    assert.equal(current.acquire(), true, 'the expired lease is taken over');
    assert.throws(
      () => stale.guard(),
      (error: unknown) => error instanceof AppError && error.appCode === 'conflict' && /运行租约已失效/u.test(error.message),
      'the listener error must not replace the stable fencing conflict',
    );
    assert.equal(guardNotifications, 1);
    assert.equal(stale.lost, true);
    assert.equal(stale.healthy, false);
    assert.throws(
      () => stale.guard(),
      (error: unknown) => error instanceof AppError && error.appCode === 'conflict' && /运行租约已失效/u.test(error.message),
      'a revoked lease keeps rejecting with the same conflict and without a second notification',
    );
    assert.equal(guardNotifications, 1);
    stale.release();
    assert.doesNotThrow(() => current.guard(), 'releasing the stale lease must not release its successor');
    current.release();

    let heartbeatNotifications = 0;
    const direct = new RuntimeLease({
      target: join(home, 'direct'), leaseMs: 100, heartbeatMs: 20,
      onLost: () => { heartbeatNotifications += 1; throw new Error('heartbeat observer failed'); },
    });
    assert.equal(direct.acquire(), true);
    // Simulate externally losing the lock directory; the next actual timer tick observes it.
    rmSync(join(home, 'direct.lock'), { recursive: true, force: true });
    await new Promise<void>((resolve) => setTimeout(resolve, 90));
    assert.equal(direct.healthy, false);
    assert.equal(direct.lost, true);
    assert.equal(heartbeatNotifications, 1);
    assert.throws(() => direct.guard(), /运行租约已失效/u);
    direct.release();
    assert.equal(heartbeatNotifications, 1, 'once lost, further calls and release do not repeat the callback');

    let sessionLoss = '';
    let sessionConflictCalls = 0;
    const sessions = new SessionLeaseManager({
      home, leaseMs: 100, heartbeatMs: 25,
      onLost: (sessionId) => { sessionLoss = sessionId; throw new Error('session observer failed'); },
      onConflict: () => { sessionConflictCalls += 1; },
    });
  const held = sessions.acquire('heartbeat-loss')!;
  assert.equal(sessions.acquire('heartbeat-loss'), null, 'the still-live lease refuses a second claim');
  assert.equal(sessionConflictCalls, 1);
  assert.equal(sessionLoss, '');
  assert.equal(sessions.holder('heartbeat-loss')?.epoch, held.epoch);
  // Refusing another claim is not evidence of loss: the first lease remains healthy.
  assert.doesNotThrow(() => held.guard());
  held.release();

  const conflictHolder = new SessionLeaseManager({ home });
  const original = conflictHolder.acquire('conflict-callback')!;
  let conflictAttempts = 0;
  const conflicting = new SessionLeaseManager({
    home,
    onConflict: () => { conflictAttempts += 1; throw new Error('conflict observer secret'); },
  });
  // A contested acquire still reports null rather than propagating a raw observer exception.
  let contested: ReturnType<SessionLeaseManager['acquire']> | undefined;
  assert.doesNotThrow(() => { contested = conflicting.acquire('conflict-callback'); });
  assert.equal(contested, null);
  assert.equal(conflictAttempts, 1);
  assert.equal(conflicting.acquire('conflict-callback'), null);
  assert.equal(conflictAttempts, 2);
  original.guard();
  assert.equal(conflictHolder.acquire('conflict-callback'), null);
  original.release();
  const successor = conflicting.acquire('conflict-callback');
  assert.equal(conflictAttempts, 2, 'successful acquisition must not notify conflict');
  assert.notEqual(successor, null);
  successor!.release();

  // A locked session whose conflict observer throws must not strand local active-turn state.
  const runtime = new AgentRuntimeHost({} as never);
  const owner = Object.assign(Object.create(ServerServices.prototype), {
    ownership: { role: 'owner' },
    runtime,
    activeTurns: new Set<string>(),
    sessionLeaseHandles: new Map(),
    sessionLeases: conflicting,
  }) as ServerServices;
  const blocker = conflictHolder.acquire('blocked-session')!;
  try {
    let thrown: unknown;
    let admitted: boolean | undefined;
    try { admitted = await owner.acquireSession('blocked-session'); } catch (error: unknown) { thrown = error; }
    assert.equal(thrown, undefined, 'conflict observer failure must not escape session acquisition');
    assert.equal(admitted, false);
    assert.equal(owner.hasActiveSessionWork(), false, 'a refused or throwing acquire must roll back active-turn registration');
    assert.equal(owner.tryAcquireSession('blocked-session'), true, 'the session remains available for a future retry');
    owner.activeTurns.delete('blocked-session');
    blocker.guard();
  } finally {
    blocker.release();
  }
  // Unexpected lock acquisition failures also roll back the local active-turn marker before rethrowing.
  (owner as unknown as { sessionLeases: unknown }).sessionLeases = { acquire: () => { throw new Error('unavailable lock directory'); } };
  await assert.rejects(owner.acquireSession('failed-session'), /unavailable lock directory/);
  assert.equal(owner.hasActiveSessionWork(), false);
  assert.equal(owner.tryAcquireSession('failed-session'), true);
  owner.activeTurns.delete('failed-session');
} finally {
  rmSync(home, { recursive: true, force: true });
}
});

async function rpc(token: string, origin: string, method: string, params: Record<string, unknown> = {}): Promise<{
  result?: unknown;
  error?: { message?: string };
}> {
  const response = await fetch(`${origin}/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return (await response.json()) as { result?: unknown; error?: { message?: string } };
}

test('AppServer 集成：owner 独占，显式 read-only 可查询但统一拒绝变更', async () => {
  const root = scratch('app-owner-root-');
  const home = scratch('app-owner-home-');
  const pluginsDir = join(home, 'plugins');
  mkdirSync(pluginsDir, { recursive: true });
  const ownerToken = 'owner-workspace-token';
  const readerToken = 'readonly-workspace-token';
  let owner: Awaited<ReturnType<typeof createAttestKernel>> | null = null;
  let reader: Awaited<ReturnType<typeof createAttestKernel>> | null = null;
  try {
    owner = await createAttestKernel({
      workspace: root,
      runtimeHome: home,
      pluginsDir,
      transport: { http: { port: 0, token: ownerToken } },
    });
    assert.equal(probe('workspace', root, home).ok, false);
    const ownerOrigin = new URL(owner.url!).origin;
    const externalSession = new SessionLeaseManager({ home }).acquire('sess_external_lease');
    assert.notEqual(externalSession, null);
    const blockedDelete = await rpc(ownerToken, ownerOrigin, RPC.sessions.delete, {
      sessionId: 'sess_external_lease',
    }) as { result?: { ok?: boolean; error?: string } };
    assert.deepEqual(blockedDelete.result, { ok: false, error: 'session_running' });
    const blockedRewind = await rpc(ownerToken, ownerOrigin, RPC.threads.rewind, {
      threadId: 'sess_external_lease',
      keepEventId: 'evt_1',
    }) as { result?: { ok?: boolean; error?: string } };
    assert.equal(blockedRewind.result?.ok, false);
    assert.match(blockedRewind.result?.error ?? '', /正在运行/u);
    externalSession!.release();
    await assert.rejects(
      createAttestKernel({
        workspace: root,
        runtimeHome: home,
        pluginsDir,
        transport: { http: { port: 0, token: 'second-owner-token' } },
      }),
      /另一进程管理/u,
    );
    reader = await createAttestKernel({
      workspace: root,
      runtimeHome: home,
      pluginsDir,
      readOnly: true,
      transport: { http: { port: 0, token: readerToken } },
    });
    const origin = new URL(reader.url!).origin;
    const health = await (await fetch(`${origin}/healthz`)).json() as {
      runtimeRole?: string;
      workspaceOwner?: boolean;
    };
    assert.equal(health.runtimeRole, 'read-only');
    assert.equal(health.workspaceOwner, false);
    const query = await rpc(readerToken, origin, RPC.config.get);
    assert.notEqual(query.result, undefined);
    const mutation = await rpc(readerToken, origin, RPC.turns.run, { prompt: 'must not run' });
    assert.match(mutation.error?.message ?? '', /只读模式/u);

    await owner.close();
    owner = null;
    const takeover = await createAttestKernel({
      workspace: root,
      runtimeHome: home,
      pluginsDir,
      transport: { http: { port: 0, token: 'takeover-token' } },
    });
    await takeover.close();
  } finally {
    await reader?.close().catch(() => undefined);
    await owner?.close().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';
import { CollaborationStore } from '../src/apps/server/services/collaboration/CollaborationStore.ts';
import { DeliveryService } from '../src/apps/server/services/delivery/DeliveryService.ts';
import type { DeliveryRuntimeFactory } from '../src/apps/server/services/delivery/DeliveryRuntimeFactory.ts';
import { GitHubConnectionStore, type GitHubCredentialBindings } from '../src/apps/server/services/security/GitHubConnectionStore.ts';
import { AppText } from '../src/apps/i18n/AppText.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import type { ModelPort, SubagentPortsShape } from '../src/host/kernel/contracts.ts';
import { scopedDispatch } from './helpers/scopedCollaboration.ts';

const owner = 'local-owner';
const token = `github-real-secret-${process.pid}-${Date.now()}`;
const replacement = `${token}-rotated-secret`;

function headCount(store: GitHubConnectionStore): number {
  const internals = store as unknown as { secrets?: { handles?: Set<unknown> } };
  return internals.secrets?.handles?.size ?? -1;
}

function hostCount(host: DeliveryService): number {
  const internals = host as unknown as { githubCredentials?: { secrets?: { handles?: Set<unknown> } } };
  return internals.githubCredentials?.secrets?.handles?.size ?? -1;
}

function repoAt(root: string): string {
  const path = join(root, 'repo');
  mkdirSync(path);
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: path, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-b', 'main');
  writeFileSync(join(path, 'base.txt'), 'base\n');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'base');
  return path;
}

async function drainBackgroundSyncs(service: Awaited<ReturnType<DeliveryService['collaboration']>>): Promise<void> {
  const pulls = (service as unknown as { pulls: { polling: Map<string, Promise<void>> } }).pulls;
  for (;;) {
    const pending = [...pulls.polling.values()];
    if (pending.length === 0) return;
    await Promise.allSettled(pending);
  }
}

function realStore(file: string): GitHubConnectionStore {
  const refs = new Map<string, string>();
  const bindings: GitHubCredentialBindings = {
    get: (id) => refs.get(id),
    set: (id, reference) => { refs.set(id, reference); },
    remove: (id) => { refs.delete(id); },
    ids: () => [...refs.keys()],
  };
  const store = GitHubConnectionStore.openOsDpapi(file, bindings);
  assert.ok(store !== undefined, 'Windows DPAPI must be available for this real regression');
  return store;
}

test('W11 GitHub 凭据：真实 DPAPI 保存失败保留旧绑定，损坏拒绝且不泄漏，删除后不可读', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-w11-github-custody-'));
  const file = join(root, 'credentials', 'github-connections.json');
  let store: GitHubConnectionStore | undefined;
  try {
    store = realStore(file);
    const first = await store.bind('repo', token);
    assert.match(first, /^githubcred\.[a-f0-9]{24}$/u);
    assert.equal(store.bound('repo'), true);
    assert.equal(headCount(store), 0, 'bind must not retain a handle');
    const original = readFileSync(file, 'utf8');
    assert.equal(original.includes(token), false);
    assert.equal(original.includes(Buffer.from(token).toString('hex')), false);
    const saved = JSON.parse(original) as { version: number; entries: Record<string, string> };
    assert.equal(saved.version, 1);
    assert.deepEqual(Object.keys(saved.entries), [first]);
    const sealed = saved.entries[first]!;
    assert.match(sealed, /^[a-f0-9]+$/u);
    assert.ok(sealed.length >= 32);

    // A real unreadable DPAPI document must fail both resolve and replacement without dropping the old binding.
    writeFileSync(file, `{"version":1,"entries":{"${first}":"not-hex"}}\n`);
    await assert.rejects(store.bind('repo', replacement), (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.appCode, 'unavailable');
      assert.equal(error.message, AppText.t('无法安全保存 GitHub 凭据，请重新连接'));
      assert.equal(error.message.includes(token) || error.message.includes(replacement), false);
      return true;
    });
    await assert.rejects(store.withToken('repo', async () => 'not-called'), (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.appCode, 'unavailable');
      assert.equal(error.message, AppText.t('GitHub 凭据暂时不可用，请稍后重试或重新连接'));
      assert.equal(error.message.includes(token), false);
      return true;
    });
    assert.equal(store.bound('repo'), true, 'temporary backend failure must preserve the binding');
    writeFileSync(file, original);
    assert.equal(await store.withToken('repo', async (value) => value === token), true);
    assert.equal(headCount(store), 0);
    assert.equal(await store.withToken('repo', async (value) => value === replacement), false);

    // Replacing the binding creates fresh DPAPI material and makes the old reference unusable.
    const second = await store.bind('repo', replacement);
    assert.notEqual(second, first);
    assert.equal(await store.withToken('repo', async (value) => value === replacement), true);
    assert.equal(headCount(store), 0);
    const rotated = JSON.parse(readFileSync(file, 'utf8')) as { entries: Record<string, string> };
    assert.deepEqual(Object.keys(rotated.entries), [second]);
    assert.equal(readFileSync(file, 'utf8').includes(token), false);
    assert.equal(readFileSync(file, 'utf8').includes(replacement), false);

    // A missing entry is permanently unreachable and removes its dangling binding.
    const absent = JSON.parse(readFileSync(file, 'utf8')) as { version: number; entries: Record<string, string> };
    delete absent.entries[second];
    writeFileSync(file, JSON.stringify(absent));
    await assert.rejects(store.withToken('repo', async () => 'not-called'), (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.message, AppText.t('GitHub 凭据不可用，请重新连接'));
      return true;
    });
    assert.equal(store.bound('repo'), false);
    await store.bind('repo', token);
    await store.remove('repo');
    assert.equal(store.bound('repo'), false);
    const empty = JSON.parse(readFileSync(file, 'utf8')) as { entries: Record<string, string> };
    assert.equal(Object.keys(empty.entries).length, 0);
  } finally {
    await store?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('W11 GitHub 凭据：真实协作服务通过 DPAPI 句柄发出 PR 同步请求；重启后绑定仍有效，远端断开及损坏时无请求', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-w11-github-service-'));
  const repoPath = repoAt(root);
  const baseData = join(root, 'home');
  const credentialsFile = join(baseData, 'credentials', 'github-connections.json');
  const stateFile = join(baseData, 'deliveries', 'collaboration.sqlite');
  const oldHome = process.env['ATTESTKERN_HOME'];
  process.env['ATTESTKERN_HOME'] = baseData;
  let host: DeliveryService | undefined;
  let requests: Array<Record<string, unknown>> = [];
  const model: ModelPort = { name: 'controlled', generate: async () => ({ text: '{"findings":[]}', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }) };
  const runtime: DeliveryRuntimeFactory = { model, execute: async () => { throw new Error('No execution needed'); } };
  const ports = async (): Promise<SubagentPortsShape> => ({ workspaceRoot: repoPath } as SubagentPortsShape);
  const make = (): DeliveryService => new DeliveryService(() => repoPath, ports, () => runtime, () => {}, join(baseData, 'deliveries'), undefined, credentialsFile);
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(String(input), init);
    requests.push({ method: req.method, url: req.url, authorization: req.headers.get('authorization'), accept: req.headers.get('accept') });
    const path = new URL(req.url).pathname;
    const respond = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    if (path === '/repos/test/repo') return respond({ permissions: { push: true } });
    if (path === '/repos/test/repo/pulls/7') return respond({ number: 7, html_url: 'https://github.com/test/repo/pull/7', state: 'open', draft: false, merged: false, head: { sha: 'a'.repeat(40) }, base: { ref: 'main', sha: 'b'.repeat(40) }, body: 'body' });
    if (path.endsWith('/check-runs')) return respond({ check_runs: [{ status: 'completed', conclusion: 'failure' }] });
    if (path.endsWith('/status')) return respond({ state: 'failure', total_count: 0 });
    if (path.endsWith('/reviews')) return respond([{ state: 'CHANGES_REQUESTED', commit_id: 'a'.repeat(40), user: { login: 'reviewer' } }]);
    return respond({}, 404);
  });
  let service: Awaited<ReturnType<DeliveryService['collaboration']>> | undefined;
  try {
    host = make();
    service = await host.collaboration();
    await scopedDispatch(service, owner, { op: 'repository.add', version: (await service.snapshot(owner)).data.version, name: 'repo', path: repoPath, target: 'main', remoteOwner: 'test', remoteRepository: 'repo', checks: [{ name: 'base', command: 'node -e "process.exit(0)"' }] });
    const repoId = (await service.snapshot(owner)).data.repositories[0]!.id;
    await scopedDispatch(service, owner, { op: 'delivery.create', version: (await service.snapshot(owner)).data.version, requestId: 'w11-github-order', goal: 'verify GitHub DPAPI persistence', acceptance: ['remote checks recorded'], budgetMicros: 1000, tasks: [{ id: 'a', repositoryId: repoId, title: 'a', prompt: 'a', acceptance: ['a'] }] });
    await scopedDispatch(service, owner, { op: 'github.connect', id: repoId, token });
    assert.deepEqual(requests.map((item) => [item['method'], item['url'], item['authorization']]), [['GET', 'https://api.github.com/repos/test/repo', `Bearer ${token}`]]);
    assert.equal(hostCount(host), 0, 'connect resolves no live leaked handle');
    assert.equal(JSON.stringify(await service.snapshot(owner)).includes(token), false);
    assert.equal(readFileSync(credentialsFile, 'utf8').includes(token), false);
    assert.equal(existsSync(stateFile), true);
    await host.close();
    host = undefined;

    // These are durable records from an already accepted delivery, not substitutes for its execution.
    const seeded = new CollaborationStore(stateFile);
    try {
      assert.equal(JSON.stringify(seeded.read()).includes(token), false);
      seeded.change((state) => {
        const existing = state.orders[0]!;
        assert.ok(existing.tasks.length > 0);
        existing.status = 'accepted';
        existing.candidates = [{ repositoryId: repoId, childId: 'child', scope: 'scope', commit: 'a'.repeat(40), workspace: root, branch: 'managed' }];
        state.pullRequests.push({ id: 'pull', orderId: existing.id, rootOrderId: existing.id, publications: [], repositoryId: repoId, snapshot: 'snapshot', head: 'a'.repeat(40), branch: 'delivery', base: 'main', baseCommit: 'b'.repeat(40), number: 7, url: 'https://github.com/test/repo/pull/7', status: 'open', checks: 'unknown', review: 'unknown' });
      });
    } finally { seeded.close(); }

    // Reopen the host with no in-memory credential: the stored DPAPI reference is resolved for each operation.
    host = make();
    service = await host.collaboration();
    requests = [];
    const synced = await scopedDispatch(service, owner, { op: 'pr.sync', id: 'pull' });
    const syncedPull = synced.result as { number: number; status: string; checks: string; review: string };
    assert.equal(syncedPull.number, 7);
    assert.equal(syncedPull.status, 'open');
    assert.equal(syncedPull.checks, 'failed');
    assert.equal(syncedPull.review, 'changes_requested');
    const expectedSyncPaths = [
      '/repos/test/repo/pulls/7',
      `/repos/test/repo/commits/${'a'.repeat(40)}/check-runs`,
      `/repos/test/repo/commits/${'a'.repeat(40)}/status`,
      '/repos/test/repo/pulls/7/reviews',
    ];
    await drainBackgroundSyncs(service);
    const observedPaths = requests.map((item) => new URL(String(item['url'])).pathname);
    for (const path of expectedSyncPaths) assert.ok(observedPaths.includes(path), path);
    assert.ok(requests.every((item) => item['authorization'] === `Bearer ${token}`));
    assert.ok(requests.every((item) => item['accept'] === 'application/vnd.github+json'));
    assert.equal(hostCount(host), 0, 'all sync and background refresh handles are disposed after use');
    assert.equal(JSON.stringify(await service.snapshot(owner)).includes(token), false);

    await scopedDispatch(service, owner, { op: 'github.disconnect', id: repoId });
    const afterDisconnect = requests.length;
    await assert.rejects(scopedDispatch(service, owner, { op: 'pr.sync', id: 'pull' }), (error: unknown) => error instanceof AppError && error.appCode === 'unavailable');
    assert.equal(requests.length, afterDisconnect, 'disconnected repository sends no request');

    // Reconnect writes real DPAPI ciphertext again. A corrupt file must reject without sending token or dropping the valid binding.
    await scopedDispatch(service, owner, { op: 'github.connect', id: repoId, token });
    await drainBackgroundSyncs(service);
    const sealed = readFileSync(credentialsFile, 'utf8');
    assert.equal(sealed.includes(token), false);
    const damaged = JSON.parse(sealed) as { version: number; entries: Record<string, string> };
    const reference = Object.keys(damaged.entries)[0]!;
    damaged.entries[reference] = 'not-hex';
    writeFileSync(credentialsFile, JSON.stringify(damaged));
    const beforeCorruptSync = requests.length;
    await assert.rejects(scopedDispatch(service, owner, { op: 'pr.sync', id: 'pull' }), (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.appCode, 'unavailable');
      assert.equal(error.message, AppText.t('GitHub 凭据暂时不可用，请稍后重试或重新连接'));
      assert.equal(error.message.includes(token) || error.message.includes(reference), false);
      return true;
    });
    assert.equal(requests.length, beforeCorruptSync);
    assert.equal(hostCount(host), 0);
    writeFileSync(credentialsFile, sealed);
    const recovered = await scopedDispatch(service, owner, { op: 'pr.sync', id: 'pull' });
    assert.equal((recovered.result as { number: number }).number, 7);
    await drainBackgroundSyncs(service);
    const recoveredRequests = requests.slice(beforeCorruptSync);
    const recoveredPaths = recoveredRequests.map((item) => new URL(String(item['url'])).pathname);
    for (const path of expectedSyncPaths) assert.ok(recoveredPaths.includes(path), path);
    assert.ok(recoveredRequests.every((item) => item['authorization'] === `Bearer ${token}`));
    assert.equal(hostCount(host), 0);
  } finally {
    await host?.close();
    host = undefined;
    fetchMock.mockRestore();
    if (oldHome === undefined) delete process.env['ATTESTKERN_HOME']; else process.env['ATTESTKERN_HOME'] = oldHome;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

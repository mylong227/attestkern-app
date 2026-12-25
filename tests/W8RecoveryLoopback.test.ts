import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { createHmac } from 'node:crypto';
import { CollaborationTeamGateway } from '../src/apps/server/services/collaboration/CollaborationTeamGateway.ts';
import { CollaborationWebhooks } from '../src/apps/server/services/collaboration/CollaborationWebhooks.ts';
import type { CollaborationRepairs } from '../src/apps/server/services/collaboration/CollaborationRepairs.ts';
import { WebhookSecretStore } from '../src/apps/server/services/security/WebhookSecretStore.ts';
import { CollaborationStore } from '../src/apps/server/services/collaboration/CollaborationStore.ts';
import { CollaborationAccess } from '../src/apps/server/services/collaboration/CollaborationAccess.ts';
import { CollaborationBudget } from '../src/apps/server/services/collaboration/CollaborationBudget.ts';
import { CollaborationPlans } from '../src/apps/server/services/collaboration/CollaborationPlans.ts';
import { CollaborationRepositories } from '../src/apps/server/services/collaboration/CollaborationRepositories.ts';
import { CollaborationExecution } from '../src/apps/server/services/collaboration/CollaborationExecution.ts';
import { CollaborationPullRequests } from '../src/apps/server/services/collaboration/CollaborationPullRequests.ts';
import { GitHubDeliveryClient } from '../src/apps/server/services/collaboration/GitHubDeliveryClient.ts';
import { DeliveryGit } from '../src/apps/server/services/delivery/DeliveryGit.ts';
import { GitHubConnectionStore } from '../src/apps/server/services/security/GitHubConnectionStore.ts';
import type { DeliveryCandidate } from '../src/types/delivery/DeliveryCandidate.ts';

const owner = 'local-owner';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const token = `github-recovery-token-${process.pid}-${Date.now()}`;

class RecoveryGit extends DeliveryGit {
  public published = '';
  public pushes = 0;

  public override async run(
    _cwd: string,
    args: readonly string[],
    _signal?: AbortSignal,
    env?: NodeJS.ProcessEnv,
  ): Promise<string> {
    if (args.includes('remote')) return 'https://github.com/test/repo.git';
    if (args.includes('rev-parse')) return base;
    if (args.includes('diff')) return args.includes('--name-only') ? 'a.txt' : 'a.txt | 1 +';
    if (args.includes('push')) {
      assert.ok(!args.join(' ').includes(token), 'git argv must not contain the credential');
      assert.equal(env?.['GIT_TRACE'], '0');
      assert.ok(!args.includes('--force'));
      this.published = head;
      this.pushes += 1;
      return '';
    }
    throw new Error(`Unexpected Git operation: ${args.join(' ')}`);
  }
}

class RecoveryExecution extends CollaborationExecution {
  public override async validateCandidate(): Promise<DeliveryCandidate> {
    return { workspace: '/candidate', branch: 'managed', commit: head, evidence: [], findings: [] };
  }
}

function repoAt(root: string): string {
  const path = join(root, 'repo');
  mkdirSync(path);
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: path, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-b', 'main');
  writeFileSync(join(path, 'base.txt'), 'base\n');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'base');
  return path;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res: ServerResponse, value: unknown, status = 200): void {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

/**
 * W8 恢复验收：真实环回 HTTP + 真实 SQLite + 真实 Windows DPAPI。
 *
 * 复现两种“远端副作用已发生、客户端响应丢失”：创建 PR 与合并 PR。服务端先改变
 * 持久远端状态再断开连接；宿主重启后重试必须核对并复用既有 PR / 已合并结果，
 * 不能再次 POST 创建或再次 PUT 合并。
 */
test('W8 recovery：真实 SQLite/DPAPI 重开后 PR 创建与合并的响应丢失不重复外发远端副作用', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-w8-recovery-'));
  const repoPath = repoAt(root);
  const stateFile = join(root, 'deliveries', 'collaboration.sqlite');
  const dpapiFile = join(root, 'credentials', 'github-connections.json');

  let pull: Record<string, unknown> | undefined;
  let gitPublished = false;
  let creates = 0;
  let updates = 0;
  let merges = 0;
  const methods: string[] = [];
  let origin = '';
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', origin);
      const path = url.pathname;
      const method = req.method ?? 'GET';
      methods.push(`${method} ${path}`);
      assert.equal(req.headers.authorization, `Bearer ${token}`, 'all GitHub calls resolve the protected token');
      if (path === '/repos/test/repo') return json(res, { permissions: { push: true } });
      if (path === '/repos/test/repo/git/ref/heads/main') return json(res, { object: { sha: base } });
      if (path.includes('/git/ref/heads/attestkern-delivery/')) {
        return gitPublished ? json(res, { object: { sha: head } }) : json(res, {}, 404);
      }
      if (path === '/repos/test/repo/pulls' && method === 'GET') {
        return json(res, pull ? [{ ...pull, base: { ref: 'main', sha: base }, head: { sha: head } }] : []);
      }
      if (path === '/repos/test/repo/pulls' && method === 'POST') {
        creates += 1;
        const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
        pull = {
          ...body,
          number: 1,
          html_url: 'https://github.com/test/repo/pull/1',
          state: 'open',
          draft: false,
          merged: false,
          body: String(body['body']) + '\nHuman details',
          head: { sha: head, ref: String(body['head'] ?? '') },
          base: { sha: base, ref: String(body['base'] ?? 'main') },
        };
        // Remote creation succeeded; drop the response before the client can record it.
        res.destroy();
        return;
      }
      if (path === '/repos/test/repo/pulls/1' && method === 'PATCH') {
        updates += 1;
        Object.assign(pull!, JSON.parse(await readBody(req)) as object);
        return json(res, pull);
      }
      if (path === '/repos/test/repo/pulls/1' && method === 'GET') {
        assert.ok(pull !== undefined);
        return json(res, pull);
      }
      if (path === `/repos/test/repo/commits/${head}/check-runs`) {
        return json(res, { check_runs: [{ status: 'completed', conclusion: 'success' }] });
      }
      if (path === `/repos/test/repo/commits/${head}/status`) {
        return json(res, { state: 'success', total_count: 0 });
      }
      if (path === '/repos/test/repo/pulls/1/reviews') {
        return json(res, [{ commit_id: head, state: 'APPROVED', user: { login: 'reviewer' } }]);
      }
      if (path === '/repos/test/repo/pulls/1/merge' && method === 'PUT') {
        merges += 1;
        const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
        assert.equal(body['sha'], head);
        pull = { ...pull!, merged: true, state: 'closed' };
        // The merge committed remotely; drop the response before the client can record it.
        res.destroy();
        return;
      }
      assert.fail(`Unexpected GitHub request: ${method} ${path}`);
    } catch (error) {
      if (!res.headersSent) json(res, { message: String(error) }, 500);
      else res.destroy();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  origin = `http://127.0.0.1:${address.port}`;
  const request: typeof fetch = async (input, init) => {
    const original = new URL(String(input));
    assert.equal(original.origin, 'https://api.github.com');
    return fetch(origin + original.pathname + original.search, init);
  };

  let store: CollaborationStore | undefined;
  let credentials: GitHubConnectionStore | undefined;
  let pulls: CollaborationPullRequests | undefined;
  const closeLayer = async (): Promise<void> => {
    await pulls?.close();
    pulls = undefined;
    await credentials?.close();
    credentials = undefined;
    store?.close();
    store = undefined;
  };
  const openLayer = (): CollaborationPullRequests => {
    store = new CollaborationStore(stateFile);
    credentials = GitHubConnectionStore.openOsDpapi(dpapiFile, store.githubCredentialBindings());
    assert.ok(credentials !== undefined, 'Windows DPAPI must be available for this acceptance run');
    const access = new CollaborationAccess(store, 'project');
    const git = new RecoveryGit(join(root, 'indices'));
    git.published = gitPublished ? head : '';
    const repositories = new CollaborationRepositories(store, access, git, 'project');
    const budget = new CollaborationBudget(store, access, 'project');
    const execution = new RecoveryExecution(
      store,
      access,
      budget,
      repositories,
      git,
      () => ({ model: { name: 'controlled', generate: async () => ({ text: '{"findings":[]}' }) }, execute: async () => { throw new Error('no execution'); } }),
      async () => { throw new Error('no project'); },
      'project',
    );
    pulls = new CollaborationPullRequests(
      store,
      access,
      repositories,
      execution,
      git,
      new GitHubDeliveryClient(request),
      credentials,
      false,
    );
    return pulls;
  };

  try {
    // Seed a real repository + accepted order through the public domain services.
    store = new CollaborationStore(stateFile);
    const seedAccess = new CollaborationAccess(store, 'project');
    store.change((state) => {
      state.repositories.push({
        id: 'repo', projectId: 'project', organizationId: 'default-organization', name: 'repo',
        path: repoPath, target: 'main', checks: [], active: true,
        remote: { owner: 'test', repository: 'repo' },
      });
      state.projectOrganizations['project'] = 'default-organization';
      state.organizations[0]!.projectIds.push('project');
      state.organizations[0]!.repositoryIds.push('repo');
      state.members[0]!.memberships[0]!.repositoryIds.push('repo');
      seedAccess.audit(state, owner, 'repository.add', 'repo', 'recovery fixture');
    });
    const seedRepos = new CollaborationRepositories(store, seedAccess, new RecoveryGit(join(root, 'seed-indices')), 'project');
    const seedBudget = new CollaborationBudget(store, seedAccess, 'project');
    const plans = new CollaborationPlans(store, seedAccess, seedBudget, 'project');
    const order = plans.create(owner, {
      requestId: 'w8-recovery-order', goal: 'Recover lost remote responses', acceptance: ['No duplicate PR or merge'],
      budgetMicros: 100_000, tasks: [{ id: 'a', repositoryId: 'repo', title: 'a', prompt: 'a', acceptance: ['a'], dependencies: [] }],
    }, store.read().version);
    void seedRepos;
    store.change((state) => {
      const row = state.orders.find((item) => item.id === order.id)!;
      row.status = 'accepted';
      row.candidates = [{ repositoryId: 'repo', childId: 'child', scope: 'scope', commit: head, workspace: root, branch: 'managed' }];
    });
    store.close();
    store = undefined;

    let layer = openLayer();
    await layer.connect(owner, 'repo', token);
    const preview = await layer.preview(owner, order.id, 'repo');
    assert.equal(preview.status, 'preview');
    assert.equal(JSON.stringify(store!.read()).includes(token), false);

    // First remote creation succeeds but the HTTP response is dropped before the client records it.
    await assert.rejects(
      layer.publish(owner, preview.id, preview.snapshot, { push: true, create: true, ready: false }),
      /fetch failed|socket|other side closed|ECONNRESET|terminated/iu,
    );
    assert.equal(creates, 1);
    assert.equal(store!.read().pullRequests.find((item) => item.id === preview.id)!.status, 'unknown');
    assert.equal(store!.read().pullRequests.find((item) => item.id === preview.id)!.number, undefined);
    gitPublished = true;

    // Host restart: reopen SQLite and DPAPI custody, then retry the same publication.
    await closeLayer();
    layer = openLayer();
    const reconciled = await layer.publish(owner, preview.id, preview.snapshot, { push: true, create: true, ready: false });
    assert.equal(creates, 1, 'restart retry must reconcile the existing PR instead of creating another');
    assert.equal(updates, 1, 'the existing PR is updated in place');
    assert.equal(reconciled.number, 1);
    assert.equal(reconciled.status, 'open');
    assert.match(String(pull?.['body']), /Human details/);
    assert.equal(String(pull?.['body']).split('<!-- attestkern:begin -->').length, 2);
    assert.equal(JSON.stringify(store!.read()).includes(token), false);
    assert.equal(readFileSync(dpapiFile, 'utf8').includes(token), false);

    // Sync approvals/checks, then lose the merge response after the remote reports merged.
    await layer.sync(owner, preview.id);
    assert.equal(store!.read().pullRequests.find((item) => item.id === preview.id)!.checks, 'passed');
    assert.equal(store!.read().pullRequests.find((item) => item.id === preview.id)!.review, 'approved');
    await assert.rejects(
      layer.merge(owner, preview.id, head, true),
      /fetch failed|socket|other side closed|ECONNRESET|terminated/iu,
    );
    assert.equal(merges, 1);
    assert.equal(store!.read().pullRequests.find((item) => item.id === preview.id)!.status, 'unknown');
    assert.equal(pull?.['merged'], true);

    await closeLayer();
    layer = openLayer();
    const merged = await layer.merge(owner, preview.id, head, true);
    assert.equal(merges, 1, 'restart retry must observe the remote merge instead of sending another merge');
    assert.equal(merged.status, 'merged');
    assert.ok(methods.includes('GET /repos/test/repo/pulls/1'));
    assert.equal(JSON.stringify(store!.read()).includes(token), false);
  } finally {
    await closeLayer();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Condition was not met within ${String(timeoutMs)}ms`));
      }
    }, 20);
  });
}

/**
 * W8 恢复验收：真实 HTTP Webhook 入口 + 真实 DPAPI + 真实 SQLite。
 *
 * 首次签名送达激活自动返修意图但下游失败；宿主重启后按持久意图恢复一次派发，
 * 同一 deliveryId 重放不再排队，异内容复用 deliveryId 被拒绝。
 */
test('W8 recovery：真实 HTTP Webhook 的持久 repair intent 跨重启恢复且重放不重复排队', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-w8-webhook-recovery-'));
  const stateFile = join(root, 'deliveries', 'collaboration.sqlite');
  const webhookFile = join(root, 'credentials', 'webhook-signing-secrets.json');
  const webRoot = join(root, 'web');
  mkdirSync(webRoot, { recursive: true });
  writeFileSync(join(webRoot, 'index.html'), '<div id="root"></div>');
  const secret = `github-webhook-recovery-secret-${process.pid}-${Date.now()}`;
  const sha = 'b'.repeat(40);
  const body = JSON.stringify({
    repository: { full_name: 'acme/repo' },
    check_run: { head_sha: sha, conclusion: 'failure', name: 'required', pull_requests: [{ number: 7 }], output: { title: 'failed check' } },
  });

  let store: CollaborationStore | undefined;
  let secrets: WebhookSecretStore | undefined;
  let webhooks: CollaborationWebhooks | undefined;
  let gateway: CollaborationTeamGateway | undefined;
  let repairAttempts = 0;
  const openReceiver = async (): Promise<{ url: string }> => {
    store = new CollaborationStore(stateFile);
    const access = new CollaborationAccess(store, 'project');
    secrets = WebhookSecretStore.openOsDpapi(webhookFile, store.webhookSecretBindings());
    assert.ok(secrets !== undefined, 'Windows DPAPI must be available for this acceptance run');
    const git = new DeliveryGit(join(root, 'indices'));
    const repositories = new CollaborationRepositories(store, access, git, 'project');
    const order = store.read().orders.find((item) => item.id === 'order')!;
    const execution = {
      order: (id: string) => {
        if (id !== order.id) throw new Error(`unexpected order ${id}`);
        return order;
      },
    } as unknown as CollaborationExecution;
    const repairs = {
      trigger: async () => {
        repairAttempts += 1;
        throw new Error('model backend temporarily unavailable');
      },
    } as unknown as CollaborationRepairs;
    webhooks = new CollaborationWebhooks(store, access, repositories, execution, repairs, secrets);
    // CollaborationService calls this in its constructor; reproduce the real restart path.
    webhooks.recoverPendingRepairs();
    gateway = new CollaborationTeamGateway(
      access,
      async () => { throw new Error('member dispatch is not used by this webhook test'); },
      (event, delivery, signature, raw) => webhooks!.receive(event, delivery, signature, raw),
    );
    const url = await gateway.start(0, webRoot);
    return { url: new URL(url).origin };
  };
  const closeReceiver = async (): Promise<void> => {
    await gateway?.close();
    gateway = undefined;
    await webhooks?.close();
    webhooks = undefined;
    await secrets?.close();
    secrets = undefined;
    store?.close();
    store = undefined;
  };

  try {
    // Persist the collaboration ledger on disk first.
    const seeded = new CollaborationStore(stateFile);
    try {
      const access = new CollaborationAccess(seeded, 'project');
      seeded.change((state) => {
        state.repositories.push({
          id: 'repo', projectId: 'project', organizationId: 'default-organization', name: 'repo',
          path: root, target: 'main', checks: [], active: true, remote: { owner: 'acme', repository: 'repo' },
        });
        state.projectOrganizations['project'] = 'default-organization';
        state.organizations[0]!.projectIds.push('project');
        state.organizations[0]!.repositoryIds.push('repo');
        state.members[0]!.memberships[0]!.repositoryIds.push('repo');
        state.orders.push({
          id: 'order', projectId: 'project', organizationId: 'default-organization', requestId: 'webhook-recovery-order',
          version: 1, createdBy: owner, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
          goal: 'Recover webhook repair intents', acceptance: ['checks pass'], readRepositoryIds: [], references: [],
          repositories: [], baseCandidates: [], diagnoses: [], jointChecks: [], jointEvidence: [],
          tasks: [{ id: 'a', repositoryId: 'repo', title: 'a', prompt: 'a', acceptance: ['checks pass'], dependencies: [], contract: '', status: 'ready', consumed: {}, commit: 'a'.repeat(40) }],
          taskHistory: [], concurrency: 1, dependencyPolicy: 'manual', status: 'accepted',
          candidates: [{ repositoryId: 'repo', childId: 'child', scope: 'scope', commit: 'a'.repeat(40), workspace: root, branch: 'delivery' }],
          candidateHistory: [], approvals: [{ actorId: 'reviewer', snapshot: 'snapshot', time: new Date().toISOString() }],
          repair: { enabled: true, maxRounds: 2, rounds: 0, budgetMicros: 100000, spentMicros: 0, lastFailure: '', repeated: 0, sources: ['webhook-checks'] },
        });
        state.pullRequests.push({
          id: 'pull', orderId: 'order', rootOrderId: 'order', publications: [], repositoryId: 'repo',
          snapshot: 'snapshot', head: sha, branch: 'delivery', base: 'main', baseCommit: 'c'.repeat(40),
          number: 7, url: 'https://github.com/acme/repo/pull/7', status: 'open', checks: 'pending', review: 'pending',
        });
        access.audit(state, owner, 'repository.add', 'repo', 'webhook recovery fixture');
      });
    } finally {
      seeded.close();
    }

    let receiver = await openReceiver();
    const configured = await webhooks!.configure(owner, {
      repositoryId: 'repo', secret, autoRepair: true, repairSources: ['checks'],
    }, store!.read().version);
    assert.equal(configured.secretHash, '');
    assert.equal(readFileSync(webhookFile, 'utf8').includes(secret), false);

    // Real HTTP intake delivers a signed check failure; the repair attempt fails and leaves a durable intent.
    const signature = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
    const accepted = await fetch(receiver.url + '/webhooks/github', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'check_run',
        'X-GitHub-Delivery': 'w8-delivery-1',
        'X-Hub-Signature-256': signature,
      },
      body,
    });
    assert.equal(accepted.status, 202);
    assert.equal(((await accepted.json()) as { duplicate: boolean; repairQueued: boolean }).repairQueued, true);
    await waitFor(() => repairAttempts >= 1 && (store!.pendingRepairs()[0]?.attempts ?? 0) >= 1);
    assert.equal(store!.pendingRepairs().length, 1, 'failed authorized repair remains pending across shutdown');
    assert.equal(store!.pendingRepairs()[0]!.attempts, 1);
    assert.equal(JSON.stringify(store!.read()).includes(secret), false);
    assert.equal(readFileSync(stateFile).includes(Buffer.from(secret)), false);

    // Restart: durable intent resumes exactly once; duplicate delivery is acknowledged but does not queue work again.
    await closeReceiver();
    receiver = await openReceiver();
    await waitFor(() => repairAttempts === 2 && (store!.pendingRepairs()[0]?.attempts ?? 0) >= 2);
    assert.equal(repairAttempts, 2, 'restart resumes the durable pending intent exactly once');
    assert.equal(store!.pendingRepairs()[0]!.attempts, 2);
    const duplicate = await fetch(receiver.url + '/webhooks/github', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'check_run',
        'X-GitHub-Delivery': 'w8-delivery-1',
        'X-Hub-Signature-256': signature,
      },
      body,
    });
    assert.equal(duplicate.status, 202);
    const duplicateBody = await duplicate.json() as { duplicate: boolean; repairQueued: boolean };
    assert.equal(duplicateBody.duplicate, true);
    assert.equal(duplicateBody.repairQueued, false);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(repairAttempts, 2, 'replayed delivery must not queue another repair attempt');

    const altered = body.replace('failure', 'success');
    const alteredSignature = 'sha256=' + createHmac('sha256', secret).update(altered).digest('hex');
    const conflict = await fetch(receiver.url + '/webhooks/github', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'check_run',
        'X-GitHub-Delivery': 'w8-delivery-1',
        'X-Hub-Signature-256': alteredSignature,
      },
      body: altered,
    });
    assert.equal(conflict.status, 409, 'reused delivery id with a different payload must fail closed');
  } finally {
    await closeReceiver();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { CollaborationStore } from '../src/apps/server/services/collaboration/CollaborationStore.ts';
import { DeliveryService } from '../src/apps/server/services/delivery/DeliveryService.ts';
import type { DeliveryRuntimeFactory } from '../src/apps/server/services/delivery/DeliveryRuntimeFactory.ts';
import { WebhookSecretStore, type WebhookSecretBindings } from '../src/apps/server/services/security/WebhookSecretStore.ts';
import { AppText } from '../src/apps/i18n/AppText.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import type { ModelPort, SubagentPortsShape } from '../src/host/kernel/contracts.ts';
import { scopedDispatch } from './helpers/scopedCollaboration.ts';

const owner = 'local-owner';

type CollaborationRuntime = Awaited<ReturnType<DeliveryService['collaboration']>>;

interface SealedDocument {
  readonly version: number;
  readonly entries: Record<string, string>;
}

function headCount(store: WebhookSecretStore): number {
  const internals = store as unknown as { secrets?: { handles?: Set<unknown> } };
  return internals.secrets?.handles?.size ?? -1;
}

function hostStore(host: DeliveryService): WebhookSecretStore {
  return (host as unknown as { webhookSecrets: WebhookSecretStore }).webhookSecrets;
}

function readSealed(file: string): SealedDocument {
  return JSON.parse(readFileSync(file, 'utf8')) as SealedDocument;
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

function realStore(file: string, bindings?: WebhookSecretBindings): WebhookSecretStore {
  const refs = new Map<string, string>();
  const store = WebhookSecretStore.openOsDpapi(file, bindings ?? {
    get: (id) => refs.get(id),
    set: (id, reference) => { refs.set(id, reference); },
    remove: (id) => { refs.delete(id); },
    ids: () => [...refs.keys()],
  });
  assert.ok(store !== undefined, 'Windows DPAPI must be available for this real regression');
  return store;
}

function sign(secret: string, body: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
}

test('W11 Webhook 密钥：真实 DPAPI 轮换先暂存、失败回滚旧密文、消费者异常也释放句柄，删除无残留', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-w11-webhook-custody-'));
  const file = join(root, 'credentials', 'webhook-signing-secrets.json');
  const secret = `github-webhook-real-secret-${process.pid}-${Date.now()}`;
  const replacement = `${secret}-rotated`;
  let activeStore: WebhookSecretStore | undefined;
  try {
    const active = realStore(file);
    activeStore = active;
    assert.equal(await active.replace('webhook-one', secret, async () => 'committed'), 'committed');
    assert.equal(headCount(active), 0, 'storing a protected secret retains no live handle');
    const original = readSealed(file);
    const originalReferences = Object.keys(original.entries);
    assert.equal(originalReferences.length, 1);
    assert.equal(originalReferences[0]!.startsWith('webhookcred.'), true);
    const originalCiphertext = original.entries[originalReferences[0]!]!;
    assert.match(originalCiphertext, /^[a-f0-9]+$/u);
    const fileText = readFileSync(file, 'utf8');
    assert.equal(fileText.includes(secret), false);
    assert.equal(fileText.includes(Buffer.from(secret).toString('hex')), false);

    const consumerFailure = await active.withSecret('webhook-one', async (value) => {
      assert.equal(value, secret);
      assert.equal(headCount(active), 1, 'only the active consumer receives a short-lived handle');
      throw new Error('consumer failed');
    }).catch((error: unknown) => error);
    assert.ok(consumerFailure instanceof Error);
    assert.equal((consumerFailure as Error).message, 'consumer failed');
    assert.equal(headCount(active), 0, 'consumer exceptions still dispose the secret handle');

    // A real damaged DPAPI document rejects new writes without invoking the ledger commit or replacing the old binding.
    writeFileSync(file, '{not-json');
    let committedDuringFailure = false;
    await assert.rejects(active.replace('webhook-one', replacement, async () => {
      committedDuringFailure = true;
      return 'must not commit';
    }), (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.appCode, 'unavailable');
      assert.equal(error.message, AppText.t('无法安全保存 Webhook 签名密钥，请重新配置'));
      assert.equal(error.message.includes(secret) || error.message.includes(replacement), false);
      return true;
    });
    assert.equal(committedDuringFailure, false);
    assert.equal(headCount(active), 0);
    writeFileSync(file, JSON.stringify(original) + '\n', 'utf8');
    assert.equal(await active.withSecret('webhook-one', async (value) => value === secret), true);

    // If the ledger rejects after the protected write, restore the previous binding and delete the unpublished ciphertext.
    await assert.rejects(active.replace('webhook-one', replacement, async () => {
      throw new Error('ledger commit rejected');
    }), /ledger commit rejected/u);
    assert.deepEqual(readSealed(file), original);
    assert.equal(await active.withSecret('webhook-one', async (value) => value === secret), true);
    assert.equal(headCount(active), 0);

    await active.replace('webhook-one', replacement, async () => undefined);
    assert.equal(headCount(active), 0);
    assert.equal(await active.withSecret('webhook-one', async (value) => value === secret), false);
    assert.equal(await active.withSecret('webhook-one', async (value) => value === replacement), true);
    assert.equal(headCount(active), 0);
    const rotated = readSealed(file);
    const rotatedReferences = Object.keys(rotated.entries);
    assert.equal(rotatedReferences.length, 1);
    assert.notEqual(rotatedReferences[0], originalReferences[0]);
    assert.equal(rotatedReferences.includes(originalReferences[0]!), false);
    assert.equal(readFileSync(file, 'utf8').includes(replacement), false);

    // Ordinary backend failure from unreadable ciphertext preserves the binding; missing ciphertext retires its dangling binding.
    writeFileSync(file, `{"version":1,"entries":{"${rotatedReferences[0]!}":"not-hex"}}\n`);
    await assert.rejects(active.withSecret('webhook-one', async () => 'not called'), (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.message, AppText.t('Webhook 签名密钥暂时不可用，请稍后重试或重新配置'));
      assert.equal(error.message.includes(rotatedReferences[0]!) || error.message.includes(replacement), false);
      return true;
    });
    assert.equal(headCount(active), 0);
    writeFileSync(file, JSON.stringify(rotated) + '\n', 'utf8');
    assert.equal(await active.withSecret('webhook-one', async (value) => value === replacement), true);
    writeFileSync(file, '{"version":1,"entries":{}}\n', 'utf8');
    await assert.rejects(active.withSecret('webhook-one', async () => 'not called'), (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.message, AppText.t('Webhook 签名密钥不可用，请重新配置'));
      return true;
    });
    assert.equal(headCount(active), 0);
    await active.replace('webhook-one', secret, async () => undefined);
    assert.equal(Object.keys(readSealed(file).entries).length, 1);
    await active.remove('webhook-one');
    assert.equal(Object.keys(readSealed(file).entries).length, 0);
    assert.equal(await active.withSecret('webhook-one', async () => 'not called').then(() => true, () => false), false);
    await active.close();
    assert.equal(headCount(active), 0);
  } finally {
    await activeStore?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('W11 Webhook 密钥：真实宿主重启经环回送达验证 DPAPI 引用，损坏或旧签名拒绝，轮换与禁用清除密文', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-w11-webhook-service-'));
  const repoPath = repoAt(root);
  const webRoot = join(root, 'web');
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, 'index.html'), '<div id="root"></div>');
  const baseData = join(root, 'home');
  const credentialsFile = join(baseData, 'credentials', 'github-connections.json');
  const webhookCredentialsFile = join(baseData, 'credentials', 'webhook-signing-secrets.json');
  const stateFile = join(baseData, 'deliveries', 'collaboration.sqlite');
  const secret = `github-webhook-real-secret-${process.pid}-${Date.now()}`;
  const replacement = `${secret}-rotated`;
  const head = 'a'.repeat(40);
  const payload = (conclusion: string): string => JSON.stringify({ repository: { full_name: 'test/repo' }, check_run: { head_sha: head, conclusion, pull_requests: [{ number: 7 }], name: 'required' } });
  const oldHome = process.env['ATTESTKERN_HOME'];
  process.env['ATTESTKERN_HOME'] = baseData;
  let host: DeliveryService | undefined;
  let service: CollaborationRuntime | undefined;
  const model: ModelPort = { name: 'controlled', generate: async () => ({ text: '{"findings":[]}', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }) };
  const runtime: DeliveryRuntimeFactory = { model, execute: async () => { throw new Error('No execution needed'); } };
  const ports = async (): Promise<SubagentPortsShape> => ({ workspaceRoot: repoPath } as SubagentPortsShape);
  const make = (): DeliveryService => new DeliveryService(() => repoPath, ports, () => runtime, () => {}, join(baseData, 'deliveries'), undefined, credentialsFile);
  try {
    host = make();
    service = await host.collaboration();
    const version = async (): Promise<number> => (await service!.snapshot(owner)).data.version;
    await scopedDispatch(service, owner, { op: 'repository.add', version: await version(), name: 'repo', path: repoPath, target: 'main', remoteOwner: 'test', remoteRepository: 'repo', checks: [{ name: 'base', command: 'node -e "process.exit(0)"' }] });
    const repoId = (await service.snapshot(owner)).data.repositories[0]!.id;
    await scopedDispatch(service, owner, { op: 'delivery.create', version: await version(), requestId: 'w11-webhook-order', goal: 'verify webhook secret custody', acceptance: ['signed events tracked'], budgetMicros: 1000, tasks: [{ id: 'a', repositoryId: repoId, title: 'a', prompt: 'a', acceptance: ['a'] }] });
    const configured = await scopedDispatch(service, owner, { op: 'webhook.configure', version: await version(), repositoryId: repoId, secret, enabled: true, autoRepair: false, repairSources: ['checks'] });
    assert.equal(JSON.stringify(configured).includes(secret), false);
    assert.equal((configured.result as { secretHash: string }).secretHash, '');
    assert.equal(headCount(hostStore(host)), 0);
    assert.equal(JSON.stringify(await service.snapshot(owner)).includes(secret), false);
    const initialSealed = readFileSync(webhookCredentialsFile, 'utf8');
    assert.equal(initialSealed.includes(secret), false);
    assert.equal(initialSealed.includes(Buffer.from(secret).toString('hex')), false);
    assert.equal(existsSync(credentialsFile), false, 'webhook-only custody must not create a GitHub API credential file');
    await host.close();
    host = undefined;

    // Persisted records emulate a previously accepted delivery only to exercise intake; this does not verify execution or review.
    const seeded = new CollaborationStore(stateFile);
    try {
      assert.equal(JSON.stringify(seeded.read()).includes(secret), false);
      seeded.change((state) => {
        const existing = state.orders[0]!;
        assert.ok(existing.tasks.length > 0);
        existing.status = 'accepted';
        existing.candidates = [{ repositoryId: repoId, childId: 'child', scope: 'scope', commit: head, workspace: root, branch: 'managed' }];
        state.pullRequests.push({ id: 'pull', orderId: existing.id, rootOrderId: existing.id, publications: [], repositoryId: repoId, snapshot: 'snapshot', head, branch: 'delivery', base: 'main', baseCommit: 'b'.repeat(40), number: 7, status: 'open', checks: 'unknown', review: 'unknown' });
      });
    } finally { seeded.close(); }

    host = make();
    service = await host.collaboration();
    const started = await scopedDispatch(service, owner, { op: 'team.start', version: await version(), webRoot, port: 0 });
    const address = new URL((started.result as { url: string }).url).origin;
    const send = (deliveryId: string, value: string, body: string): Promise<Response> => fetch(address + '/webhooks/github', {
      method: 'POST', headers: { 'X-GitHub-Event': 'check_run', 'X-GitHub-Delivery': deliveryId, 'X-Hub-Signature-256': sign(value, body) }, body,
    });
    assert.equal(headCount(hostStore(host)), 0);
    const success = await send('w11-delivery-1', secret, payload('success'));
    assert.equal(success.status, 202);
    assert.equal(((await success.json()) as { duplicate: boolean }).duplicate, false);
    const duplicate = await send('w11-delivery-1', secret, payload('success'));
    assert.equal(duplicate.status, 202);
    assert.equal(((await duplicate.json()) as { duplicate: boolean }).duplicate, true);
    const wrong = await send('w11-delivery-wrong', replacement, payload('success'));
    assert.equal(wrong.status, 403);
    assert.equal((await wrong.text()).includes(secret), false);
    assert.equal((await service.snapshot(owner)).data.pullRequests[0]!.checks, 'pending');
    assert.equal(headCount(hostStore(host)), 0);

    // Corrupt a genuine DPAPI entry; fail closed without writes, then restore the protected file and accept the next delivery.
    const damaged = readSealed(webhookCredentialsFile);
    const reference = Object.keys(damaged.entries)[0]!;
    damaged.entries[reference] = 'not-hex';
    writeFileSync(webhookCredentialsFile, JSON.stringify(damaged));
    const beforeTamper = JSON.stringify((await service.snapshot(owner)).data.pullRequests);
    const unavailable = await send('w11-delivery-corrupt', secret, payload('failure'));
    assert.equal(unavailable.status, 503);
    const unavailableText = await unavailable.text();
    assert.equal(unavailableText.includes(secret) || unavailableText.includes(reference), false);
    assert.equal(JSON.stringify((await service.snapshot(owner)).data.pullRequests), beforeTamper);
    assert.equal(headCount(hostStore(host)), 0);
    writeFileSync(webhookCredentialsFile, initialSealed);
    const recovered = await send('w11-delivery-2', secret, payload('failure'));
    assert.equal(recovered.status, 202);
    assert.equal((await service.snapshot(owner)).data.pullRequests[0]!.checks, 'failed');
    assert.equal(headCount(hostStore(host)), 0);

    const rotated = await scopedDispatch(service, owner, { op: 'webhook.configure', version: await version(), repositoryId: repoId, secret: replacement, enabled: true, autoRepair: false, repairSources: ['checks'] });
    assert.equal(JSON.stringify(rotated).includes(replacement), false);
    const rotatedSealed = readSealed(webhookCredentialsFile);
    assert.equal(Object.keys(rotatedSealed.entries).length, 1);
    assert.equal(Object.keys(rotatedSealed.entries).includes(reference), false);
    const rotatedText = readFileSync(webhookCredentialsFile, 'utf8');
    assert.equal(rotatedText.includes(secret) || rotatedText.includes(replacement), false);
    assert.equal((await send('w11-delivery-old', secret, payload('success'))).status, 403);
    const updated = await send('w11-delivery-new', replacement, payload('success'));
    assert.equal(updated.status, 202);
    assert.equal((await service.snapshot(owner)).data.pullRequests[0]!.checks, 'pending');
    assert.equal(headCount(hostStore(host)), 0);

    await scopedDispatch(service, owner, { op: 'webhook.disable', version: await version(), repositoryId: repoId });
    assert.equal(Object.keys(readSealed(webhookCredentialsFile).entries).length, 0);
    assert.equal((await send('w11-delivery-disabled', replacement, payload('failure'))).status, 404);
    assert.equal(headCount(hostStore(host)), 0);
  } finally {
    await host?.close();
    host = undefined;
    if (oldHome === undefined) delete process.env['ATTESTKERN_HOME']; else process.env['ATTESTKERN_HOME'] = oldHome;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { test, vi } from 'vitest';
import { DeliveryProject } from '../src/apps/server/services/delivery/DeliveryProject.ts';
import { DeliveryRepository } from '../src/apps/server/services/delivery/DeliveryRepository.ts';
import { DeliveryCapacity } from '../src/apps/server/services/delivery/DeliveryCapacity.ts';
import { DeliveryProcess } from '../src/apps/server/services/delivery/DeliveryProcess.ts';
import { DeliveryGit } from '../src/apps/server/services/delivery/DeliveryGit.ts';
import { DeliveryInput } from '../src/apps/server/services/delivery/DeliveryInput.ts';
import { createAttestKernel } from '../src/apps/embed/CreateAttestKernel.ts';
import type { ModelPort, ModelOutput, SubagentPortsShape } from '../src/host/kernel/contracts.ts';
import type { DeliveryOrder } from '../src/types/delivery/DeliveryOrder.ts';
import type { DeliveryRuntimeFactory } from '../src/apps/server/services/delivery/DeliveryRuntimeFactory.ts';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-delivery-'));
  const repo = join(root, 'repo'); mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-b', 'main'); git('config', 'core.autocrlf', 'false'); writeFileSync(join(repo, 'base.txt'), 'base\n'); git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'base');
  return { root, repo, git };
}
function task(id: string, dependsOn: string[] = []) { return { id, title: id, prompt: 'TASK_' + id, acceptance: ['write ' + id + '.txt'], dependsOn }; }
const checks = [{ name: 'native node', command: `node -e "if (process.version !== '${process.version}') process.exit(1)"`, timeoutMs: 30000 }];
const reviewModel: ModelPort = { name: 'controlled-review', generate: async () => ({ text: '{"findings":[]}' }) };
async function until(check: () => boolean | Promise<boolean>, label: string, timeout = 120000) {
  const start = Date.now(); while (!await check()) { if (Date.now() - start > timeout) throw new Error('等待超时：' + label); await delay(30); }
}
async function allReady(project: DeliveryProject, id: string): Promise<boolean> {
  const order = await project.get(id); const failed = order.tasks.find((task) => task.status === 'failed');
  if (failed !== undefined) throw new Error(failed.reason ?? 'Task failed');
  return order.tasks.every((task) => task.status === 'ready');
}
async function planned(project: DeliveryProject, specs = [task('a')]) {
  const order = await project.create({ requestId: crypto.randomUUID(), goal: 'deliver files', checks, concurrency: 3 });
  return project.savePlan(order.id, { tasks: specs, planVersion: order.planVersion });
}
function projectOf(root: string, repo: string, factory: DeliveryRuntimeFactory, capacity = new DeliveryCapacity(3)) {
  return new DeliveryProject(repo, join(root, 'data'), async () => ({ workspaceRoot: repo } as SubagentPortsShape), () => factory, capacity, new DeliveryCapacity(1), () => {});
}

test('DAG input validation rejects cycles, duplicate ids and reserved paths', () => {
  assert.throws(() => DeliveryInput.tasks([task('a', ['b']), task('b', ['a'])]), /环/);
  assert.throws(() => DeliveryInput.tasks([task('a'), task('a')]), /重复/);
  assert.throws(() => DeliveryInput.tasks([task('candidate')]), /id/);
});

test('real worktree execution, verification, independent review, candidate acceptance and restart', { timeout: 300000 }, async () => {
  const { root, repo, git } = fixture(); let executions = 0;
  const factory: DeliveryRuntimeFactory = { model: reviewModel, execute: async (workspace, sessionId) => { executions++; writeFileSync(join(workspace, 'a.txt'), 'done'); return { sessionId, steps: 1, events: [], finalText: 'implemented' }; } };
  let project = projectOf(root, repo, factory);
  try {
    const order = await planned(project);
    assert.equal((await project.create({ requestId: order.requestId })).id, order.id);
    await assert.rejects(project.start(order.id, 999), /计划已变化/);
    await project.start(order.id, order.planVersion); await project.start(order.id, order.planVersion);
    await until(async () => { const state = await project.get(order.id); if (state.tasks[0]?.status === 'failed') throw new Error(JSON.stringify(state)); return state.tasks[0]?.status === 'ready'; }, 'task ready');
    assert.equal(executions, 1); assert.equal(existsSync(join(repo, 'a.txt')), false); assert.equal(git('branch', '--show-current'), 'main');
    const ready = await project.get(order.id); assert.equal(ready.tasks[0]!.attempts[0]!.evidence[0]!.status, 'passed');
    const candidate = await project.integrate(order.id); assert.equal(candidate.status, 'awaiting_acceptance');
    await assert.rejects(project.accept(order.id, 'wrong'), /候选版本/);
    const accepted = await project.accept(order.id, candidate.candidate!.commit); assert.equal(accepted.status, 'accepted');
    await project.close(); project = projectOf(root, repo, factory);
    assert.equal((await project.get(order.id)).acceptedCommit, accepted.acceptedCommit);
    await project.archive(order.id, true); assert.equal(existsSync(ready.tasks[0]!.workspace!), false);
    assert.equal(readFileSync(join(repo, 'base.txt'), 'utf8'), 'base\n');
  } finally { await project.close(); }
});

test('changed upstream invalidates downstream and reruns it with the new artifact', { timeout: 300000 }, async () => {
  const { root, repo } = fixture(); let a = 0, b = 0;
  const factory: DeliveryRuntimeFactory = { model: reviewModel, execute: async (workspace, sessionId, prompt) => { const id = prompt.includes('TASK_b') ? 'b' : 'a'; if (id === 'a') a++; else b++; writeFileSync(join(workspace, id + '.txt'), id === 'a' ? String(a) : readFileSync(join(workspace, 'a.txt'), 'utf8')); return { sessionId, steps: 1, events: [] }; } };
  const project = projectOf(root, repo, factory);
  try {
    const order = await planned(project, [task('a'), task('b', ['a'])]); await project.start(order.id, order.planVersion);
    await until(() => allReady(project, order.id), 'initial DAG');
    const initial = await project.get(order.id); writeFileSync(join(initial.tasks[0]!.workspace!, 'a.txt'), 'external change');
    const stale = await project.get(order.id); assert.equal(stale.tasks[1]!.status, 'interrupted');
    await project.start(order.id, order.planVersion);
    await until(() => allReady(project, order.id), 'rerun DAG');
    const fresh = await project.get(order.id); assert.equal(a, 2); assert.equal(b, 2);
    assert.equal(fresh.tasks[1]!.attempts.at(-1)!.inputs['a'], fresh.tasks[0]!.attempts.at(-1)!.artifact);
    assert.equal(readFileSync(join(fresh.tasks[1]!.workspace!, 'b.txt'), 'utf8'), '2');
  } finally { await project.close(); }
});

test('paused resource waiter never starts when another order releases capacity', async () => {
  const { root, repo } = fixture(); const capacity = new DeliveryCapacity(1); let release!: () => void; let started = 0;
  const factory: DeliveryRuntimeFactory = { model: reviewModel, execute: async (_workspace, sessionId) => { started++; if (started === 1) await new Promise<void>((done) => { release = done; }); return { sessionId, steps: 1, events: [] }; } };
  const project = projectOf(root, repo, factory, capacity);
  try {
    const first = await planned(project); const second = await planned(project);
    await project.start(first.id, 1); await until(() => started === 1, 'first started');
    await project.start(second.id, 1); await until(async () => (await project.get(second.id)).tasks[0]?.status === 'queued', 'second queued');
    project.pause(second.id); release(); await until(async () => (await project.get(first.id)).tasks[0]?.status === 'ready', 'first ready'); await delay(250);
    assert.equal(started, 1); assert.equal((await project.get(second.id)).status, 'paused');
    await project.start(second.id, 1); await until(() => started === 2, 'resumed');
  } finally { release?.(); await project.close(); }
});

test('verification process owns descendants and records timeout instead of hanging', async () => {
  const { root, repo } = fixture();
  const runner = new DeliveryProcess();
  const result = await runner.run('node -e "setInterval(()=>{},1000)"', repo, join(root, 'tmp'), 2500, new AbortController().signal);
  assert.equal(result.canceled, true); assert.match(result.output, /超时/);
  const success = await runner.run('node -e "console.log(process.version)"', repo, join(root, 'tmp'), 10000, new AbortController().signal);
  assert.equal(success.exitCode, 0); assert.ok(success.output.includes(process.version));
});

test('malformed nested persistent state is rejected without overwriting original bytes', () => {
  const { root } = fixture(); const data = join(root, 'bad'); mkdirSync(data); const file = join(data, 'orders.json'); const bytes = '{"schema":1,"sequence":0,"orders":[{"id":"../unsafe"}]}'; writeFileSync(file, bytes);
  assert.throws(() => new DeliveryRepository(data)); assert.equal(readFileSync(file, 'utf8'), bytes);
});

test('seal cannot move an unrelated branch after the managed worktree branch changes', async () => {
  const { root, repo, git } = fixture(); const helper = new DeliveryGit(join(root, 'indices')); const revision = await helper.revision(repo); const head = git('rev-parse', 'HEAD');
  await assert.rejects(helper.seal(repo, revision, 'test', 'attestkern-delivery/foreign/v1/a'), /归属/); assert.equal(git('rev-parse', 'HEAD'), head);
});

test('HTTP host runs three isolated agents concurrently and canceling B preserves A/C', { timeout: 300000 }, async () => {
  const { root, repo } = fixture(); vi.stubEnv('ATTESTKERN_HOME', join(root, 'home')); const gates = new Map<string, () => void>(); const seen = new Set<string>();
  const model: ModelPort = { name: 'controlled-tools', generate: async (input: Parameters<ModelPort['generate']>[0]): Promise<ModelOutput> => {
    const text = JSON.stringify(input.messages);
    if (input.role === 'reviewer' || text.includes('ATTESTKERN_DELIVERY_REVIEW')) return { text: '{"findings":[]}' };
    const id = ['a', 'b', 'c'].find((id) => text.includes('TASK_' + id)); if (id === undefined) return { text: 'done' };
    if (input.messages.some((message) => message.role === 'tool')) return { text: 'completed ' + id };
    if (seen.has(id)) return { text: 'completed ' + id };
    seen.add(id);
    await new Promise<void>((resolve, reject) => { gates.set(id, resolve); const abort = () => reject(new Error('canceled')); input.signal?.addEventListener('abort', abort, { once: true }); if (input.signal?.aborted) abort(); });
    return { toolCalls: [{ id: 'write_' + id, name: 'write_file', arguments: { path: id + '.txt', content: id } }] };
  } };
  const token = 'delivery-http-test'; const harness = await createAttestKernel({ workspace: repo, model, pluginsDir: join(root, 'empty-plugins'), transport: { http: { port: 0, token } } });
  const rpc = async <T>(method: string, params: Record<string, unknown>): Promise<T> => { const response = await fetch(new URL('/rpc', harness.url), { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method, params }) }); const body = await response.json() as { result: T; error?: unknown }; assert.equal(body.error, undefined, JSON.stringify(body.error)); return body.result; };
  try {
    const created = await rpc<DeliveryOrder>('delivery.create', { goal: 'three files', requestId: crypto.randomUUID(), checks, concurrency: 3 });
    const plan = await rpc<DeliveryOrder>('delivery.plan', { id: created.id, tasks: [task('a'), task('b'), task('c')], planVersion: created.planVersion });
    await rpc('delivery.start', { id: plan.id, planVersion: plan.planVersion }); await until(() => seen.size === 3, 'three model calls in flight');
    await rpc('delivery.cancelTask', { id: plan.id, taskId: 'b' }); gates.get('a')!(); gates.get('c')!();
    await until(async () => { const current = await rpc<DeliveryOrder>('delivery.get', { id: plan.id }); return current.tasks.filter((row) => row.status === 'ready').length === 2 && current.tasks[1]?.status === 'canceled'; }, 'A/C done, B canceled');
    const done = await rpc<DeliveryOrder>('delivery.get', { id: plan.id }); assert.equal(existsSync(join(repo, 'a.txt')), false);
    for (const task of done.tasks.filter((row) => row.status === 'ready')) { assert.equal(readFileSync(join(task.workspace!, task.id + '.txt'), 'utf8'), task.id); const history = await rpc<{ events: unknown[] }>('delivery.conversation', { id: plan.id, taskId: task.id, attemptId: task.attempts.at(-1)!.id }); assert.ok(history.events.length > 0); }
  } finally { for (const release of gates.values()) release(); await harness.close(); vi.unstubAllEnvs(); }
});


test('paused dependency chain stays paused when upstream completion invalidates downstream', async () => {
  const { root, repo } = fixture(); let release!: () => void; let started = 0;
  const factory: DeliveryRuntimeFactory = { model: reviewModel, execute: async (_workspace, sessionId) => { started++; if (started === 1) await new Promise<void>((done) => { release = done; }); return { sessionId, steps: 1, events: [] }; } };
  const project = projectOf(root, repo, factory);
  try {
    const order = await planned(project, [task('a'), task('b', ['a'])]); await project.start(order.id, 1); await until(() => started === 1, 'upstream');
    project.pause(order.id); release(); await until(async () => (await project.get(order.id)).tasks[0]?.status === 'ready', 'upstream ready'); await delay(250);
    assert.equal((await project.get(order.id)).status, 'paused'); assert.equal(started, 1);
    await project.start(order.id, 1); await until(() => started === 2, 'downstream resumed');
  } finally { release?.(); await project.close(); }
});


test('early shell exit leaves no background descendant alive', async () => {
  const { root, repo } = fixture(); const script = join(root, 'background.cjs'); const pidFile = join(root, 'child.pid');
  writeFileSync(script, 'require("node:fs").writeFileSync(process.argv[2], String(process.pid));setInterval(()=>console.log("alive"),100)');
  const child = 'node "' + script + '" "' + pidFile + '"';
  const command = process.platform === 'win32' ? 'start "" /b ' + child + ' & node -e "setTimeout(()=>{},1000)"' : child + ' & sleep 1';
  const result = await new DeliveryProcess().run(command, repo, join(root, 'tmp'), 7000, new AbortController().signal);
  assert.ok(existsSync(pidFile), result.output); const pid = Number(readFileSync(pidFile, 'utf8')); await delay(200);
  assert.throws(() => process.kill(pid, 0));
});

test('cleanup removes worktrees from all saved plan versions and preserves the source repository', async () => {
  const { root, repo } = fixture();
  const factory: DeliveryRuntimeFactory = { model: reviewModel, execute: async (_workspace, sessionId) => ({ sessionId, steps: 0, events: [] }) };
  const project = projectOf(root, repo, factory);
  const { TaskWorkspaceManager } = await import('../src/apps/server/services/delivery/TaskWorkspaceManager.ts');
  const manager = new TaskWorkspaceManager(new DeliveryGit(join(root, 'indices')), join(root, 'data'));
  try {
    const first = await planned(project); const old = await manager.ensure(first, 'a');
    const next = project.savePlan(first.id, { tasks: [task('a')], planVersion: first.planVersion }); const fresh = await manager.ensure(next, 'a');
    assert.notEqual(old.workspace, fresh.workspace); await project.archive(first.id, true);
    assert.equal(existsSync(old.workspace), false); assert.equal(existsSync(fresh.workspace), false); assert.ok(existsSync(join(repo, 'base.txt')));
  } finally { await project.close(); }
});


test('late plan response after shutdown cannot reopen or overwrite the delivery ledger', async () => {
  const { root, repo } = fixture(); let release!: () => void; let entered = false;
  const model: ModelPort = { name: 'held-planner', generate: async () => { entered = true; await new Promise<void>((done) => { release = done; }); return { text: JSON.stringify({ tasks: [task('a')] }) }; } };
  const project = projectOf(root, repo, { model, execute: async (_workspace, sessionId) => ({ sessionId, steps: 0, events: [] }) });
  const order = await project.create({ requestId: crypto.randomUUID(), goal: 'goal', checks }); const file = join(root, 'data', 'orders.json'); const before = readFileSync(file, 'utf8');
  const pending = project.propose(order.id); await until(() => entered, 'planner entered'); await project.close(); release();
  await assert.rejects(pending, /关闭/); assert.equal(readFileSync(file, 'utf8'), before);
});


test('delivery model forwards retry resets while running and drops them after cancellation', async () => {
  const { DeliveryModel } = await import('../src/apps/server/services/delivery/DeliveryModel.ts');
  let callbacks!: Parameters<NonNullable<ModelPort['stream']>>[1]; let release!: () => void;
  const gate = new Promise<void>((done) => { release = done; });
  const inner: ModelPort = { name: 'reset-model', generate: async () => ({ text: '' }), stream: async (_request, sink) => { callbacks = sink; await gate; return { text: '' }; } };
  const controller = new AbortController(); const seen: number[] = [];
  const pending = new DeliveryModel(inner, controller.signal).stream!({ messages: [], tools: [] }, { onText: () => {}, onReset: (attempt) => seen.push(attempt) });
  callbacks.onReset?.(2); controller.abort('user'); callbacks.onReset?.(3); release();
  await assert.rejects(pending); assert.deepEqual(seen, [2]);
});

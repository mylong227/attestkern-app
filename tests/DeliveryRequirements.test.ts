import type { DeliveryOrder } from '../src/types/delivery/DeliveryOrder.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { test, vi } from 'vitest';
import { createAttestKernel } from '../src/apps/embed/CreateAttestKernel.ts';
import { DeliveryProject } from '../src/apps/server/services/delivery/DeliveryProject.ts';
import { DeliveryCapacity } from '../src/apps/server/services/delivery/DeliveryCapacity.ts';
import { DeliveryGit } from '../src/apps/server/services/delivery/DeliveryGit.ts';
import { VerificationService } from '../src/apps/server/services/delivery/VerificationService.ts';
import { DeliveryEnvironmentManager } from '../src/apps/server/services/delivery/DeliveryEnvironmentManager.ts';
import { DeliveryEnvironmentInspector } from '../src/apps/server/services/delivery/DeliveryEnvironmentInspector.ts';
import { DeliveryUsageCollector } from '../src/apps/server/services/delivery/DeliveryUsageCollector.ts';
import { DeliveryProcess } from '../src/apps/server/services/delivery/DeliveryProcess.ts';
import { DeliveryStoredState } from '../src/apps/server/services/delivery/DeliveryStoredState.ts';
import type { DeliveryRuntimeFactory } from '../src/apps/server/services/delivery/DeliveryRuntimeFactory.ts';
import type { DeliveryEvidence } from '../src/types/delivery/DeliveryEvidence.ts';
import type { ModelPort, SubagentPortsShape, SessionEvent } from '../src/host/kernel/contracts.ts';
import { TaskContractError } from '@attestkern/app-contracts/task';

const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), '交付 requirements ')); const repo = join(root, '项目 repo'); mkdirSync(repo);
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-b', 'main'); git('config', 'core.autocrlf', 'false'); writeFileSync(join(repo, 'base.txt'), 'base\n'); git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'base');
  return { root, repo, git };
};
const task = (id: string, dependsOn: string[] = []) => ({ id, title: id, prompt: 'TASK_' + id, acceptance: ['write ' + id], dependsOn, outputs: [id + '.txt'] });
const checks = [{ name: 'node', command: 'node -e "process.exit(0)"', timeoutMs: 30000 }];
const projectOf = (root: string, repo: string, factory: DeliveryRuntimeFactory) => new DeliveryProject(repo, join(root, 'data'), async () => ({ workspaceRoot: repo } as SubagentPortsShape), () => factory, new DeliveryCapacity(3), new DeliveryCapacity(1), () => {});
const until = async (ready: () => boolean | Promise<boolean>, label: string): Promise<void> => { const start = Date.now(); while (!await ready()) { if (Date.now() - start > 150000) throw new Error(label); await delay(30); } };

test('delivery create consumes TaskContract and rejects invalid constraints before capture', async () => {
  const { root, repo } = fixture();
  const project = projectOf(root, repo, { model: { name: 'controlled', generate: async () => ({ text: '{"findings":[]}' }) }, execute: async (_workspace, sessionId) => ({ sessionId, events: [], steps: 0 }) });
  try {
    await assert.rejects(
      project.create({ goal: 'invalid', acceptance: [], requestId: crypto.randomUUID(), checks }),
      TaskContractError,
    );
    const order = await project.create({
      goal: 'contract goal',
      acceptance: ['contract acceptance'],
      allowedPaths: ['src/app'],
      budget: { maxSteps: 8, timeoutMs: 600000 },
      keepOnFailure: true,
      requestId: crypto.randomUUID(),
      checks,
    });
    assert.equal(order.contract?.goal, 'contract goal');
    assert.deepEqual(order.contract?.allowedPaths, ['src/app']);
    assert.equal(order.contract?.budget?.maxSteps, 8);
    assert.equal(order.contract?.keepOnFailure, true);
  } finally {
    await project.close();
  }
});

test('target drift requires explicit new baseline; candidate retries retain evidence and clear active errors on Chinese/space paths', { timeout: 300000 }, async () => {
  const { root, repo, git } = fixture(); let candidateFinding = false;
  const model: ModelPort = { name: 'controlled', generate: async (input) => {
    if (JSON.stringify(input.messages).includes('ATTESTKERN_DELIVERY_CRITERIA')) return { text: '{"acceptance":["whole goal is verified"]}' };
    if (candidateFinding) { candidateFinding = false; return { text: '{"findings":[{"severity":"P3","path":"a.txt","line":1,"message":"controlled finding","evidence":"fixture-only"}]}' }; }
    return { text: '{"findings":[]}' };
  } };
  const project = projectOf(root, repo, { model, execute: async (workspace, sessionId) => { writeFileSync(join(workspace, 'a.txt'), 'done'); return { sessionId, steps: 1, events: [], finalText: 'implemented' }; } });
  try {
    let order = await project.create({ goal: 'deliver', requestId: crypto.randomUUID(), checks });
    const criteria = await project.proposeAcceptance(order.id); assert.deepEqual(criteria, ['whole goal is verified']);
    order = project.savePlan(order.id, { planVersion: order.planVersion, tasks: [], acceptance: criteria }); assert.deepEqual(order.acceptance, criteria);
    order = project.savePlan(order.id, { planVersion: order.planVersion, tasks: [task('a')] });
    await project.start(order.id, order.planVersion);
    await until(async () => { const state = await project.get(order.id); return state.status === 'needs_attention' && state.tasks[0]?.status === 'ready'; }, 'first task ready');
    const oldWorkspace = (await project.get(order.id)).tasks[0]!.workspace!;
    writeFileSync(join(repo, 'new-main.txt'), 'new target'); git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'advance target');
    await assert.rejects(project.integrate(order.id), /目标分支已变化/);
    order = await project.updateBase(order.id); assert.equal(order.base, git('rev-parse', 'HEAD')); assert.equal(order.planVersion, 2); assert.ok(existsSync(oldWorkspace));
    await project.start(order.id, order.planVersion);
    project.savePlan(order.id, { planVersion: order.planVersion, tasks: [{ ...task('a'), title: 'future draft' }], acceptance: order.acceptance });
    await until(async () => { const state = await project.get(order.id); if (state.tasks[0]?.status === 'failed') throw new Error(state.tasks[0].reason); return state.status === 'needs_attention' && state.tasks[0]?.status === 'ready'; }, 'rebased task ready');
    candidateFinding = true; await assert.rejects(project.integrate(order.id), /集成评审发现问题/);
    const failed = await project.get(order.id); const oldEvidence = failed.candidate!.evidence[0]!.id;
    const ready = await project.integrate(order.id); assert.equal(ready.status, 'awaiting_acceptance'); assert.equal(ready.error, undefined);
    assert.equal(ready.candidateHistory!.at(-1)!.findings.length, 1); assert.ok(ready.candidateHistory!.at(-1)!.evidence.some((item) => item.id === oldEvidence));
    assert.equal(typeof project.log(order.id, oldEvidence), 'string'); assert.ok((await project.report(order.id)).includes(oldEvidence));
    assert.ok(existsSync(join(ready.candidate!.workspace, 'new-main.txt')));
    const accepted = await project.accept(order.id, ready.candidate!.commit); assert.equal(accepted.status, 'accepted');
    await assert.rejects(project.integrate(order.id), /不可修改/); assert.equal((await project.get(order.id)).status, 'accepted'); assert.throws(() => project.cancelTask(order.id, 'a'), /不可修改/);
    await assert.rejects(project.applyDraft(order.id), /不可修改/); assert.equal((await project.get(order.id)).acceptedCommit, accepted.acceptedCommit);
    await project.archive(order.id, true); await assert.rejects(project.applyDraft(order.id), /不可修改/); await assert.rejects(project.integrate(order.id), /不可修改/); assert.equal((await project.get(order.id)).status, 'archived'); assert.equal(existsSync(oldWorkspace), false); assert.equal(readFileSync(join(repo, 'base.txt'), 'utf8'), 'base\n');
  } finally { await project.close(); }
});

test('running edits save an isolated next plan and per-order capacity wait is explicit', { timeout: 180000 }, async () => {
  const { root, repo } = fixture(); let started = 0;
  const project = projectOf(root, repo, { model: { name: 'controlled', generate: async () => ({ text: '{"findings":[]}' }) }, execute: async (_workspace, sessionId, _prompt, signal) => { started++; await new Promise<void>((resolve) => { signal.addEventListener('abort', () => resolve(), { once: true }); if (signal.aborted) resolve(); }); return { sessionId, events: [], steps: 0, aborted: true }; } });
  try {
    let order = await project.create({ goal: 'draft isolation', requestId: crypto.randomUUID(), checks, concurrency: 2 }); order = project.savePlan(order.id, { planVersion: 1, tasks: [task('a'), task('b'), task('c')] });
    await project.start(order.id, 1); await until(() => started === 2, 'two running');
    const running = await project.get(order.id); assert.equal(running.tasks[2]!.status, 'queued'); assert.match(running.tasks[2]!.reason!, /并发|资源/); assert.equal(project.list().sessionBindings!.length, 2);
    const saved = project.savePlan(order.id, { planVersion: 1, tasks: [{ ...task('a'), title: 'new a' }, task('b'), task('c', ['a'])], acceptance: ['new goal criterion'] });
    assert.equal(saved.planVersion, 1); assert.equal(saved.tasks[0]!.title, 'a'); assert.equal(saved.pendingPlan!.version, 2); assert.ok(saved.pendingPlan!.affectedTaskIds.includes('c'));
    await assert.rejects(project.applyDraft(order.id), /停止/); await project.stop(order.id);
    const applied = await project.applyDraft(order.id); assert.equal(applied.planVersion, 2); assert.equal(applied.tasks[0]!.title, 'new a'); assert.deepEqual(applied.acceptance, ['new goal criterion']); assert.equal(applied.pendingPlan, undefined);
    const persisted = JSON.parse(readFileSync(join(root, 'data', 'orders.json'), 'utf8')) as unknown; DeliveryStoredState.parse(persisted);
  } finally { await project.close(); }
});

test('verification distinguishes timeout, excluded checks and subsequent commands not run', { timeout: 90000 }, async () => {
  const { root, repo } = fixture(); const evidence: DeliveryEvidence[] = [];
  const verifier = new VerificationService(new DeliveryGit(join(root, 'indices')), new DeliveryCapacity(1));
  await assert.rejects(verifier.run(repo, [{ name: 'timeout', command: 'node -e "setTimeout(()=>{},20000)"', timeoutMs: 2000 }, ...checks], 'timeout-attempt', join(root, 'tmp'), new AbortController().signal, (item) => evidence.push(item), [{ ...checks[0]!, name: 'excluded' }]), /timed_out/);
  assert.deepEqual(evidence.map((item) => item.status), ['skipped', 'timed_out', 'not_run']); assert.ok(evidence[0]!.reason); assert.equal(evidence[2]!.exitCode, null); assert.ok(evidence[1]!.environment?.runtime.executable);
});

test('actual package manager metadata is resolved in the same check environment', { timeout: 60000 }, async () => {
  const { root, repo } = fixture(); const environment = await new DeliveryEnvironmentInspector().inspect('npm --version', repo, join(root, 'tmp'), new AbortController().signal, {});
  assert.equal(environment.packageManager.status, 'resolved'); assert.equal(environment.packageManager.name, 'npm'); assert.ok(environment.packageManager.executable); assert.match(environment.packageManager.version!, /^\d+\.\d+\.\d+/);
});

test('Windows current-directory command lookup is reflected in executable evidence', { skip: process.platform !== 'win32', timeout: 60000 }, async () => {
  const { root, repo } = fixture(); writeFileSync(join(repo, 'npm.cmd'), '@echo off\r\necho 9.8.7\r\n');
  const environment = await new DeliveryEnvironmentInspector().inspect('npm --version', repo, join(root, 'tmp'), new AbortController().signal, {});
  const actual = await new DeliveryProcess().run('npm --version', repo, join(root, 'tmp'), 15000, new AbortController().signal);
  assert.equal(environment.packageManager.executable!.toLowerCase(), join(repo, 'npm.cmd').toLowerCase()); assert.equal(environment.packageManager.version, '9.8.7'); assert.equal(actual.output.trim(), '9.8.7');
});

test('output-limit termination cannot pass verification even when the process already exited zero', async () => {
  const { root, repo } = fixture(); const evidence: DeliveryEvidence[] = [];
  const runner: DeliveryProcess = { run: async () => ({ exitCode: 0, canceled: true, reason: 'output_limit', output: 'output was limited' }) };
  await assert.rejects(new VerificationService(new DeliveryGit(join(root, 'indices')), new DeliveryCapacity(1), runner).run(repo, checks, 'overflow', join(root, 'tmp'), new AbortController().signal, (item) => evidence.push(item)), /验证未通过/);
  assert.equal(evidence[0]!.status, 'failed'); assert.equal(evidence[0]!.exitCode, 0); assert.equal(evidence[0]!.reason, 'output_limit');
});

test('process output enforces a byte limit and preserves UTF-8 across separate chunks', { timeout: 60000 }, async () => {
  const { root, repo } = fixture(); const processRunner = new DeliveryProcess();
  const unicode = await processRunner.run('node -e "const b=Buffer.from(\'中🙂\');process.stdout.write(b.subarray(0,1));setTimeout(()=>process.stdout.write(b.subarray(1)),30)"', repo, join(root, 'tmp'), 15000, new AbortController().signal);
  assert.equal(unicode.exitCode, 0); assert.equal(unicode.output, '中🙂');
  const limited = await processRunner.run('node -e "process.stdout.write(Buffer.alloc(2000001,120))"', repo, join(root, 'tmp'), 15000, new AbortController().signal);
  assert.equal(limited.reason, 'output_limit'); assert.equal(limited.canceled, true); assert.ok(limited.output.length < 2000200);
});

test('attempt environments own distinct service ports and temporary files; lockfile preparation never guesses an unlocked install', { timeout: 30000 }, async () => {
  const { root, repo } = fixture(); const manager = new DeliveryEnvironmentManager(join(root, 'environment')); const a = await manager.create('a', 'manual', new AbortController().signal); const b = await manager.create('b', 'lockfile', new AbortController().signal);
  try { assert.notEqual(a.port, b.port); assert.notEqual(a.temporaryDirectory, b.temporaryDirectory); assert.equal(a.variables['PORT'], String(a.port)); await manager.prepare(repo, a, new AbortController().signal); writeFileSync(join(repo, 'package.json'), '{"name":"fixture","version":"1.0.0"}'); await assert.rejects(manager.prepare(repo, b, new AbortController().signal), /锁文件/); }
  finally { manager.release(a); manager.release(b); }
});

test('missing and partially reported model usage remain explicit rather than fabricated zero values', () => {
  assert.deepEqual(DeliveryUsageCollector.from([]), { status: 'not_reported' });
  const event = { type: 'model', payload: { usage: { promptTokens: 12 } } } as unknown as SessionEvent;
  assert.deepEqual(DeliveryUsageCollector.from([event]), { status: 'reported', inputTokens: 12 });
  const estimate = { type: 'model', payload: { usage: { promptTokens: 3, completionTokens: 4, estimated: true } } } as unknown as SessionEvent;
  assert.deepEqual(DeliveryUsageCollector.from([estimate]), { status: 'estimated', estimatedInputTokens: 3, estimatedOutputTokens: 4 });
  assert.deepEqual(DeliveryUsageCollector.from([event, estimate]), { status: 'reported', inputTokens: 12, estimatedInputTokens: 3, estimatedOutputTokens: 4 });
});

test('reconciling an already written task commit does not create a duplicate external write', async () => {
  const { root, repo, git } = fixture(); const branch = 'attestkern-delivery/recovery/v1/a'; git('checkout', '-b', branch);
  writeFileSync(join(repo, 'result.txt'), 'written'); const helper = new DeliveryGit(join(root, 'indices')); const revision = await helper.revision(repo);
  const first = await helper.seal(repo, revision, 'delivery: result', branch); const second = await helper.seal(repo, revision, 'delivery: result', branch);
  assert.equal(first, second); assert.equal(git('rev-parse', 'HEAD'), first); assert.equal(git('rev-list', '--count', 'HEAD'), '2');
});

test('multiple review findings close individually and resolved task/candidate errors do not remain active', { timeout: 180000 }, async () => {
  const { root, repo } = fixture(); let reviews = 0;
  const finding = (message: string) => ({ severity: 'P3', path: 'a.txt', line: 1, message, evidence: 'fixture-only' });
  const project = projectOf(root, repo, { model: { name: 'review-fixture', generate: async () => ({ text: JSON.stringify({ findings: ++reviews === 1 ? [finding('one'), finding('two')] : [finding('candidate')] }), usage: { promptTokens: 3, completionTokens: 4, totalTokens: 7, estimated: true } }) }, execute: async (workspace, sessionId) => { writeFileSync(join(workspace, 'a.txt'), 'done'); return { sessionId, steps: 1, events: [], finalText: 'implemented' }; } });
  try {
    let order = await project.create({ requestId: crypto.randomUUID(), goal: 'review resolution', checks }); order = project.savePlan(order.id, { planVersion: 1, tasks: [task('a')] }); await project.start(order.id, 1);
    await until(async () => { order = await project.get(order.id); return order.status === 'needs_attention' && order.tasks[0]!.status === 'failed'; }, 'task review findings');
    const findings = order.tasks[0]!.attempts[0]!.findings; assert.equal(findings.length, 2);
    const partial = await project.resolveFinding(order.id, 'a', findings[0]!.id, 'accepted', 'controlled acceptance'); assert.equal(partial.tasks[0]!.status, 'failed');
    const ready = await project.resolveFinding(order.id, 'a', findings[1]!.id, 'dismissed', 'controlled evidence'); assert.equal(ready.tasks[0]!.status, 'ready'); assert.equal(ready.tasks[0]!.attempts[0]!.error, undefined); assert.equal(ready.tasks[0]!.attempts[0]!.reviewUsage!.status, 'estimated');
    await assert.rejects(project.integrate(order.id), /集成评审发现问题/); order = await project.get(order.id);
    const resolved = await project.resolveFinding(order.id, 'candidate', order.candidate!.findings[0]!.id, 'accepted', 'controlled acceptance'); assert.equal(resolved.status, 'awaiting_acceptance'); assert.equal(resolved.candidate!.status, 'awaiting_acceptance'); assert.equal(resolved.candidate!.error, undefined); assert.equal(resolved.error, undefined);
    await project.accept(order.id, resolved.candidate!.commit); await assert.rejects(project.resolveFinding(order.id, 'a', findings[0]!.id, 'dismissed', 'late mutation'), /不可修改/);
  } finally { await project.close(); }
});

test('isolated delivery questions use the server bridge and cancellation settles only their owning session', { timeout: 180000 }, async () => {
  const { root, repo } = fixture(); vi.stubEnv('ATTESTKERN_HOME', join(root, 'home'));
  const model: ModelPort = { name: 'ask-fixture', generate: async (input) => {
    if (JSON.stringify(input.messages).includes('ATTESTKERN_DELIVERY_REVIEW')) return { text: '{"findings":[]}' };
    if (input.messages.some((message) => message.role === 'tool')) return { text: 'completed after answer' };
    return { toolCalls: [{ id: 'ask', name: 'ask_user', arguments: { questions: [{ id: 'confirm', question: 'Continue?', options: [{ label: 'yes' }, { label: 'no' }] }] } }] };
  } };
  const harness = await createAttestKernel({ workspace: repo, model, pluginsDir: join(root, 'plugins'), transport: { http: { port: 0, token: 'question-fixture' } } });
  const rpc = async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => { const response = await fetch(new URL('/rpc', harness.url), { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer question-fixture' }, body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method, params }) }); const body = await response.json() as { result: T; error?: unknown }; assert.equal(body.error, undefined, JSON.stringify(body.error)); return body.result; };
  try {
    const order = await rpc<import('../src/types/delivery/DeliveryOrder.ts').DeliveryOrder>('delivery.create', { requestId: crypto.randomUUID(), goal: 'ask then cancel', checks });
    await rpc('delivery.plan', { id: order.id, planVersion: 1, tasks: [task('a')] }); await rpc('delivery.start', { id: order.id, planVersion: 1 });
    let pending: { requestId: string; threadId: string }[] = [];
    await until(async () => { pending = await rpc('question.pending'); if (pending.length === 1) return true; const current = await rpc<import('../src/types/delivery/DeliveryOrder.ts').DeliveryOrder>('delivery.get', { id: order.id }); if (['failed', 'ready', 'canceled'].includes(current.tasks[0]!.status)) throw new Error(current.tasks[0]!.reason ?? current.tasks[0]!.attempts.at(-1)?.summary ?? 'Task ended before asking'); return false; }, 'owned question pending');
    const snapshot = await rpc<import('../src/types/delivery/DeliverySnapshot.ts').DeliverySnapshot>('delivery.list'); assert.ok(snapshot.sessionBindings!.some((binding) => binding.sessionId === pending[0]!.threadId));
    await rpc('delivery.cancelTask', { id: order.id, taskId: 'a' });
    await until(async () => { const current = await rpc<import('../src/types/delivery/DeliveryOrder.ts').DeliveryOrder>('delivery.get', { id: order.id }); return current.tasks[0]!.status === 'canceled'; }, 'question task canceled');
    assert.deepEqual(await rpc('question.pending'), []);
  } finally { await harness.close(); vi.unstubAllEnvs(); }
});


test('compound commands keep package-manager evidence unresolved across cwd and executable changes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-compound-env-'));
  const runner: DeliveryProcess = { run: async () => { throw new Error('A compound command must not be probed as one executable'); } };
  for (const command of ['npm --version && cd nested && npm test', 'npm --version && pnpm test']) {
    const environment = await new DeliveryEnvironmentInspector(runner).inspect(command, root, join(root, 'tmp'), new AbortController().signal, {});
    assert.equal(environment.packageManager.status, 'unresolved'); assert.equal(environment.packageManager.version, undefined); assert.equal(environment.packageManager.executable, undefined); assert.equal(environment.runtime.source, 'host');
  }
});


test('ignored dependencies and internal directories do not break snapshots or enter artifacts', async () => {
  const { root, repo, git } = fixture();
  writeFileSync(join(repo, '.gitignore'), ['node_modules/', '.env'].join(String.fromCharCode(10)));
  git('add', '.gitignore'); git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'ignore dependencies');
  mkdirSync(join(repo, 'node_modules', 'fixture'), { recursive: true }); writeFileSync(join(repo, 'node_modules', 'fixture', 'index.js'), 'dependency');
  mkdirSync(join(repo, '.attestkern')); writeFileSync(join(repo, '.attestkern', 'state.json'), '{}');
  const metadata = join(root, 'metadata'); mkdirSync(metadata); writeFileSync(join(metadata, 'state.json'), '{}');
  symlinkSync(metadata, join(repo, '.attestkern-storage'), process.platform === 'win32' ? 'junction' : 'dir');
  writeFileSync(join(repo, '.env'), 'LOCAL_ONLY=fixture'); writeFileSync(join(repo, '.env.local'), 'LOCAL_OVERRIDE=fixture');
  const snapshots = new DeliveryGit(join(root, 'indices'));
  assert.equal(await snapshots.revision(repo), git('rev-parse', 'HEAD^{tree}'));
  writeFileSync(join(repo, 'app.ts'), 'export const output = 1;');
  const revision = await snapshots.revision(repo); const paths = git('ls-tree', '-r', '--name-only', revision).split(String.fromCharCode(10));
  assert.ok(paths.includes('app.ts')); assert.ok(paths.every((path) => !/^(?:node_modules|\.attestkern|\.attestkern-storage|\.env(?:\.local)?)(?:\/|$)/.test(path)));
  assert.equal(git('diff', '--cached'), '');
});


test('candidate dependencies and environment are prepared, and archived criteria remain bound to their plan', { timeout: 180000 }, async () => {
  const { root, repo, git } = fixture();
  mkdirSync(join(repo, 'vendor', 'fixture-dep'), { recursive: true });
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const options = { cwd: repo, encoding: 'utf8' as const, windowsHide: true, shell: process.platform === 'win32' };
  const version = execFileSync(npm, ['--version'], options).trim();
  writeFileSync(join(repo, '.gitignore'), 'node_modules/');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'delivery-environment-fixture', version: '1.0.0', private: true, packageManager: 'npm@' + version, dependencies: { 'delivery-fixture-dep': 'file:vendor/fixture-dep' } }));
  writeFileSync(join(repo, 'vendor', 'fixture-dep', 'package.json'), JSON.stringify({ name: 'delivery-fixture-dep', version: '1.0.0', main: 'index.cjs' }));
  writeFileSync(join(repo, 'vendor', 'fixture-dep', 'index.cjs'), 'module.exports={ready:true};');
  execFileSync(npm, ['install', '--package-lock-only', '--ignore-scripts', '--prefer-offline', '--no-audit', '--no-fund'], options);
  assert.equal(existsSync(join(repo, 'node_modules', 'delivery-fixture-dep')), false);
  git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'local locked dependency');
  const factory: DeliveryRuntimeFactory = { model: { name: 'prepared', generate: async () => ({ text: '{"findings":[]}' }) }, execute: async (workspace, sessionId) => { writeFileSync(join(workspace, 'a.txt'), 'a'); return { sessionId, steps: 1, events: [], finalText: 'a' }; } };
  let project = projectOf(root, repo, factory);
  try {
    let order = await project.create({ requestId: 'prepared', goal: 'prepared candidate', acceptance: ['criteria A'], dependencyPolicy: 'lockfile', checks: [{ name: 'dependency', command: 'node -e "if(!require(\'delivery-fixture-dep\').ready)process.exit(4)"', timeoutMs: 30000 }, { name: 'environment', command: 'node -e "if(!process.env.ATTESTKERN_TASK_PORT||process.env.PORT!==process.env.ATTESTKERN_TASK_PORT)process.exit(5)"', timeoutMs: 30000 }, { name: 'full log', command: 'node -e "console.log(\'x\'.repeat(18000))"', timeoutMs: 30000 }] });
    const id = order.id;
    order = project.savePlan(id, { planVersion: 1, tasks: [task('a')] }); await project.start(id, order.planVersion);
    await until(async () => { order = await project.get(id); if (order.tasks[0]!.status === 'failed') throw new Error(order.tasks[0]!.reason); return order.tasks[0]!.status === 'ready' && order.status !== 'running'; }, 'prepared task');
    order = await project.integrate(id);
    assert.equal(order.status, 'awaiting_acceptance'); assert.deepEqual(order.candidate!.acceptance, ['criteria A']); assert.equal(order.candidate!.planVersion, 1);
    assert.equal(order.candidate!.environment!.preparation!.command, 'npm ci'); assert.equal(order.candidate!.environment!.preparation!.exitCode, 0); assert.equal(order.candidate!.environment!.preparation!.reason, 'completed');
    assert.notEqual(order.candidate!.environment!.temporaryDirectory, order.tasks[0]!.attempts[0]!.environment!.temporaryDirectory);
    assert.ok(order.candidate!.evidence.every((item) => item.status === 'passed'));
    const longLog = order.candidate!.evidence.find((item) => item.name === 'full log')!; assert.equal(longLog.outputTruncated, true); assert.ok(project.log(id, longLog.id).includes('x'.repeat(18000))); 
    order = project.savePlan(id, { planVersion: order.planVersion, tasks: [task('a')], acceptance: ['criteria B'] });
    assert.deepEqual(order.acceptance, ['criteria B']); assert.deepEqual(order.plans[0]!.acceptance, ['criteria A']); assert.deepEqual(order.candidateHistory![0]!.acceptance, ['criteria A']); assert.equal(order.candidateHistory![0]!.planVersion, 1);
    await project.close(); project = projectOf(root, repo, factory); order = await project.get(id);
    assert.deepEqual(order.plans[0]!.acceptance, ['criteria A']); assert.deepEqual(order.candidateHistory![0]!.acceptance, ['criteria A']); assert.ok(project.log(id, longLog.id).includes('x'.repeat(18000)));
    const report = await project.report(id); assert.ok(report.includes('criteria A') && report.includes('criteria B'));
    const legacy = JSON.parse(readFileSync(join(root, 'data', 'orders.json'), 'utf8')) as { orders: DeliveryOrder[] };
    delete legacy.orders[0]!.plans[0]!.acceptance; delete legacy.orders[0]!.candidateHistory![0]!.acceptance; delete legacy.orders[0]!.candidateHistory![0]!.planVersion; delete legacy.orders[0]!.candidateHistory![0]!.environment;
    DeliveryStoredState.parse(legacy);
  } finally { await project.close(); }
});

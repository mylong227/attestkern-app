import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'vitest';
import { TaskContractEnforcer } from '../src/apps/server/services/delivery/TaskContractEnforcer.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { DeliveryCapacity } from '../src/apps/server/services/delivery/DeliveryCapacity.ts';
import { DeliveryGit } from '../src/apps/server/services/delivery/DeliveryGit.ts';
import { DeliveryProject } from '../src/apps/server/services/delivery/DeliveryProject.ts';
import type { DeliveryRuntimeFactory } from '../src/apps/server/services/delivery/DeliveryRuntimeFactory.ts';
import type { SubagentPortsShape } from '../src/host/kernel/contracts.ts';
import type { TaskContract } from '@attestkern/app-contracts/task';

const contractOf = (fields: Partial<TaskContract>): TaskContract =>
  ({ goal: 'g', acceptance: ['a'], ...fields }) as TaskContract;

test('契约路径约束：越界改动逐条拒绝，白名单/黑名单/未限制三种口径', () => {
  const enforcer = new TaskContractEnforcer();
  // 白名单：src/app 内放行，src/other 拒绝
  const scoped = contractOf({ allowedPaths: ['src/app'] });
  assert.doesNotThrow(() => enforcer.assertPathsAllowed(scoped, ['src/app/a.ts', 'src/app/sub/b.ts']));
  assert.throws(() => enforcer.assertPathsAllowed(scoped, ['src/other/a.ts']), /路径约束违规/);
  // 黑名单优先于白名单
  const forbidden = contractOf({ allowedPaths: ['src'], forbiddenPaths: ['src/secret'] });
  assert.throws(() => enforcer.assertPathsAllowed(forbidden, ['src/secret/key.ts']), /路径约束违规/);
  assert.doesNotThrow(() => enforcer.assertPathsAllowed(forbidden, ['src/ok.ts']));
  // 未声明 allowedPaths = 只受 forbidden 约束
  const open = contractOf({ forbiddenPaths: ['vendor'] });
  assert.doesNotThrow(() => enforcer.assertPathsAllowed(open, ['any/where.ts']));
  assert.throws(() => enforcer.assertPathsAllowed(open, ['vendor/x.ts']), /路径约束违规/);
  // 无契约 / 无改动 = 直接放行
  assert.doesNotThrow(() => enforcer.assertPathsAllowed(undefined, ['src/anything.ts']));
  assert.doesNotThrow(() => enforcer.assertPathsAllowed(scoped, []));
});

test('契约预算：步数/工具调用/输出 token/墙钟逐维裁决，未上报维度不裁决', () => {
  const enforcer = new TaskContractEnforcer();
  const budgeted = contractOf({ budget: { maxSteps: 5, maxToolCalls: 10, maxOutputTokens: 1000, timeoutMs: 60000 } });
  assert.doesNotThrow(() => enforcer.assertWithinBudget(budgeted, { steps: 5, toolCalls: 10, outputTokens: 1000, elapsedMs: 60000 }));
  assert.throws(() => enforcer.assertWithinBudget(budgeted, { steps: 6 }), /预算超限/);
  assert.throws(() => enforcer.assertWithinBudget(budgeted, { toolCalls: 11 }), /工具调用/);
  assert.throws(() => enforcer.assertWithinBudget(budgeted, { outputTokens: 1001 }), /输出 token/);
  assert.throws(() => enforcer.assertWithinBudget(budgeted, { elapsedMs: 60001 }), /墙钟/);
  assert.throws(
    () => enforcer.assertWithinBudget(budgeted, { steps: 9, toolCalls: 20 }),
    (error: unknown) => /步数/.test(String(error)) && /工具调用/.test(String(error)),
  );
  // 无契约 / 无预算 / 未回报用量 = 放行
  assert.doesNotThrow(() => enforcer.assertWithinBudget(undefined, { steps: 9999 }));
  assert.doesNotThrow(() => enforcer.assertWithinBudget(contractOf({}), { steps: 9999 }));
  assert.doesNotThrow(() => enforcer.assertWithinBudget(budgeted, {}));
});

test('契约预算：非法上报值不能绕过预算，合法零值与未上报维度保持原口径', () => {
  const enforcer = new TaskContractEnforcer();
  const budgeted = contractOf({ budget: { maxSteps: 5, maxToolCalls: 10, maxOutputTokens: 1000, timeoutMs: 60000 } });
  assert.doesNotThrow(() => enforcer.assertWithinBudget(budgeted, { steps: 0, toolCalls: 0, outputTokens: 0, elapsedMs: 0 }));
  // A dimension without a declared budget cap, or explicitly omitted, does not create an artificial overrun.
  assert.doesNotThrow(() => enforcer.assertWithinBudget(contractOf({ budget: { maxSteps: 5 } }), { steps: 3, toolCalls: 999 }));
  const dimensions = [
    ['steps', '步数'], ['toolCalls', '工具调用'], ['outputTokens', '输出 token'], ['elapsedMs', '墙钟'],
  ] as const;
  for (const [dimension, label] of dimensions) {
    for (const invalid of [NaN, Infinity, -Infinity, -1]) {
      const usage = { [dimension]: invalid };
      assert.throws(
        () => enforcer.assertWithinBudget(budgeted, usage),
        (error: unknown) => {
          assert.ok(error instanceof AppError);
          if (!(error instanceof AppError)) return false;
          assert.equal(error.appCode, 'conflict');
          assert.equal(error.effect, 'possible');
          assert.equal(error.retryable, false);
          assert.match(error.message, /预算超限/u);
          assert.ok(error.message.includes(label));
          assert.equal(error.message.includes('NaN'), false);
          return true;
        },
      );
    }
  }
  // Illegal measurements on one dimension and a finite overrun on another are reported together.
  assert.throws(
    () => enforcer.assertWithinBudget(budgeted, { steps: 6, outputTokens: NaN, elapsedMs: 60001 }),
    (error: unknown) => {
      assert.ok(error instanceof AppError);
      if (!(error instanceof AppError)) return false;
      assert.match(error.message, /步数 5\/6/u);
      assert.match(error.message, /非法上报值：输出 token/u);
      assert.match(error.message, /墙钟毫秒 60000\/60001/u);
      return true;
    },
  );
  // Unconstrained dimensions keep the existing no-adjudication behavior even when a reported measurement is unusual.
  const cappedSteps = contractOf({ budget: { maxSteps: 5 } });
  assert.doesNotThrow(() => enforcer.assertWithinBudget(cappedSteps, { steps: 5, outputTokens: 1000 }));
  assert.doesNotThrow(() => enforcer.assertWithinBudget(cappedSteps, { steps: 5, outputTokens: NaN }));
});

test('契约 keepOnFailure：显式 false 不保留，缺省保留', () => {
  const enforcer = new TaskContractEnforcer();
  assert.equal(enforcer.shouldKeepOnFailure(undefined), true);
  assert.equal(enforcer.shouldKeepOnFailure(contractOf({})), true);
  assert.equal(enforcer.shouldKeepOnFailure(contractOf({ keepOnFailure: true })), true);
  assert.equal(enforcer.shouldKeepOnFailure(contractOf({ keepOnFailure: false })), false);
});

test('改动路径收集：非 git 工作区回空表，git 原始 NUL 输出保留文件名且拒绝重命名隐藏删除侧', async () => {
  const enforcer = new TaskContractEnforcer();
  // git 失败（假 runner 抛错）→ 回空表 = 不收紧
  const empty = await enforcer.changedPaths(() => Promise.reject(new Error('no git')), 'D:/nowhere-workspace', 'a'.repeat(40));
  assert.deepEqual(empty, []);
  // 工作区不存在 → 回空表
  assert.deepEqual(await enforcer.changedPaths(() => Promise.resolve('x'), 'D:/definitely-missing-ws', 'a'.repeat(40)), []);
  // 基线非提交哈希 → 回空表（fail-soft 口径）
  assert.deepEqual(await enforcer.changedPaths(() => Promise.resolve('src/a.ts'), process.cwd(), 'not-a-hash'), []);
  // 正常 runner：-z 原始差异拆成路径数组，空格和 Unicode 不做 trim/引号还原（用真实存在的目录绕过 existsSync 门）
  const argsSeen: readonly string[][] = [];
  const paths = await enforcer.changedPaths(
    (_cwd, args, _signal, preserveWhitespace) => {
      assert.equal(preserveWhitespace, true);
      (argsSeen as string[][]).push([...args]);
      return Promise.resolve('src/a.ts\0 src/基.ts\0src/with\nnewline.ts\0');
    },
    process.cwd(),
    'a'.repeat(40),
  );
  assert.deepEqual(paths, ['src/a.ts', ' src/基.ts', 'src/with\nnewline.ts']);
  assert.equal(argsSeen[0]?.includes('--no-renames'), true);
  assert.equal(argsSeen[0]?.includes('-z'), true);
});

test('real Git rename and quoted names keep the deletion path visible to forbiddenPaths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-contract-git-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  try {
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
    git('init', '-b', 'main');
    git('config', 'core.quotePath', 'true');
    mkdirSync(join(repo, 'secret'));
    writeFileSync(join(repo, 'secret', 'private.txt'), 'base secret\n');
    git('add', '--', 'secret/private.txt');
    git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '--quiet', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    renameSync(join(repo, 'secret', 'private.txt'), join(repo, 'public.txt'));
    writeFileSync(join(repo, '基.txt'), 'unicode\n');
    writeFileSync(join(repo, ' leading.txt'), 'leading space\n');
    git('add', '--all');
    git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '--quiet', '-m', 'rename and add names');

    const delivery = new DeliveryGit(join(root, 'indices'));
    const enforcer = new TaskContractEnforcer();
    const run = (cwd: string, args: readonly string[], signal?: AbortSignal, raw?: boolean): Promise<string> =>
      delivery.run(cwd, args, signal, undefined, raw);
    const paths = await enforcer.changedPaths(run, repo, base);
    assert.ok(paths.includes(' leading.txt'));
    assert.ok(paths.includes('基.txt'));
    assert.ok(paths.includes('secret/private.txt'), 'the rename deletion side must remain visible');
    assert.ok(paths.includes('public.txt'));
    assert.equal(paths.some((path) => path.includes('"') || path.includes('\\345')), false, 'quoted octal names must not reach matching');
    assert.doesNotThrow(() => enforcer.assertPathsAllowed(contractOf({ allowedPaths: ['secret', '基.txt', ' leading.txt', 'public.txt'] }), paths));
    assert.throws(() => enforcer.assertPathsAllowed(contractOf({ forbiddenPaths: ['secret'] }), paths), /路径约束违规/);
    assert.throws(() => enforcer.assertPathsAllowed(contractOf({ allowedPaths: ['public.txt', '基.txt'] }), paths), /路径约束违规/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('real task execution contract sees uncommitted forbidden changes before verification', { timeout: 90000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-contract-execution-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  const projectOf = (factory: DeliveryRuntimeFactory): DeliveryProject =>
    new DeliveryProject(repo, join(root, 'data'), async () => ({ workspaceRoot: repo } as SubagentPortsShape), () => factory, new DeliveryCapacity(1), new DeliveryCapacity(1), () => {});
  const factory: DeliveryRuntimeFactory = {
    model: { name: 'controlled-review', generate: async () => ({ text: '{"findings":[]}' }) },
    execute: async (workspace, sessionId) => {
      writeFileSync(join(workspace, 'allowed.txt'), 'allowed\n');
      writeFileSync(join(workspace, 'forbidden.txt'), 'not allowed\n');
      return { sessionId, steps: 1, events: [], finalText: 'done' };
    },
  };
  const project = projectOf(factory);
  try {
    git('init', '-b', 'main');
    git('config', 'core.autocrlf', 'false');
    writeFileSync(join(repo, 'base.txt'), 'base\n');
    git('add', '--', 'base.txt');
    git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '--quiet', '-m', 'base');
    let order = await project.create({
      requestId: 'contract-pending-paths',
      goal: 'stay inside allowed path',
      acceptance: ['allowed path only'],
      allowedPaths: ['allowed.txt'],
      checks: [{ name: 'node', command: 'node -e "process.exit(0)"', timeoutMs: 30000 }],
    });
    order = project.savePlan(order.id, {
      planVersion: order.planVersion,
      tasks: [{ id: 'a', title: 'a', prompt: 'edit', acceptance: ['allowed path only'], dependsOn: [], outputs: ['allowed.txt'] }],
    });
    await project.start(order.id, order.planVersion);
    const deadline = Date.now() + 75000;
    for (;;) {
      order = await project.get(order.id);
      const task = order.tasks[0]!;
      if (task.status === 'failed') {
        assert.match(task.reason ?? '', /路径约束违规.*forbidden\.txt/u);
        assert.equal(task.attempts[0]?.revision, undefined, 'the contract rejects changes before verification records evidence');
        assert.equal(task.attempts[0]?.evidence.length, 0);
        assert.equal(existsSync(join(task.workspace!, 'forbidden.txt')), true, 'default keepOnFailure keeps the worktree for investigation');
        break;
      }
      if (task.status === 'ready' || task.status === 'integrated') throw new Error('a task outside allowedPaths became ready');
      if (Date.now() > deadline) throw new Error('delivery task did not settle: ' + task.status);
      await delay(50);
    }
    assert.equal(order.status, 'needs_attention');
  } finally {
    await project.close();
    rmSync(root, { recursive: true, force: true });
  }
});

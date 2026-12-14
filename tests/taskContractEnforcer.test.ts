import assert from 'node:assert/strict';
import { test } from 'vitest';
import { TaskContractEnforcer } from '../src/apps/server/services/delivery/TaskContractEnforcer.ts';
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

test('契约 keepOnFailure：显式 false 不保留，缺省保留', () => {
  const enforcer = new TaskContractEnforcer();
  assert.equal(enforcer.shouldKeepOnFailure(undefined), true);
  assert.equal(enforcer.shouldKeepOnFailure(contractOf({})), true);
  assert.equal(enforcer.shouldKeepOnFailure(contractOf({ keepOnFailure: true })), true);
  assert.equal(enforcer.shouldKeepOnFailure(contractOf({ keepOnFailure: false })), false);
});

test('改动路径收集：非 git 工作区回空表，git 差异按行拆分', async () => {
  const enforcer = new TaskContractEnforcer();
  // git 失败（假 runner 抛错）→ 回空表 = 不收紧
  const empty = await enforcer.changedPaths(() => Promise.reject(new Error('no git')), 'D:/nowhere-workspace', 'a'.repeat(40));
  assert.deepEqual(empty, []);
  // 工作区不存在 → 回空表
  assert.deepEqual(await enforcer.changedPaths(() => Promise.resolve('x'), 'D:/definitely-missing-ws', 'a'.repeat(40)), []);
  // 基线非提交哈希 → 回空表（fail-soft 口径）
  assert.deepEqual(await enforcer.changedPaths(() => Promise.resolve('src/a.ts'), process.cwd(), 'not-a-hash'), []);
  // 正常 runner：多行差异拆成路径数组（用真实存在的目录绕过 existsSync 门）
  const paths = await enforcer.changedPaths(
    () => Promise.resolve('src/a.ts\nsrc/b.ts\n'),
    process.cwd(),
    'a'.repeat(40),
  );
  assert.deepEqual(paths, ['src/a.ts', 'src/b.ts']);
});

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { TaskContractError, validateTaskContract } from '@attestkern/app-contracts/task';

test('任务契约：目标/验收必填，路径必须工作区相对，预算为正数', () => {
  const contract = validateTaskContract({
    goal: '修复登录超时',
    acceptance: ['npm run test:auth 通过', '登录 p95 < 300ms'],
    allowedPaths: ['src/auth', 'tests/auth'],
    budget: { maxSteps: 12, timeoutMs: 600000 },
    keepOnFailure: true,
  });
  assert.equal(contract.goal, '修复登录超时');
  assert.deepEqual(contract.allowedPaths, ['src/auth', 'tests/auth']);
  assert.equal(contract.budget?.maxSteps, 12);
  assert.equal(contract.keepOnFailure, true);
});

test('任务契约：拒绝空目标/空验收/绝对路径/穿越路径/非正预算', () => {
  for (const input of [
    { goal: '', acceptance: ['x'] },
    { goal: 'x', acceptance: [] },
    { goal: 'x', acceptance: ['x'], allowedPaths: ['C:/outside'] },
    { goal: 'x', acceptance: ['x'], allowedPaths: ['../outside'] },
    { goal: 'x', acceptance: ['x'], budget: { maxSteps: 0 } },
    { goal: 'x', acceptance: ['x'], budget: { timeoutMs: -1 } },
  ]) {
    assert.throws(() => validateTaskContract(input), TaskContractError);
  }
});
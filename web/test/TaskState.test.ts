// 任务页状态派生（设计 §5.1 / §6）：过程统计、折叠摘要与唯一状态胶囊的纯函数判据。
//
// 钉住三件容易漂移的口径：
//   · 失败步骤排除「用户中止」；失败的更新工具调用不计入「更新」；
//   · 折叠摘要零值整项省略、失败项带 fail 标记（可独立成按钮）；
//   · 结果未知先于失败判定（停止超时 / needs_reconciliation 同时带 failure 与 outcome）。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { TaskState, TASK_PHASE, formatClock } from '../src/ui/models/TaskState.ts';
import type { TaskStatusInput } from '../src/ui/models/TaskState.ts';
import type { ThreadEvent } from '../src/types/Models.ts';

/** 造事件（时间戳缺省 0）。 */
function ev(id: string, type: string, payload: Record<string, unknown> = {}): ThreadEvent {
  return { id, type, timestamp: 0, payload } as ThreadEvent;
}

/** 状态胶囊输入的最小基线（新任务态）。 */
const BASE: TaskStatusInput = {
  threadId: null,
  events: [],
  busy: false,
  question: false,
  approval: false,
  pendingPrompt: null,
  stopPending: false,
  outcome: null,
  failure: null,
  loadError: null,
  elapsedMs: 0,
  elapsedVisible: false,
};

test('formatClock：mm:ss 两位对齐（唯一实时运行计时格式）', () => {
  assert.strictEqual(formatClock(0), '00:00');
  assert.strictEqual(formatClock(5_000), '00:05');
  assert.strictEqual(formatClock(276_000), '04:36');
  assert.strictEqual(formatClock(3_600_000), '60:00');
  assert.strictEqual(formatClock(-50), '00:00');
});

test('processStats：命令 / 更新 / 失败 / 思考与轮数同源派生', () => {
  const events: ThreadEvent[] = [
    ev('u1', 'user', { content: '做事' }),
    ev('r1', 'reasoning', { content: '先读' }),
    ev('r2', 'reasoning', { content: '再改' }),
    ev('a1', 'assistant', { content: '说明' }),
    ev('c1', 'tool_call', { callId: 'k1', name: 'shell', args: { cmd: 'ls' } }),
    ev('c2', 'tool_call', { callId: 'k2', name: 'write_file', args: { path: 'a.ts' } }),
    ev('c3', 'tool_call', { callId: 'k3', name: 'edit_file', args: { path: 'b.ts' } }),
    ev('x1', 'tool_result', { callId: 'k1', ok: true }),
    ev('x2', 'tool_result', { callId: 'k2', ok: true }),
    ev('x3', 'tool_result', { callId: 'k3', ok: false, output: '失败' }),
    ev('x4', 'tool_result', { callId: 'k4', ok: false, aborted: true }),
  ];
  const stats = TaskState.processStats(events);
  assert.strictEqual(stats.turns, 1);
  assert.strictEqual(stats.thinking, 2);
  assert.strictEqual(stats.tools, 3);
  assert.strictEqual(stats.steps, 6, '2 思考 + 1 旁白 + 3 工具调用');
  assert.strictEqual(stats.commands, 1);
  assert.strictEqual(stats.updates, 1, '失败的 edit_file 不计入更新');
  assert.strictEqual(stats.failures, 1, '用户中止（aborted）不计入步骤失败');
  assert.strictEqual(TaskState.failureCount(events), 1);
});

test('summaryParts：零值省略，失败项带 fail 标记，首项恒为「过程」', () => {
  const stats = TaskState.processStats([
    ev('u1', 'user'),
    ev('r1', 'reasoning'),
    ev('r2', 'reasoning'),
    ev('c1', 'tool_call', { callId: 'k1', name: 'shell' }),
    ev('c2', 'tool_call', { callId: 'k2', name: 'write_file' }),
    ev('x2', 'tool_result', { callId: 'k2', ok: true }),
    ev('x3', 'tool_result', { callId: 'k3', ok: false }),
  ]);
  const parts = TaskState.summaryParts(stats);
  assert.deepStrictEqual(
    parts.map((p) => p.text),
    ['过程', '1 命令', '1 更新', '1 个步骤失败'],
  );
  assert.strictEqual(parts[0]?.key, 'head');
  assert.strictEqual(parts[parts.length - 1]?.fail, true);

  const bare = TaskState.summaryParts(TaskState.processStats([ev('u1', 'user')]));
  assert.deepStrictEqual(
    bare.map((p) => p.text),
    ['过程'],
    '没有过程步骤时只留「过程」',
  );
});

test('deriveStatus：新任务无计时无 tab；准备中 / 进行中给出唯一状态与计时', () => {
  const fresh = TaskState.deriveStatus(BASE);
  assert.strictEqual(fresh.phase, TASK_PHASE.NEW);
  assert.strictEqual(fresh.label, '新任务');
  assert.strictEqual(fresh.showTabs, false);
  assert.strictEqual(fresh.running, false);

  const preparing = TaskState.deriveStatus({
    ...BASE,
    pendingPrompt: { text: '开始', images: 0, files: [], at: 1, phase: 'submitting' },
    elapsedMs: 5_000,
    elapsedVisible: true,
  });
  assert.strictEqual(preparing.phase, TASK_PHASE.PREPARING);
  assert.strictEqual(preparing.label, '准备中');
  assert.strictEqual(preparing.time, '00:05');
  assert.strictEqual(preparing.running, true);
  assert.strictEqual(preparing.showTabs, true);

  const running = TaskState.deriveStatus({
    ...BASE,
    threadId: 't1',
    busy: true,
    events: [ev('u1', 'user')],
    elapsedMs: 276_000,
    elapsedVisible: true,
  });
  assert.strictEqual(running.phase, TASK_PHASE.RUNNING);
  assert.strictEqual(running.label, '进行中');
  assert.strictEqual(running.time, '04:36');
  assert.strictEqual(running.tone, 'run');
  assert.strictEqual(running.running, true);
});

test('deriveStatus：等你回答 / 等你批准 / 正在停止 优先于进行中', () => {
  const waiting = TaskState.deriveStatus({ ...BASE, threadId: 't1', busy: true, question: true });
  assert.strictEqual(waiting.phase, TASK_PHASE.ANSWER);
  assert.strictEqual(waiting.label, '等你回答');
  assert.strictEqual(waiting.tone, 'warn');

  const approval = TaskState.deriveStatus({ ...BASE, threadId: 't1', busy: true, approval: true });
  assert.strictEqual(approval.phase, TASK_PHASE.APPROVAL);
  assert.strictEqual(approval.label, '等你批准');

  const stopping = TaskState.deriveStatus({ ...BASE, threadId: 't1', busy: true, stopPending: true });
  assert.strictEqual(stopping.phase, TASK_PHASE.STOPPING);
  assert.strictEqual(stopping.label, '正在停止');
  assert.strictEqual(stopping.running, false);
});

test('deriveStatus：完成显示静态有效用时；有失败步骤时并排给出失败数', () => {
  const events: ThreadEvent[] = [
    ev('u1', 'user'),
    ev('c1', 'tool_call', { callId: 'k1', name: 'shell' }),
    ev('x1', 'tool_result', { callId: 'k1', ok: false }),
  ];
  const done = TaskState.deriveStatus({
    ...BASE,
    threadId: 't1',
    events,
    outcome: 'completed',
    elapsedMs: 65_000,
    elapsedVisible: true,
  });
  assert.strictEqual(done.phase, TASK_PHASE.COMPLETED);
  assert.strictEqual(done.label, '已完成');
  assert.strictEqual(done.tone, 'ok');
  assert.ok(done.time.includes('有效用时') && done.time.includes('1分5秒'));
  assert.strictEqual(done.failures, 1);
  assert.strictEqual(done.running, false);
  assert.strictEqual(done.showTabs, true);
});

test('deriveStatus：失败按提交级 / 可重试 / 不可重试分档', () => {
  const submit = TaskState.deriveStatus({
    ...BASE,
    failure: { scope: 'submit', message: '没发出去', retryable: true, at: 1 },
    outcome: 'failed',
  });
  assert.strictEqual(submit.phase, TASK_PHASE.FAILED);
  assert.strictEqual(submit.label, '未开始 · 发送失败');
  assert.strictEqual(submit.showTabs, false);

  const retry = TaskState.deriveStatus({
    ...BASE,
    threadId: 't1',
    events: [ev('u1', 'user')],
    failure: { scope: 'turn', message: '失败', retryable: true, at: 1 },
    outcome: 'failed',
  });
  assert.strictEqual(retry.label, '运行失败 · 可重试');
  assert.strictEqual(retry.tone, 'err');

  const hard = TaskState.deriveStatus({
    ...BASE,
    threadId: 't1',
    events: [ev('u1', 'user')],
    failure: { scope: 'turn', message: '失败', retryable: false, at: 1 },
    outcome: 'failed',
  });
  assert.strictEqual(hard.label, '运行失败');
});

test('deriveStatus：结果未知先于失败（停止超时同时带 unknown failure 与 outcome）', () => {
  const timeout = TaskState.deriveStatus({
    ...BASE,
    threadId: 't1',
    events: [ev('u1', 'user')],
    outcome: 'unknown',
    failure: {
      scope: 'turn',
      unknown: true,
      message: '结果未知：停止尚未得到确认',
      retryable: false,
      at: 1,
    },
  });
  assert.strictEqual(timeout.phase, TASK_PHASE.UNKNOWN);
  assert.strictEqual(timeout.label, '结果未知');
  assert.strictEqual(timeout.tone, 'warn');

  const onlyFlag = TaskState.deriveStatus({
    ...BASE,
    threadId: 't1',
    events: [ev('u1', 'user')],
    failure: { scope: 'turn', unknown: true, message: '待核对', retryable: false, at: 1 },
  });
  assert.strictEqual(onlyFlag.phase, TASK_PHASE.UNKNOWN, 'failure.unknown 单独出现也归结果未知');
});

test('deriveStatus：已停止 / 已取消 / 已中断 / 读取失败 各有专名', () => {
  const stopped = TaskState.deriveStatus({
    ...BASE,
    threadId: 't1',
    events: [ev('u1', 'user')],
    outcome: 'stopped',
    elapsedMs: 65_000,
    elapsedVisible: true,
  });
  assert.strictEqual(stopped.phase, TASK_PHASE.STOPPED);
  assert.strictEqual(stopped.label, '已停止');
  assert.ok(stopped.time.includes('有效用时'));

  const canceled = TaskState.deriveStatus({ ...BASE, threadId: 't1', outcome: 'canceled' });
  assert.strictEqual(canceled.label, '已取消 · 尚未开始');

  const interrupted = TaskState.deriveStatus({ ...BASE, threadId: 't1', outcome: 'interrupted' });
  assert.strictEqual(interrupted.label, '已中断 · 可重试');
  assert.strictEqual(interrupted.tone, 'warn');

  const loadFailed = TaskState.deriveStatus({ ...BASE, threadId: 't1', loadError: '网络断开' });
  assert.strictEqual(loadFailed.phase, TASK_PHASE.LOAD_FAILED);
  assert.strictEqual(loadFailed.label, '读取失败');
  assert.strictEqual(loadFailed.tone, 'err');
});

test('deriveStatus：服务端 canceled / interrupted 状态优先于 failure 分支（专名胶囊）', () => {
  // operations 终态 canceled/interrupted 会同时带 failure 与 outcome：胶囊用专名，不用「运行失败」。
  const canceled = TaskState.deriveStatus({
    ...BASE,
    threadId: 't1',
    events: [ev('u1', 'user')],
    outcome: 'canceled',
    failure: { scope: 'turn', message: '已取消', retryable: false, at: 1 },
  });
  assert.strictEqual(canceled.phase, TASK_PHASE.CANCELED);
  assert.strictEqual(canceled.label, '已取消 · 尚未开始');

  const interrupted = TaskState.deriveStatus({
    ...BASE,
    threadId: 't1',
    events: [ev('u1', 'user')],
    outcome: 'interrupted',
    failure: { scope: 'turn', message: '已中断', retryable: true, at: 1 },
  });
  assert.strictEqual(interrupted.phase, TASK_PHASE.INTERRUPTED);
  assert.strictEqual(interrupted.label, '已中断 · 可重试');
  assert.strictEqual(interrupted.tone, 'warn');
});

// —— 全页面 CR（2026-12-27）：新任务态判定单一口径 ——

/** isNewTaskView 输入基线（与 BASE 同步的新任务态）。 */
const NEW_BASE = {
  threadId: null,
  events: [] as ThreadEvent[],
  busy: false,
  liveInputs: 0,
  streaming: '',
  pendingPrompt: null,
  failure: null,
  outcome: null,
};

test('isNewTaskView：中栏首屏与右栏旁注共用的唯一判定（八项全空才是新任务）', () => {
  assert.strictEqual(TaskState.isNewTaskView(NEW_BASE), true, '全空 = 新任务首屏');
  // 任一项非空都退出新任务态——逐项钉死，防止两栏手写口径再漂移。
  assert.strictEqual(
    TaskState.isNewTaskView({ ...NEW_BASE, threadId: 't1' }),
    false,
    '已有会话 id',
  );
  assert.strictEqual(
    TaskState.isNewTaskView({ ...NEW_BASE, events: [ev('u1', 'user')] }),
    false,
    '已有事件',
  );
  assert.strictEqual(TaskState.isNewTaskView({ ...NEW_BASE, busy: true }), false, '回合在跑');
  assert.strictEqual(
    TaskState.isNewTaskView({ ...NEW_BASE, liveInputs: 1 }),
    false,
    '有活跃工具行',
  );
  assert.strictEqual(
    TaskState.isNewTaskView({ ...NEW_BASE, streaming: '生成中' }),
    false,
    '有流式文本',
  );
  assert.strictEqual(
    TaskState.isNewTaskView({
      ...NEW_BASE,
      pendingPrompt: { text: 'x', images: 0, files: [], at: 1, phase: 'submitting' },
    }),
    false,
    '有即时任务卡',
  );
  assert.strictEqual(
    TaskState.isNewTaskView({
      ...NEW_BASE,
      failure: { scope: 'submit', message: '发送失败', retryable: true, at: 1 },
    }),
    false,
    '有失败回执',
  );
  assert.strictEqual(
    TaskState.isNewTaskView({ ...NEW_BASE, outcome: 'stopped' }),
    false,
    '有收束结果（上次任务收据不该被旁注占位吞掉）',
  );
});

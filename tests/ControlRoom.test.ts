// [互链] 同一功能的两端：web/test/controlTab.test.tsx（控制室面板渲染/路由）。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import type { SessionEvent } from '../src/host/kernel/contracts.ts';
import { ProofTurnSlicer } from '../src/apps/server/services/proof/ProofTurnSlicer.ts';
import { FleetLaneParser } from '../src/apps/server/services/fleet/FleetLaneParser.ts';
import { FleetRegistry } from '../src/apps/server/services/fleet/FleetRegistry.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

/** 构造一条最小会话事件。 */
function event(index: number, type: SessionEvent['type'], payload: unknown = {}): SessionEvent {
  return {
    id: `evt_${String(index)}`,
    sessionId: 'sess_test',
    type,
    timestamp: new Date(1_700_000_000_000 + index * 1000).toISOString(),
    payload,
  };
}

test('ProofTurnSlicer：系统回合不占用用户轮次，首个人类回合从 1 开始', () => {
  const slices = ProofTurnSlicer.slice([
    event(0, 'system', { content: 'boot' }),
    event(1, 'assistant', { content: 'hi' }),
    event(2, 'user', { content: 'first' }),
    event(3, 'assistant', { content: 'a1' }),
    event(4, 'user', { content: 'second' }),
    event(5, 'assistant', { content: 'a2' }),
  ]);
  assert.deepEqual(
    slices.map((s) => ({ index: s.turnIndex, display: s.displayIndex, system: s.systemTurn })),
    [
      { index: 0, display: 0, system: true },
      { index: 1, display: 1, system: false },
      { index: 2, display: 2, system: false },
    ],
  );
  assert.equal(ProofTurnSlicer.eventsOf([], slices[1]!).length, 0, '空事件流切片为空');
});

test('ProofTurnSlicer：正常首条 user 不产生系统回合', () => {
  const slices = ProofTurnSlicer.slice([
    event(0, 'user', { content: 'one' }),
    event(1, 'assistant', { content: 'a' }),
    event(2, 'user', { content: 'two' }),
  ]);
  assert.deepEqual(slices.map((s) => [s.turnIndex, s.displayIndex, s.systemTurn]), [
    [0, 1, false],
    [1, 2, false],
  ]);
});

test('FleetLaneParser：subagent 结果文本解析为诚实状态与补丁信息', () => {
  const output = [
    '[子智能体 sess_child_1] 18 步 / 1200ms 未完成：达步数上限',
    '改动文件：src/a.ts、src/b.ts',
    'patch 在 `.attestkern/subagent-patches/sess_child_1.patch`',
  ].join('\n');
  const nodes = FleetLaneParser.parse(
    [
      event(0, 'tool_call', { callId: 'c1', name: 'subagent', args: { task: '补类型' } }),
      event(1, 'tool_result', { callId: 'c1', ok: true, output }),
    ],
    'sess_parent',
  );
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0]?.childSessionId, 'sess_child_1');
  assert.equal(nodes[0]?.status, 'truncated', 'truncated 必须优先于 ok');
  assert.equal(nodes[0]?.steps, 18);
  assert.equal(nodes[0]?.durationMs, 1200);
  assert.deepEqual(nodes[0]?.changedFiles, ['src/a.ts', 'src/b.ts']);
  assert.equal(nodes[0]?.patchPath, '.attestkern/subagent-patches/sess_child_1.patch');
});

test('FleetLaneParser：运行中的 lane 不补 0，保留未上报语义', () => {
  const nodes = FleetLaneParser.parse(
    [event(0, 'tool_call', { callId: 'c1', name: 'subagent', args: { task: '还在跑' } })],
    'sess_parent',
  );
  assert.equal(nodes[0]?.status, 'running');
  assert.equal(nodes[0]?.steps, undefined);
  assert.equal(nodes[0]?.tokens, undefined);
  assert.equal(nodes[0]?.changedFiles, undefined);
});

test('FleetLaneParser：非 subagent 调用不产生车道', () => {
  const nodes = FleetLaneParser.parse(
    [event(0, 'tool_call', { callId: 'c1', name: 'read_file', args: { path: 'a' } })],
    'sess_parent',
  );
  assert.equal(nodes.length, 0);
});

test('FleetRegistry：运行中车道从共享父子树补子会话 id（alpha.21）', async () => {
  const registry = new FleetRegistry({
    events: () =>
      Promise.resolve([event(0, 'tool_call', { callId: 'c1', name: 'subagent', args: { task: '还在跑' } })]),
    workspaceRoot: () => 'D:/work',
    childOfCall: (callId) => (callId === 'c1' ? 'sess_child_live' : undefined),
  });
  const snapshot = await registry.snapshotOf('sess_parent');
  assert.equal(snapshot.nodes.length, 1);
  assert.equal(snapshot.nodes[0]?.status, 'running');
  assert.equal(snapshot.nodes[0]?.childSessionId, 'sess_child_live', '启动即登记，不必等 tool_result');
});

test('FleetRegistry：事件流不可读返回快照级错误，不伪装成空编队', async () => {
  const registry = new FleetRegistry({
    events: () => Promise.reject(new Error('archive broken')),
    workspaceRoot: () => 'D:/work',
  });
  const snapshot = await registry.snapshotOf('sess_parent');
  assert.match(snapshot.error ?? '', /archive broken/u);
  assert.equal(snapshot.nodes.length, 0);
});

test('FleetLaneParser：非法事件与超范围统计字段逐项降级不打断其他车道', () => {
  const secret = 'untrusted-fleet-error-body';
  const hostileEvent = new Proxy(
    { type: 'tool_call', timestamp: new Date().toISOString(), payload: {} },
    {
      get() { throw new Error(secret); },
    },
  ) as SessionEvent;
  const call = event(0, 'tool_call', { callId: 'c1', name: 'subagent', args: { task: '仍可见任务' } });
  const huge = '9'.repeat(400);
  const result = event(1, 'tool_result', {
    callId: 'c1',
    ok: true,
    output: `[子智能体 sess_overflow] ${huge} 步 / 12ms 未完成：达步数上限\n改动文件：src/a.ts、src/b.ts`,
  });
  const nodes = FleetLaneParser.parse([hostileEvent, null as unknown as SessionEvent, call, result], 'sess_parent');
  assert.equal(nodes.length, 1);
  const node = nodes[0]!;
  assert.equal(node.status, 'truncated');
  assert.equal(node.childSessionId, 'sess_overflow');
  assert.equal(node.steps, undefined, 'non-representable counts are reported as unknown, not Infinity or 0');
  assert.equal(node.durationMs, 12);
  assert.deepEqual(node.changedFiles, ['src/a.ts', 'src/b.ts']);
  assert.equal(JSON.stringify(node).includes(secret), false);
  // A non-iterable event collection is treated as empty by the pure parser and as a snapshot error by the registry.
  assert.deepEqual(FleetLaneParser.parse(null as unknown as readonly SessionEvent[], 'sess_parent'), []);
  // An overflow on only one numeric field must not discard the other valid metric.
  const durationBad = FleetLaneParser.parse([
    call,
    event(1, 'tool_result', { callId: 'c1', ok: true, output: `[子智能体 sess_overflow] 7 步 / ${huge}ms 未完成：达步数上限` }),
  ], 'sess_parent');
  assert.equal(durationBad[0]?.steps, 7);
  assert.equal(durationBad[0]?.durationMs, undefined);
});

test('FleetRegistry：事件流畸形、父子树与轨迹探测故障不逃出快照且保留已确认事实', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-fleet-registry-'));
  const secret = 'fleet-hostile-probe-body';
  const patches = join(root, '.attestkern', 'subagent-patches');
  mkdirSync(patches, { recursive: true });
  const content = 'diff --git a/a.txt b/a.txt\n+ok\n';
  writeFileSync(join(patches, 'sess_fleet_fact.patch'), content);
  const thrown = (): never => { throw new Error(secret); };
  const events = [
    event(0, 'tool_call', { callId: 'c1', name: 'subagent', args: { task: '真实任务' } }),
    event(1, 'tool_result', {
      callId: 'c1', ok: true,
      output: '[子智能体 sess_fleet_fact] 3 步 / 12ms\npatch 在 `.attestkern/subagent-patches/sess_fleet_fact.patch`',
    }),
  ];
  const registryWith = (overrides: Partial<ConstructorParameters<typeof FleetRegistry>[0]>): FleetRegistry =>
    new FleetRegistry({ events: () => Promise.resolve(events), workspaceRoot: () => root, ...overrides });
  try {
    // Normal snapshot has real file byte evidence from the patch file.
    const baseline = await registryWith({}).snapshotOf('sess_parent');
    assert.equal(baseline.nodes[0]?.patchBytes, Buffer.byteLength(content));
    assert.equal(baseline.runningCount, 0);
    // Root lookup throw degrades only the optional byte count; core lane facts remain.
    const rootFailed = await registryWith({ workspaceRoot: thrown }).snapshotOf('sess_parent');
    assert.equal(rootFailed.nodes[0]?.steps, 3);
    assert.equal(rootFailed.nodes[0]?.durationMs, 12);
    assert.equal(rootFailed.nodes[0]?.patchBytes, undefined);
    assert.equal(JSON.stringify(rootFailed).includes(secret), false);
    assert.equal(rootFailed.runningCount, 0);

    // Trace and parent-child probes may throw or return a non-boolean/string; never leak raw errors or invent facts.
    const traceFailed = await registryWith({}).snapshotOf('sess_parent', async () => { throw new Error(secret); });
    assert.equal(traceFailed.nodes[0]?.childSessionId, 'sess_fleet_fact');
    assert.equal(traceFailed.nodes[0]?.traceAvailable, undefined);
    assert.equal(JSON.stringify(traceFailed).includes(secret), false);
    const traceMalformed = await registryWith({}).snapshotOf('sess_parent', async () => ('true' as unknown as boolean));
    assert.equal(traceMalformed.nodes[0]?.traceAvailable, undefined);
    const traceConfirmed = await registryWith({}).snapshotOf('sess_parent', async () => false);
    assert.equal(traceConfirmed.nodes[0]?.traceAvailable, false);
    const liveCall = [event(0, 'tool_call', { callId: 'live', name: 'subagent', args: { task: 'running' } })];
    const childFailed = await registryWith({
      events: () => Promise.resolve(liveCall), childOfCall: thrown,
    }).snapshotOf('sess_parent');
    assert.equal(childFailed.nodes[0]?.childSessionId, undefined);
    assert.equal(childFailed.runningCount, 1);
    const childMalformed = await registryWith({
      events: () => Promise.resolve(liveCall),
      childOfCall: () => 42 as unknown as string,
    }).snapshotOf('sess_parent');
    assert.equal(childMalformed.nodes[0]?.childSessionId, undefined);
    assert.equal(childMalformed.runningCount, 1);

    // Non-iterable archive/projection failures degrade to a snapshot-level error, never a thrown acquire path.
    const projected = await registryWith({ events: () => Promise.resolve(null as unknown as readonly SessionEvent[]) }).snapshotOf('sess_parent');
    assert.equal(projected.nodes.length, 0);
    assert.equal(projected.runningCount, 0);
    assert.match(projected.error ?? '', /格式无效/u);
    const hostileEvent = new Proxy(
      { id: 'evt', sessionId: 'p', type: 'tool_call', timestamp: new Date().toISOString(), payload: {} },
      { get() { throw new Error(secret); } },
    ) as SessionEvent;
    const parserFailed = await registryWith({ events: () => Promise.resolve([hostileEvent]) }).snapshotOf('sess_parent');
    assert.equal(parserFailed.nodes.length, 0);
    assert.equal(parserFailed.runningCount, 0);
    assert.equal(parserFailed.error, undefined, 'FleetLaneParser already degrades individual malformed events');
  } finally {
    rmRfSync(root);
  }
});

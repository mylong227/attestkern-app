// @vitest-environment jsdom
// 思考轨迹（2026-11-01；2026-12 对话页重设计改版）组件判据：
//   · 收尾后折叠成一行摘要「过程 · N 命令 · N 更新」（R4：不含思考步数与时长，展开后头部才显示），点开按顺序列出每条思考与工具调用；
//   · 完成的思考有勾选标记，点击单条可展开全文；
//   · 运行中自动展开、摘要仍以「过程」起头，且只有**最后一条**思考处于运行态；
//   · 有失败步骤时并列独立可点的失败按钮（展开并筛到失败）。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { fireEvent, renderUi } from './RtlHarness.ts';
import { ThinkingTrail } from '../src/ui/components/stream/ThinkingTrail.tsx';
import type { ThreadEvent } from '../src/types/Models.ts';

/** 造一条带时间戳的事件。 */
function ev(id: string, type: string, timestamp: number, payload: Record<string, unknown>): ThreadEvent {
  return { id, type, timestamp, payload } as ThreadEvent;
}

/** 本轮事件：思考 → 工具调用 → 工具回执 → 思考。 */
const EVENTS: ThreadEvent[] = [
  ev('r1', 'reasoning', 1_000, { content: '先读现有实现。' }),
  ev('c1', 'tool_call', 2_000, { callId: 'k1', name: 'read_file', args: { path: 'a.ts' } }),
  ev('x1', 'tool_result', 3_000, { callId: 'k1', ok: true, output: 'ok' }),
  ev('r2', 'reasoning', 5_000, { content: '再改结果卡。' }),
];

/** 渲染回调：工具调用出一行，回执（已被调用卡内联）返回 null。 */
function renderEvent(e: ThreadEvent): ReactElement | null {
  if (e.type === 'tool_result') return null;
  return <div className="fake-tool">工具行</div>;
}

test('收尾后折叠成一行摘要「过程」，点开后按顺序列出思考与工具行', () => {
  const ui = renderUi(ThinkingTrail, { props: { events: EVENTS, busy: false, renderEvent } });
  const head = ui.container.querySelector('.tt-head');
  assert.ok(head !== null);
  assert.strictEqual(head.getAttribute('aria-expanded'), 'false', '收尾后默认折叠');
  assert.strictEqual(ui.container.querySelector('.tt-title')?.textContent, '过程');
  assert.strictEqual(ui.container.querySelectorAll('.tt-step').length, 0, '折叠时不渲染步骤');
  assert.ok(!(head.textContent ?? '').includes('思考'), 'R4：折叠摘要不含思考步数（展开后头部才显示）');

  fireEvent.click(head);
  const rows = ui.container.querySelectorAll('.tt-step');
  assert.strictEqual(rows.length, 2, '两步思考各一行');
  assert.strictEqual(ui.container.querySelectorAll('.tt-event .fake-tool').length, 1, '工具调用同处一条时间线');
  assert.strictEqual(ui.container.querySelectorAll('.tt-step svg').length, 2, '完成的思考有勾选标记');
  assert.ok((ui.container.querySelector('.tt-body')?.textContent ?? '').includes('先读现有实现。'));
});

test('单条思考点开展开全文，再点收起', () => {
  const ui = renderUi(ThinkingTrail, { props: { events: EVENTS, busy: false, renderEvent } });
  fireEvent.click(ui.container.querySelector('.tt-head')!);
  const stepHead = ui.container.querySelector('.tt-step-head');
  assert.ok(stepHead !== null);
  assert.strictEqual(stepHead.getAttribute('aria-expanded'), 'false');
  assert.strictEqual(ui.container.querySelectorAll('.tt-think').length, 0);

  fireEvent.click(stepHead);
  const body = ui.container.querySelector('.tt-think');
  assert.ok(body !== null);
  assert.strictEqual(body.textContent, '先读现有实现。');
  assert.strictEqual(ui.container.querySelector('.tt-step-head')?.getAttribute('aria-expanded'), 'true');

  fireEvent.click(ui.container.querySelector('.tt-step-head')!);
  assert.strictEqual(ui.container.querySelectorAll('.tt-think').length, 0, '再点收起全文');
});

test('过程旁白（中间的助手消息）在轨迹里显示为「说明」步骤', () => {
  const withNote = [
    ...EVENTS.slice(0, 2),
    ev('a1', 'assistant', 2_500, { content: '让我先读一下现有实现。' }),
    ...EVENTS.slice(2),
  ];
  const ui = renderUi(ThinkingTrail, { props: { events: withNote, busy: false, renderEvent } });
  const head = ui.container.querySelector('.tt-head');
  assert.ok((head?.textContent ?? '').includes('过程'), '折叠行摘要以「过程」起头');
  assert.ok(!(head?.textContent ?? '').includes('思考'), '摘要不含思考步数，也不把旁白算进任何统计');
  fireEvent.click(head!);
  const labels = Array.from(ui.container.querySelectorAll('.tt-step-label')).map(
    (node) => node.textContent,
  );
  assert.deepStrictEqual(labels, ['思考', '说明', '思考'], '旁白按发生顺序插在思考之间');
  const notes = ui.container.querySelectorAll('.tt-step');
  assert.strictEqual(notes.length, 3, '两条思考 + 一条说明');
});

test('运行中：自动展开、摘要为「过程」，只有最后一条思考在运行', () => {
  const ui = renderUi(ThinkingTrail, { props: { events: EVENTS, busy: true, renderEvent } });
  assert.strictEqual(ui.container.querySelector('.tt-title')?.textContent, '过程');
  assert.ok(ui.container.querySelector('.tt-head-row.running') !== null, '运行中头部带运行态');
  assert.strictEqual(ui.container.querySelector('.tt-head')?.getAttribute('aria-expanded'), 'true');
  const running = ui.container.querySelectorAll('.tt-step.running');
  assert.strictEqual(running.length, 1, '只有正在生成的那条思考带运行态');
  assert.ok(running[0]?.querySelector('.brand-mark--bare .bm-omega') !== null, '运行态有水感 Ω 信号');
  assert.ok((ui.container.querySelector('.tt-body')?.textContent ?? '').includes('再改结果卡。'));
});

test('没有过程事件时不渲染轨迹', () => {
  const ui = renderUi(ThinkingTrail, { props: { events: [], busy: false, renderEvent } });
  assert.strictEqual(ui.root, null);
});

test('筛选条：失败只留失败工具行，计数可读，点「全部」恢复', () => {
  const failEvents: ThreadEvent[] = [
    ...EVENTS.slice(0, 2),
    ev('c2', 'tool_call', 2_100, { callId: 'k2', name: 'shell', args: { cmd: 'false' } }),
    ev('x2', 'tool_result', 2_150, { callId: 'k2', ok: false, output: '✗ failed' }),
    ...EVENTS.slice(2),
  ];
  const ui = renderUi(ThinkingTrail, { props: { events: failEvents, busy: false, renderEvent } });
  fireEvent.click(ui.container.querySelector('.tt-head')!);

  const chips = Array.from(ui.container.querySelectorAll('.tt-filter'));
  assert.deepStrictEqual(
    chips.map((chip) => chip.textContent?.replace(/\s+/g, '')),
    ['全部4', '思考2', '工具2', '失败1'],
    '筛选条只列有内容的类别（固定顺序：全部/思考/说明/工具/失败）',
  );

  const fail = chips.find((chip) => (chip.textContent ?? '').startsWith('失败'));
  assert.ok(fail !== undefined);
  assert.strictEqual(fail.getAttribute('aria-pressed'), 'false');
  fireEvent.click(fail);
  assert.strictEqual(fail.getAttribute('aria-pressed'), 'true');
  assert.strictEqual(ui.container.querySelectorAll('.fake-tool').length, 1, '只留失败的工具行');
  assert.strictEqual(ui.container.querySelectorAll('.tt-step').length, 0, '思考行被筛掉');

  const all = chips.find((chip) => (chip.textContent ?? '').startsWith('全部'));
  assert.ok(all !== undefined);
  fireEvent.click(all);
  assert.strictEqual(ui.container.querySelectorAll('.fake-tool').length, 2, '全部恢复两条工具行');
  assert.strictEqual(ui.container.querySelectorAll('.tt-step').length, 2, '全部恢复两条思考行');
});

test('有失败步骤时并列独立失败按钮：点它展开并筛到失败', () => {
  const failEvents: ThreadEvent[] = [
    ...EVENTS.slice(0, 2),
    ev('c2', 'tool_call', 2_100, { callId: 'k2', name: 'shell', args: { cmd: 'false' } }),
    ev('x2', 'tool_result', 2_150, { callId: 'k2', ok: false, output: '✗ failed' }),
    ...EVENTS.slice(2),
  ];
  const ui = renderUi(ThinkingTrail, { props: { events: failEvents, busy: false, renderEvent } });
  const btn = ui.container.querySelector('.tt-fail-btn');
  assert.ok(btn !== null, '失败项独立成按钮');
  assert.ok((btn?.textContent ?? '').includes('1 个步骤失败'));
  assert.strictEqual(ui.container.querySelector('.tt-head')?.getAttribute('aria-expanded'), 'false');
  fireEvent.click(btn!);
  assert.strictEqual(ui.container.querySelector('.tt-head')?.getAttribute('aria-expanded'), 'true');
  const pressed = ui.container.querySelector('.tt-filter[aria-pressed="true"]');
  assert.ok((pressed?.textContent ?? '').includes('失败'), '点失败按钮直接切到失败筛选');
  assert.strictEqual(ui.container.querySelectorAll('.fake-tool').length, 1);
});

test('外部失败信号（收束事实行）：挂载即展开并筛到失败', () => {
  const failEvents: ThreadEvent[] = [
    ...EVENTS.slice(0, 2),
    ev('c2', 'tool_call', 2_100, { callId: 'k2', name: 'shell', args: { cmd: 'false' } }),
    ev('x2', 'tool_result', 2_150, { callId: 'k2', ok: false, output: '✗ failed' }),
    ...EVENTS.slice(2),
  ];
  const ui = renderUi(ThinkingTrail, {
    props: { events: failEvents, busy: false, renderEvent, openFailuresSignal: 7 },
  });
  assert.strictEqual(ui.container.querySelector('.tt-head')?.getAttribute('aria-expanded'), 'true');
  const pressed = ui.container.querySelector('.tt-filter[aria-pressed="true"]');
  assert.ok((pressed?.textContent ?? '').includes('失败'), '信号直接切到失败筛选');
});

/**
 * 上下文模式判据（2026-12-26 Context Ledger 视觉重设计后）：
 *
 * 1. 用量主卡：主条按窗口 percent 填宽；六类 data-key 与图例一一对应；来源标签中性；
 * 2. 策略矩阵：生效值逐项可见；半开单位统一（0.8 → 80%）；降档 / 低于下限显式标出；
 * 3. 切点时间线：最新在上；整行按钮展开之后先读摘要、审计、指纹；
 * 4. 交接便签：历史在前、输入在后；最新条目标记；空态 / 未接线不伪造输入区；
 * 5. 高占用、运行中、零用量等边界态不伪装成正常。
 */

// @vitest-environment jsdom

import assert from 'node:assert/strict';
import * as React from 'react';
import { test } from 'vitest';
import {
  act,
  fireEvent,
  flatApiStub,
  render,
  renderFacadeAsync,
  waitFor,
} from './RtlHarness.ts';
import { allText as facadeAllText } from './DomFacade.ts';
import { AppContext, type AppContextValue } from '../src/ui/Context.ts';
import { contextClockOf } from '../src/ui/models/ContextStudioPresentation.ts';
import type {
  CompactionMarkLike,
  ContextStudioSnapshotLike,
  ContextUsageReport,
  HandoffNoteLike,
  KernelContextViewLike,
} from '../src/types/Models.ts';

const { ContextMode } = await import('../src/ui/components/tabs/control/ContextMode.tsx');
const { ContextCompactionsSection } = await import('../src/ui/components/tabs/control/ContextCompactionsSection.tsx');
const { ContextHandoffSection } = await import('../src/ui/components/tabs/control/ContextHandoffSection.tsx');

/** 六类完整用量行（顺序 = 服务端约定顺序）。 */
const ROWS: ContextUsageReport['rows'] = [
  { key: 'messages', label: '消息', tokens: 21800, percent: 44.7 },
  { key: 'mcpTools', label: 'MCP 工具', tokens: 4600, percent: 9.4 },
  { key: 'systemTools', label: '系统工具', tokens: 6900, percent: 14.2 },
  { key: 'systemPrompt', label: '系统提示词', tokens: 11200, percent: 23 },
  { key: 'skills', label: '技能', tokens: 2900, percent: 6 },
  { key: 'other', label: '其他', tokens: 1320, percent: 2.7 },
];

/** 最小完整用量报告（128K 窗口、38.1%；缓存命中 86%，高于 80% 下限）。 */
function reportWith(overrides: Partial<ContextUsageReport> = {}): ContextUsageReport {
  return {
    threadId: 'sess_1',
    windowTokens: 128000,
    usedTokens: 48720,
    percent: 38.1,
    rows: ROWS,
    mcpToolCount: 0,
    systemToolCount: 1,
    source: 'measured',
    cache: {
      promptTokens: 2000,
      cachedPromptTokens: 1500,
      calls: 2,
      hitRate: 86,
      lastCall: {
        cause: 'hit',
        reason: 'hit',
        evidence: {},
        promptTokens: 1000,
        cachedPromptTokens: 900,
      },
    },
    collectedAt: '2026-11-15T00:00:00.000Z',
    ...overrides,
  };
}

/** 健康策略（不触发降档 / 低于下限）。 */
function healthyKernel(): KernelContextViewLike {
  return {
    retrievalContext: { mode: 'bm25', rewriter: 'model', rerank: 'off', maxSnippets: 4, maxTokens: 600 },
    semanticRecall: { requested: false, active: false, degraded: false },
    contextPolicy: { shapersAggressive: true, compactionForce: false, cacheGuardFloor: 0.8 },
  };
}

/** 造一份快照。 */
function snapshotOf(
  kernel: KernelContextViewLike,
  overrides: Partial<ContextStudioSnapshotLike> = {},
): ContextStudioSnapshotLike {
  return {
    threadId: 'sess_1',
    report: reportWith(),
    kernel,
    compactions: [],
    handoff: [],
    handoffAvailable: false,
    collectedAt: '2026-11-15T00:00:00.000Z',
    ...overrides,
  };
}

/** 渲染上下文面板并等一次取数落地。 */
async function renderSnapshot(
  snapshot: ContextStudioSnapshotLike,
  props: {
    readonly sessionLabel?: string;
    readonly sessionRunning?: boolean;
    readonly onOpenSettings?: () => void;
  } = {},
) {
  return renderFacadeAsync(ContextMode, {
    props: { threadId: 'sess_1', active: true, ...props },
    responses: { contextStudio: snapshot },
  });
}

const compaction = (overrides: Partial<CompactionMarkLike>): CompactionMarkLike => ({
  at: '2026-12-24T16:40:00.000Z',
  turnIndex: 6,
  compactedUpTo: 19,
  headHash: 'blake3:old',
  summary: '较早的摘要正文',
  auditRecorded: false,
  ...overrides,
});

const note = (overrides: Partial<HandoffNoteLike>): HandoffNoteLike => ({
  id: 'n1',
  text: '旧便签',
  tags: ['handoff'],
  createdAt: '2026-12-25T12:08:00.000Z',
  source: 'user',
  ...overrides,
});

test('常规态：用量主条按窗口占比填宽，六类 data-key 与图例一一对应', async () => {
  const ui = await renderSnapshot(snapshotOf(healthyKernel()));
  const q = (selector: string): Element | null => ui.container.querySelector(selector);

  const overview = q('.cl-overview');
  assert.ok(overview);
  assert.match(allTextOf(ui.container), /上下文用量/u);
  assert.deepEqual(Array.from(ui.container.querySelectorAll('.cl-segment'), (el) => el.getAttribute('data-key')), [
    'messages',
    'mcpTools',
    'systemTools',
    'systemPrompt',
    'skills',
    'other',
  ], '六类色段都必须有稳定 data-key，不能依赖展示文案拼类名');
  assert.equal(ui.container.querySelectorAll('.cl-legend-item').length, 6, '六类图例逐项可见');
  assert.equal(q('.cl-track-fill')?.getAttribute('style')?.includes('width: 38.1%'), true);
  assert.match(q('.cl-track')?.getAttribute('aria-label') ?? '', /48,720/u);
  assert.match(q('.cl-track')?.getAttribute('aria-label') ?? '', /128,000/u);
  assert.match(q('.cl-track')?.getAttribute('aria-label') ?? '', /38\.1%/u);
  assert.match(q('.cl-track')?.getAttribute('aria-label') ?? '', /消息 44\.7%/u);
  assert.equal((q('.cl-threshold') as HTMLElement | null)?.style.left, '80%', '预警刻度与左栏共享 80 阈值');
  assert.equal(q('.cl-figure strong')?.textContent, '38.1');
  assert.match(allTextOf(ui.container), /余量 79,280 token（61\.9%）/u);
  assert.ok(q('.cl-head-meta .cl-tag--neutral'), '「实测」是来源元信息，不再使用成功绿');
  assert.equal(q('.cl-head-meta .cl-tag--ok'), null);
  assert.equal(q('.cl-warning'), null, '未到 80% 不出现预警带');
});

test('常规态：策略矩阵逐项可见，缓存阈值统一成百分数并显式标出低于下限', async () => {
  const report = reportWith({ cache: { ...reportWith().cache, hitRate: 75 } });
  const ui = await renderSnapshot(snapshotOf(healthyKernel(), { report }));
  const text = allTextOf(ui.container);

  assert.match(text, /内核上下文策略/u);
  assert.match(text, /BM25 · 单步 ≤4 条 \/ ≤600 token/u);
  assert.match(text, /改写 模型 · 精排 未启用/u);
  assert.match(text, /激进裁剪 已启用 · 强制压缩 未启用/u);
  assert.match(text, /命中率下限 80% · 当前 75%/u);
  assert.match(text, /低于下限/u);
  assert.equal(ui.container.querySelector('.cl-policy-flag')?.textContent, '低于下限');
  assert.match(text, /缓存低于下限/u, '只有缓存越线时标题徽标也不能再显示「按配置启用」');
});

test('语义召回降档：显示降档与嵌入不可用原因，不读成「未启用」', async () => {
  const kernel: KernelContextViewLike = {
    ...healthyKernel(),
    retrievalContext: { mode: 'off', rewriter: 'off', rerank: 'off' },
    semanticRecall: { requested: true, active: false, degraded: true },
    contextPolicy: { shapersAggressive: false, compactionForce: false },
  };
  const ui = await renderSnapshot(snapshotOf(kernel));
  const text = allTextOf(ui.container);
  assert.match(text, /已请求，嵌入不可用（BM25 降档）/u);
  assert.match(text, /降档运行/u);
  assert.doesNotMatch(text, /全部关闭/u, '有请求的语义召回不能读成全部关闭');
  assert.ok(ui.container.querySelector('.cl-policy-row--warn'), '降档行需要独立警示样式');
});

test('三段全关：徽标如实显示「全部关闭」', async () => {
  const kernel: KernelContextViewLike = {
    retrievalContext: { mode: 'off', rewriter: 'off', rerank: 'off' },
    semanticRecall: { requested: false, active: false, degraded: false },
    contextPolicy: { shapersAggressive: false, compactionForce: false },
  };
  const ui = await renderSnapshot(snapshotOf(kernel));
  const text = allTextOf(ui.container);
  assert.match(text, /全部关闭/u);
  assert.match(text, /未启用/u);
});

test('高占用 86.4%：出现预警带、琥珀刻度与靛墨主按钮；运行中则禁用压缩', async () => {
  const report = reportWith({ usedTokens: 110600, percent: 86.4 });
  const ui = await renderSnapshot(snapshotOf(healthyKernel(), { report }));
  assert.ok(ui.container.querySelector('.cl-warning'), '≥80% 应与左栏容量坞同步预警');
  assert.ok(ui.container.querySelector('.cl-figure--warn'));
  assert.ok(ui.container.querySelector('.cl-track-wrap--warn'));
  assert.match(ui.container.querySelector('.cl-warning')?.textContent ?? '', /接近窗口上限/u);
  const warningText = allTextOf(ui.container.querySelector('.cl-warning'));
  assert.doesNotMatch(warningText, /建议先写一条交接便签/u, '未接线便签时不能再建议用户去写便签');
  assert.match(warningText, /建议压缩较早历史，为后续对话留出余量/u);
  const compact = Array.from(ui.container.querySelectorAll('.cl-btn')).find((el) => allTextOf(el) === '立即压缩');
  assert.ok(compact);
  assert.equal(compact.classList.contains('cl-btn--primary'), true);
  assert.equal((compact as HTMLButtonElement).disabled, false);

  const runningUi = await renderSnapshot(snapshotOf(healthyKernel(), { report }), { sessionRunning: true });
  const runningCompact = Array.from(runningUi.container.querySelectorAll('.cl-btn')).find(
    (el) => allTextOf(el) === '立即压缩',
  ) as HTMLButtonElement | undefined;
  assert.ok(runningCompact);
  assert.equal(runningCompact.disabled, true, '运行中的会话不能触发立即压缩');
  assert.match(allTextOf(runningUi.container), /当前会话正在运行，结束本轮后才能压缩/u);

  const withHandoff = await renderSnapshot(
    snapshotOf(healthyKernel(), { report, handoffAvailable: true }),
  );
  assert.match(
    allTextOf(withHandoff.container.querySelector('.cl-warning')),
    /建议先写一条交接便签，再压缩较早历史/u,
    '便签可写时保留「先留交接、再压缩」的建议',
  );
});

test('零用量与无数据：空轨道不画零值色段，图例改为计量提示', async () => {
  const emptyReport = reportWith({
    source: 'empty',
    usedTokens: 0,
    percent: 0,
    rows: ROWS.map((row) => ({ ...row, tokens: 0, percent: 0 })),
  });
  const ui = await renderSnapshot(snapshotOf(healthyKernel(), { report: emptyReport, handoffAvailable: true }));
  assert.equal(ui.container.querySelectorAll('.cl-segment').length, 0, '零 token 不渲染色段（避免 2px 假色头）');
  assert.equal(ui.container.querySelector('.cl-track-fill'), null);
  assert.equal(ui.container.querySelector('.cl-legend-item'), null);
  assert.match(ui.container.querySelector('.cl-legend-empty')?.textContent ?? '', /发送消息后开始计量/u);
  assert.ok(ui.container.querySelector('.cl-head-meta .cl-tag--warn'), '无数据用警示来源标签');
  const compact = Array.from(ui.container.querySelectorAll('.cl-btn')).find((el) => allTextOf(el) === '立即压缩');
  assert.equal((compact as HTMLButtonElement | undefined)?.disabled, true, '零用量没有可压缩内容，按钮必须禁用');
  assert.match(allTextOf(ui.container), /还没有可压缩的上下文/u);
  assert.match(allTextOf(ui.container), /还没有交接便签/u);
  assert.ok(ui.container.querySelector('.cl-textarea'), '便签已接线时，无记录也应给输入区');
});

test('压缩切点：最新在上；整行按钮可展开摘要 / 审计证据，未记录审计不伪装通过', async () => {
  const older = compaction({});
  const newer = compaction({
    at: '2026-12-26T09:18:30.000Z',
    turnIndex: 11,
    compactedUpTo: 42,
    headHash: 'blake3:new',
    summary: '新摘要正文',
    auditRecorded: true,
    audit: { ok: true, missing: [], checked: { editedFiles: 4, commands: 7, openTodos: 1 } },
    signals: {
      budgetRatio: 0.82,
      turns: 11,
      toolResultShare: 0.54,
      repetitionRate: 0.12,
      combinedWouldTrigger: true,
    },
  });
  const ui = await renderSnapshot(snapshotOf(healthyKernel(), { compactions: [older, newer] }));

  assert.deepEqual(
    Array.from(ui.container.querySelectorAll('.cl-cut-title'), (el) => el.textContent),
    ['第 12 轮后', '第 7 轮后'],
    '服务端升序返回后，界面必须最新在上',
  );
  const secondTag = ui.container.querySelectorAll('.cl-cut')[1]?.querySelector('.cl-tag')?.textContent;
  assert.equal(secondTag, '未记录审计');
  assert.equal(ui.container.querySelector('.cl-cut-expanded'), null, '默认不展开');
  const firstTrigger = ui.container.querySelector('.cl-cut-trigger') as HTMLButtonElement;
  assert.equal(firstTrigger.getAttribute('aria-expanded'), 'false');

  fireEvent.click(firstTrigger);
  const openTrigger = ui.container.querySelector('.cl-cut-trigger') as HTMLButtonElement;
  const expanded = ui.container.querySelector('.cl-cut-expanded');
  assert.equal(openTrigger.getAttribute('aria-expanded'), 'true');
  assert.ok(expanded);
  assert.equal(openTrigger.getAttribute('aria-controls'), expanded.id);
  assert.match(allTextOf(expanded), /压缩摘要/u);
  assert.match(allTextOf(expanded), /新摘要正文/u);
  assert.match(allTextOf(expanded), /关键状态全部在场/u);
  assert.match(allTextOf(expanded), /4 个文件 \/ 7 条命令 \/ 1 项待办/u);
  assert.match(allTextOf(expanded), /blake3:new/u);
  assert.ok(expanded.querySelector('.cl-summary-text'), '摘要正文用独立段落，不再塞进等宽 pre');
});

test('交接便签：历史列在前、输入区在后；最新在上；写入按钮仅有内容时可用', async () => {
  const older = note({});
  const newer = note({
    id: 'n2',
    text: '新便签正文',
    tags: ['handoff', 'focus'],
    createdAt: '2026-12-26T10:10:00.000Z',
  });
  const ui = await renderSnapshot(
    snapshotOf(healthyKernel(), { handoffAvailable: true, handoff: [older, newer] }),
  );
  const noteNodes = Array.from(ui.container.querySelectorAll('.cl-note'));
  assert.equal(noteNodes[0]?.querySelector('.cl-note-text')?.textContent, '新便签正文');
  assert.equal(noteNodes[1]?.querySelector('.cl-note-text')?.textContent, '旧便签');
  assert.equal(noteNodes[0]?.querySelector('.cl-note-fresh')?.textContent, '最新');
  assert.equal(noteNodes[1]?.querySelector('.cl-note-fresh'), null);
  assert.deepEqual(
    Array.from(noteNodes[0]?.querySelectorAll('.cl-tag--plain') ?? [], (el) => el.textContent),
    ['handoff', 'focus'],
  );
  const blocks = Array.from(ui.container.querySelectorAll('.cl-notes, .cl-compose'), (el) => el.classList[0]);
  assert.deepEqual(blocks, ['cl-notes', 'cl-compose'], 'DOM 顺序必须是先读最近便签，再写新便签');

  const input = ui.container.querySelector('.cl-textarea') as HTMLTextAreaElement;
  const button = (): HTMLButtonElement =>
    Array.from(ui.container.querySelectorAll('.cl-btn')).find((el) => allTextOf(el) === '写入便签') as HTMLButtonElement;
  assert.equal(button().disabled, true, '空输入禁用写入');
  fireEvent.change(input, { target: { value: '下一步：实现策略矩阵' } });
  assert.equal(button().disabled, false, '有内容后可写入');
});

test('便签未接线：只显示诚实说明，不渲染 textarea 或写入按钮', async () => {
  const ui = await renderSnapshot(snapshotOf(healthyKernel(), { handoffAvailable: false }));
  assert.equal(ui.container.querySelector('.cl-textarea'), null);
  assert.match(ui.container.querySelector('.cl-handoff-unavailable')?.textContent ?? '', /当前运行方式未提供交接便签/u);
  assert.equal(Array.from(ui.container.querySelectorAll('.cl-btn')).some((el) => allTextOf(el) === '写入便签'), false);
});

test('会话名与设置入口：概览展示会话名；脚注链接可调用设置跳转', async () => {
  let opened = 0;
  const ui = await renderSnapshot(snapshotOf(healthyKernel()), {
    sessionLabel: '重构上下文工作台',
    onOpenSettings: () => { opened += 1; },
  });
  assert.equal(ui.container.querySelector('.cl-inline-session')?.textContent, '重构上下文工作台');
  const link = ui.container.querySelector('.cl-link') as HTMLButtonElement;
  assert.ok(link);
  assert.equal(link.disabled, false);
  fireEvent.click(link);
  assert.equal(opened, 1);
  assert.match(facadeAllText(ui.node), /设置 → 运行时 → 上下文与检索/u);
});

test('更新时间：同内容再次采集时「更新于」仍前进，不随内容指纹冻结', async () => {
  const first = snapshotOf(healthyKernel(), { collectedAt: '2026-12-26T10:46:00.000Z' });
  const second = snapshotOf(healthyKernel(), { collectedAt: '2026-12-26T11:07:00.000Z' });
  const firstClock = contextClockOf(first.collectedAt);
  const secondClock = contextClockOf(second.collectedAt);
  assert.notEqual(firstClock, secondClock);

  let responseIndex = 0;
  const responses = [first, second];
  const api = flatApiStub({
    contextStudio: () => Promise.resolve(responses[Math.min(responseIndex++, responses.length - 1)]),
  });
  const baseContext: AppContextValue = {
    api,
    toast: () => {},
    dialog: {} as AppContextValue['dialog'],
    sessionId: 'sess_1',
    sessionTick: 0,
  };

  function Host(): React.ReactElement {
    const [tick, setTick] = React.useState(0);
    return React.createElement(
      AppContext.Provider,
      { value: { ...baseContext, sessionTick: tick } },
      React.createElement(
        'button',
        { type: 'button', 'data-testid': 'bump-tick', onClick: () => setTick((value) => value + 1) },
        'tick',
      ),
      React.createElement(ContextMode, { threadId: 'sess_1', active: true }),
    );
  }

  const view = render(React.createElement(Host));
  await waitFor(() => {
    assert.ok(view.container.querySelector('.context-ledger'));
    assert.ok(allTextOf(view.container).includes(`更新于 ${firstClock}`));
  });
  await act(async () => {
    fireEvent.click(view.getByTestId('bump-tick'));
    await Promise.resolve();
  });
  await waitFor(() => {
    assert.ok(allTextOf(view.container).includes(`更新于 ${secondClock}`));
  });
});

test('时区变化：切点 / 便签日期随 timeZone prop 重算，不因原数据引用稳定被 memo 冻结', () => {
  const stamp = '2026-07-15T12:00:00.000Z';
  const mark = compaction({ at: stamp });
  const cuts = render(
    React.createElement(ContextCompactionsSection, { compactions: [mark], timeZone: 'Asia/Tokyo' }),
  );
  assert.ok(allTextOf(cuts.container.querySelector('.cl-cut-line2')).includes('21:00'));
  cuts.rerender(
    React.createElement(ContextCompactionsSection, { compactions: [mark], timeZone: 'America/New_York' }),
  );
  assert.ok(allTextOf(cuts.container.querySelector('.cl-cut-line2')).includes('08:00'));

  const note: HandoffNoteLike = {
    id: 'h1',
    text: '下一步 B',
    tags: [],
    createdAt: stamp,
    source: 'user',
  };
  const snapshot = snapshotOf(healthyKernel(), { handoff: [note], handoffAvailable: true });
  const onNoteTextChange = (): void => {};
  const onAddNote = (): void => {};
  const handoffProps = {
    snapshot,
    noteText: '',
    noteBusy: false,
    onNoteTextChange,
    onAddNote,
  };
  const handoff = render(
    React.createElement(ContextHandoffSection, { ...handoffProps, timeZone: 'Asia/Tokyo' }),
  );
  assert.ok(allTextOf(handoff.container.querySelector('.cl-note-meta')).includes('21:00'));
  handoff.rerender(
    React.createElement(ContextHandoffSection, { ...handoffProps, timeZone: 'America/New_York' }),
  );
  assert.ok(allTextOf(handoff.container.querySelector('.cl-note-meta')).includes('08:00'));
});

/** 容器内文本（合并空白）。 */
function allTextOf(el: Element | null): string {
  return (el?.textContent ?? '').replace(/\s+/gu, ' ').trim();
}

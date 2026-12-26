// 上下文页真机布局守卫（Chromium）：
//  · 六个 data-key 色段的 computed background 不能为透明（旧缺陷是 mcpTools / systemTools 透明）；
//  · 英文界面下策略标签必须折行，不能把文字画进右侧生效值列（上轮 CR 的英文重叠回归）。
// 自动断言真实字体与布局，不依赖静态 CSS 文本匹配。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { openStubSession, stubHtmlCdp } from './BrowserHarness.ts';
import type { ContextStudioSnapshotLike } from '../src/types/Models.ts';

/** 六类齐全、占窗口 60% 的最小快照（同时覆盖健康策略）。 */
const SNAPSHOT: ContextStudioSnapshotLike = {
  threadId: 'sess_1',
  report: {
    threadId: 'sess_1',
    windowTokens: 100000,
    usedTokens: 60000,
    percent: 60,
    rows: [
      { key: 'messages', label: '消息', tokens: 30000, percent: 50 },
      { key: 'mcpTools', label: 'MCP 工具', tokens: 6000, percent: 10 },
      { key: 'systemTools', label: '系统工具', tokens: 6000, percent: 10 },
      { key: 'systemPrompt', label: '系统提示词', tokens: 12000, percent: 20 },
      { key: 'skills', label: '技能', tokens: 3600, percent: 6 },
      { key: 'other', label: '其他', tokens: 2400, percent: 4 },
    ],
    mcpToolCount: 12,
    systemToolCount: 6,
    source: 'measured',
    cache: {
      promptTokens: 60000,
      cachedPromptTokens: 45000,
      calls: 3,
      hitRate: 75,
    },
    collectedAt: '2026-12-26T10:46:02.000Z',
  },
  kernel: {
    retrievalContext: { mode: 'bm25', rewriter: 'model', rerank: 'off', maxSnippets: 4, maxTokens: 600 },
    semanticRecall: { requested: false, active: false, degraded: false },
    contextPolicy: { shapersAggressive: true, compactionForce: false, cacheGuardFloor: 0.8 },
  },
  compactions: [],
  handoff: [],
  handoffAvailable: false,
  collectedAt: '2026-12-26T10:46:02.000Z',
};

/** 在 stub 注入前设置英文 locale 与上下文快照覆盖。 */
function stubInEnglish(): string {
  const preload = [
    '<script>try{localStorage.setItem("attestkern-locale","en");}catch(e){}</script>',
    '<script>window.__RPC_OVERRIDES__ = ',
    JSON.stringify({
      'threads.get': { items: [], hasMore: false },
      'sessions.list': { dir: '', sessions: [] },
      'workspace.list': { current: '', workspaces: [] },
      'context.studio': SNAPSHOT,
    }),
    ';</script>',
  ].join('');
  return stubHtmlCdp().replace('<div id="root"></div>', '<div id="root"></div>\n' + preload);
}

/** 页面探针的返回形状。 */
interface Probe {
  /** 页面实际语言（必须真的进入英文，否则中文短标签会让本回归失去意义）。 */
  readonly lang: string;
  /** 策略标签的实际文案。 */
  readonly policyLabels: readonly string[];
  /** 标签文字实际绘制范围越过其列（或右侧值列）的标签文案。 */
  readonly overflowingLabels: readonly string[];
  /** 六类色段的 data-key 与 computed backgroundColor。 */
  readonly segments: readonly { readonly key: string | null; readonly bg: string }[];
}

test('上下文页真机：六类色段全部着色；英文策略标签折行不挤进右侧列', { timeout: 120_000 }, async (t) => {
  const page = await openStubSession(t, {
    width: 1440,
    height: 900,
    html: stubInEnglish(),
    hash: '#pane=control&thread=sess_1&view=context',
    waitFor: '.context-ledger',
  });
  if (page === null) return;
  try {
    const { cdp } = page;
    assert.ok(await cdp.waitFor("!!document.querySelector('.context-ledger')", 8000));
    assert.ok(await cdp.waitFor("document.querySelectorAll('.cl-policy-label').length > 0", 4000));

    const probe = (await cdp.evaluate(`(function(){
      var labels = [].slice.call(document.querySelectorAll('.cl-policy-label'));
      var overflowing = labels.filter(function(label){
        var range = document.createRange();
        range.selectNodeContents(label);
        var maxRight = 0;
        var rects = range.getClientRects();
        for (var i = 0; i < rects.length; i++) {
          if (rects[i].width > 0 && rects[i].right > maxRight) maxRight = rects[i].right;
        }
        var value = label.parentElement ? label.parentElement.querySelector('.cl-policy-value') : null;
        var valueLeft = value ? value.getBoundingClientRect().left : Infinity;
        return label.scrollWidth > label.clientWidth + 1 || maxRight > valueLeft + 0.5;
      }).map(function(label){ return (label.textContent || '').trim(); });
      var segments = [].slice.call(document.querySelectorAll('.cl-segment')).map(function(seg){
        return { key: seg.getAttribute('data-key'), bg: getComputedStyle(seg).backgroundColor };
      });
      return {
        lang: document.documentElement.lang,
        policyLabels: labels.map(function(label){ return (label.textContent || '').trim(); }),
        overflowingLabels: overflowing,
        segments: segments
      };
    })()`)) as Probe;

    assert.equal(probe.lang, 'en', '页面必须实际进入英文 locale，否则测试可能因中文短标签误报通过');
    assert.ok(
      probe.policyLabels.includes('Query rewriting / rerank'),
      '英文策略标签必须真的渲染，才能验证长标签折行',
    );
    assert.deepEqual(probe.overflowingLabels, [], '英文策略标签的文字范围不得越过本列 / 压进右侧值');
    assert.deepEqual(
      probe.segments.map((seg) => seg.key).sort(),
      ['mcpTools', 'messages', 'other', 'skills', 'systemPrompt', 'systemTools'],
      '六类色段全部在场',
    );
    for (const seg of probe.segments) {
      assert.notEqual(seg.bg, '', `${String(seg.key)} 色段没有背景色`);
      assert.doesNotMatch(seg.bg, /rgba\(0,\s*0,\s*0,\s*0\)|transparent/u, `${String(seg.key)} 色段不能透明`);
    }
  } finally {
    await page.close();
  }
});

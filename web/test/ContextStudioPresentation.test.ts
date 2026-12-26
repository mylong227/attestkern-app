// 上下文工作台展示规则（纯函数）判据：分类键收口 / 单位换算 / 时间倒序 / 阈值判断。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import {
  contextCategoryKeyOf,
  contextClockOf,
  contextCompactTokenText,
  contextDateTimeOf,
  contextPercentNumberText,
  contextPercentText,
  contextRatioPercentText,
  isCacheGuardBelowFloor,
  sortCompactionsNewestFirst,
  sortHandoffNewestFirst,
} from '../src/ui/models/ContextStudioPresentation.ts';
import type { CompactionMarkLike, HandoffNoteLike } from '../src/types/Models.ts';

/** 六个稳定分类键。 */
const CATEGORY_KEYS = ['messages', 'mcpTools', 'systemTools', 'systemPrompt', 'skills', 'other'] as const;

test('分类键：六个契约键原样保留，未知键收口到 other，绝不生成悬空类名', () => {
  for (const key of CATEGORY_KEYS) {
    assert.equal(contextCategoryKeyOf(key), key);
  }
  assert.equal(contextCategoryKeyOf('tools'), 'other');
  assert.equal(contextCategoryKeyOf(undefined), 'other');
});

test('单位换算：0–1 比例转百分数；缺省百分比显示「—」，数字部分与 % 可拆行排版', () => {
  assert.equal(contextRatioPercentText(0.8), '80%');
  assert.equal(contextRatioPercentText(0.714), '71.4%');
  assert.equal(contextPercentText(38.1), '38.1%');
  assert.equal(contextPercentText(undefined), '—');
  assert.equal(contextPercentNumberText(38.1), '38.1');
  assert.equal(contextPercentNumberText(0), '0');
  assert.equal(contextCompactTokenText(4600), '4,600');
  assert.equal(contextCompactTokenText(11200), '1.1万');
});

test('缓存守卫判断：严格低于下限才越线；未上报不等于失败', () => {
  assert.equal(isCacheGuardBelowFloor(0.8, 71.4), true);
  assert.equal(isCacheGuardBelowFloor(0.8, 80), false);
  assert.equal(isCacheGuardBelowFloor(0.8, 80.1), false);
  assert.equal(isCacheGuardBelowFloor(0.8, undefined), false);
  assert.equal(isCacheGuardBelowFloor(undefined, 10), false);
});

test('记录排序：压缩 / 便签都最新在前；非法时间排最后；原数组不被修改', () => {
  const compactions: CompactionMarkLike[] = [
    { at: '2026-12-24T16:40:00.000Z', turnIndex: 6, compactedUpTo: 19, headHash: 'old', summary: '旧', auditRecorded: false },
    { at: '2026-12-26T09:18:30.000Z', turnIndex: 11, compactedUpTo: 42, headHash: 'new', summary: '新', auditRecorded: false },
  ];
  const before = compactions.map((item) => item.headHash);
  assert.deepEqual(sortCompactionsNewestFirst(compactions).map((item) => item.headHash), ['new', 'old']);
  assert.deepEqual(compactions.map((item) => item.headHash), before, '不能原地 sort 快照里的只读数组');
  assert.deepEqual(
    sortCompactionsNewestFirst([...compactions, { ...compactions[0]!, at: 'not-a-date' }]).map((item) => item.at),
    ['2026-12-26T09:18:30.000Z', '2026-12-24T16:40:00.000Z', 'not-a-date'],
  );

  const notes: HandoffNoteLike[] = [
    { id: 'old', text: '旧', tags: [], createdAt: '2026-12-25T12:08:00.000Z', source: 'user' },
    { id: 'new', text: '新', tags: [], createdAt: '2026-12-26T10:10:00.000Z', source: 'user' },
  ];
  assert.deepEqual(sortHandoffNewestFirst(notes).map((item) => item.id), ['new', 'old']);
  const tied = [
    { ...notes[0]!, id: 'first', createdAt: '2026-12-26T10:10:00.000Z' },
    { ...notes[1]!, id: 'second', createdAt: '2026-12-26T10:10:00.000Z' },
  ];
  assert.deepEqual(sortHandoffNewestFirst(tied).map((item) => item.id), ['first', 'second'], '同一时间保持原顺序');
});

test('日期时间：有效值输出本地日期 + 24 小时时分；非法 / 缺失返回空串', () => {
  const when = contextDateTimeOf('2026-12-26T09:18:30.000Z');
  assert.match(when, /\d{2}:\d{2}/u);
  assert.match(contextClockOf('2026-12-26T09:18:30.000Z'), /^\d{2}:\d{2}$/u);
  assert.equal(contextDateTimeOf('not-a-date'), '');
  assert.equal(contextClockOf(undefined), '');
});

test('系统时区变化：缓存按时区隔离；同 UTC 偏移、不同 DST 规则也不返回旧时间', () => {
  const hadTz = Object.prototype.hasOwnProperty.call(process.env, 'TZ');
  const originalTz = process.env.TZ;
  const stamp = '2026-12-26T12:00:00.000Z';
  const summer = '2026-07-15T12:00:00.000Z';
  try {
    process.env.TZ = 'Asia/Shanghai';
    const shanghaiClock = contextClockOf(stamp);
    const shanghaiRecord = contextDateTimeOf(stamp);
    process.env.TZ = 'America/New_York';
    const newYorkClock = contextClockOf(stamp);
    const newYorkRecord = contextDateTimeOf(stamp);
    assert.equal(shanghaiClock, '20:00');
    assert.equal(newYorkClock, '07:00');
    assert.ok(shanghaiRecord.includes('20:00'));
    assert.ok(newYorkRecord.includes('07:00'));
    assert.notEqual(shanghaiRecord, newYorkRecord);

    // London 与 Abidjan 冬季同为 UTC+0；夏季 London 有 DST(+1)、Abidjan 没有。
    // 如果缓存只按 UTC offset 做 key，这里会命中 London 的格式器而给出 13:00。
    process.env.TZ = 'Europe/London';
    assert.equal(contextClockOf(stamp), '12:00');
    assert.equal(contextClockOf(summer), '13:00');
    process.env.TZ = 'Africa/Abidjan';
    assert.equal(contextClockOf(stamp), '12:00');
    assert.equal(contextClockOf(summer), '12:00', '时区切换后不能复用旧时区 DST 规则的格式器');
  } finally {
    if (hadTz) process.env.TZ = originalTz;
    else delete process.env.TZ;
  }
});

test('显式 IANA 时区参数：可独立于运行环境格式化（ContextMode 每次渲染探测后传入）', () => {
  const stamp = '2026-07-15T12:00:00.000Z';
  assert.equal(contextClockOf(stamp, 'Asia/Tokyo'), '21:00');
  assert.equal(contextClockOf(stamp, 'America/New_York'), '08:00');
  assert.ok(contextDateTimeOf(stamp, 'Asia/Tokyo').includes('21:00'));
  assert.ok(contextDateTimeOf(stamp, 'America/New_York').includes('08:00'));
});

test('样式契约：六个 data-key 的色段 / 色块都有背景规则，防止再次静默透明', () => {
  const css = readFileSync(fileURLToPath(new URL('../styles/context-studio.css', import.meta.url)), 'utf8');
  for (const key of CATEGORY_KEYS) {
    assert.match(
      css,
      new RegExp(`\\.cl-segment\\[data-key='${key}'\\]\\s*\\{[^}]*background:`, 'u'),
      `色段 ${key} 必须有 data-key 背景规则`,
    );
    assert.match(
      css,
      new RegExp(`\\.cl-swatch\\[data-key='${key}'\\]\\s*\\{[^}]*background:`, 'u'),
      `图例色块 ${key} 必须有 data-key 背景规则`,
    );
  }
});

test('样式契约：策略标签允许折行，英文长标签（Query rewriting / rerank）不得挤进生效值列', () => {
  const css = readFileSync(fileURLToPath(new URL('../styles/context-studio.css', import.meta.url)), 'utf8');
  const labelRule = /\.cl-policy-label\s*\{([^}]*)\}/u.exec(css)?.[1] ?? '';
  assert.match(labelRule, /overflow-wrap\s*:\s*anywhere/u);
  assert.doesNotMatch(labelRule, /white-space\s*:\s*nowrap/u);
});

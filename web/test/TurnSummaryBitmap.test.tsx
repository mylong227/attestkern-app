// 结果卡类型标签回归：位图产物必须仍显示“图片”（不能因新增草图分类丢掉既有位图语义）。
// @vitest-environment jsdom
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { render } from '@testing-library/react';
import { TurnSummaryCard } from '../src/ui/components/stream/TurnSummaryCard.tsx';
import type { ThreadEvent } from '../src/types/Models.ts';

test('位图产物显示“图片”类型徽标', () => {
  const events: ThreadEvent[] = [
    { id: 'u1', type: 'user', timestamp: 1, payload: { content: '导出图片' } },
    {
      id: 'c1',
      type: 'tool_call',
      timestamp: 2,
      payload: { callId: 'c1', name: 'write_file', args: { path: 'web/archive/screenshot.png' } },
    },
    {
      id: 'r1',
      type: 'tool_result',
      timestamp: 3,
      payload: { callId: 'c1', ok: true, output: '已写入 web/archive/screenshot.png' },
    },
  ];
  const { container } = render(
    <TurnSummaryCard events={events} onCheckFile={() => true} />,
  );
  const label = container.querySelector('.ts-kind')?.textContent ?? '';
  assert.equal(label, '图片');
});

test('草图产物类型徽标：Mermaid / SVG / 文本草图分别显示', () => {
  const sketches: ReadonlyArray<readonly [string, string]> = [
    ['flow.mmd', 'mermaid'],
    ['layout.svg', 'svg'],
    ['notes.txt', 'text'],
  ];
  const events: ThreadEvent[] = [
    { id: 'u1', type: 'user', timestamp: 1, payload: { content: '生成草图' } },
  ];
  let seq = 2;
  for (const [name, format] of sketches) {
    const callId = `sk-${name}`;
    const path = `.attestkern/sketches/${name}`;
    events.push({
      id: `c${seq}`,
      type: 'tool_call',
      timestamp: seq++,
      payload: { callId, name: 'sketch_write', args: { name, format, content: 'demo' } },
    });
    events.push({
      id: `r${seq}`,
      type: 'tool_result',
      timestamp: seq++,
      payload: { callId, ok: true, output: `草图已保存: ${path}（4 字符，格式 ${format}）` },
    });
  }
  const { container } = render(
    <TurnSummaryCard events={events} onCheckFile={() => true} />,
  );
  const byName = new Map<string, string>();
  for (const row of container.querySelectorAll('.ts-file.created')) {
    const name = row.querySelector('.ts-name')?.textContent ?? '';
    const label = row.querySelector('.ts-kind')?.textContent ?? '';
    byName.set(name, label);
  }
  assert.deepEqual(
    [...byName.entries()],
    [['flow.mmd', 'Mermaid 草图'], ['layout.svg', 'SVG 草图'], ['notes.txt', '文本草图']],
  );
});

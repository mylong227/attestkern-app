// @vitest-environment jsdom
// UseWorkspaceChangeBrief 取数开关的状态机（2026-12-27 CR）：
// enabled 从 true 关到 false 时，若无请求会 resolve/reject，loading 会永远停在 true（假「加载中」）。
// 关闭开关必须同步收掉 loading/error，并让在途迟到响应作废。

import assert from 'node:assert/strict';
import { test } from 'vitest';
import * as React from 'react';
import { act, flatApiStub, render } from './RtlHarness.ts';
import { useWorkspaceChangeBrief } from '../src/ui/components/workbench/UseWorkspaceChangeBrief.ts';

test('enabled 关断时 loading 复位；迟到响应不写回；重新开启后正常取数', async () => {
  let resolveList: ((value: unknown) => void) | null = null;
  let calls = 0;
  const api = flatApiStub({
    listChanges: () => {
      calls += 1;
      return new Promise<unknown>((resolve) => {
        resolveList = resolve;
      });
    },
  });

  function Probe(props: { readonly enabled: boolean }): React.ReactElement {
    const state = useWorkspaceChangeBrief(api, 0, { enabled: props.enabled });
    return (
      <div
        data-loading={String(state.loading)}
        data-error={String(state.error)}
        data-total={String(state.brief?.total ?? '')}
      />
    );
  }

  const ui = render(<Probe enabled={true} />);
  const el = (): HTMLElement => ui.container.querySelector('div')!;
  assert.strictEqual(el().getAttribute('data-loading'), 'true', '开启时进入加载态');
  assert.strictEqual(calls, 1, '开启时只发一次取数');

  ui.rerender(<Probe enabled={false} />);
  assert.strictEqual(el().getAttribute('data-loading'), 'false', '关断时 loading 必须复位，不能卡在加载中');
  assert.strictEqual(calls, 1, '关断不发新请求');

  // 关断前的在途响应迟到返回：alive 已置 false，不得写回结果或重新点亮 loading。
  await act(async () => {
    resolveList?.({ files: [{ path: 'a.ts', status: 'M', additions: 1, deletions: 0 }] });
  });
  assert.strictEqual(el().getAttribute('data-loading'), 'false');
  assert.strictEqual(el().getAttribute('data-total'), '', '迟到响应不得写回已关闭的视图');

  ui.rerender(<Probe enabled={true} />);
  assert.strictEqual(el().getAttribute('data-loading'), 'true', '重新开启再次进入加载态');
  assert.strictEqual(calls, 2, '重新开启发新请求');
  await act(async () => {
    resolveList?.({ files: [{ path: 'a.ts', status: 'M', additions: 1, deletions: 0 }] });
  });
  assert.strictEqual(el().getAttribute('data-loading'), 'false', '响应到达后收起加载态');
  assert.strictEqual(el().getAttribute('data-total'), '1', '概览如实拿到变更总数');
});

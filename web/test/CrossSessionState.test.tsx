// @vitest-environment jsdom
// 2026-12-27 CR 全量修复判据：跨会话存活状态与「可点却无反应」控件。
//   · ChatHeader 的重命名编辑态跨会话残留（TitleBlock 无身份键 ⇒ 旧草稿可能写到新任务）；
//   · AddMenu「目标」分支打开模态对话框后不收菜单（其他分支都收）；
//   · busy 态发送按钮在空内容 / 无项目时可点却立即早退（与空闲态禁点口径不一致）。
// 全部走真实 React + jsdom（RtlHarness），不靠源码文本猜测。

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { fireEvent, flatApiStub, render, renderUi } from './RtlHarness.ts';
import { ChatHeader } from '../src/ui/components/ChatHeader.tsx';
import { AddMenu } from '../src/ui/components/AddMenu.tsx';
import { ComposerSendControls } from '../src/ui/components/composer/ComposerSendControls.tsx';

test('① 重命名编辑中切会话：编辑态复位，旧草稿不得提交给新会话', () => {
  const renamed: string[] = [];
  const base = {
    title: '会话一',
    busy: false,
    view: 'chat' as const,
    onView: () => {},
    onRename: (v: string) => renamed.push(v),
    renameIdentity: 's1',
  };
  const ui = render(<ChatHeader {...base} />);
  fireEvent.click(ui.container.querySelector('.chat-rename')!);
  const input = ui.container.querySelector<HTMLInputElement>('.chat-title-input');
  assert.ok(input !== null, '点击重命名后出现输入框');
  fireEvent.change(input, { value: '旧会话的草稿标题' });

  // 切会话：threadId 变 ⇒ renameIdentity 变 ⇒ TitleBlock 重挂，编辑态与草稿一并清除。
  ui.rerender(<ChatHeader {...base} title="会话二" renameIdentity="s2" />);
  assert.strictEqual(ui.container.querySelector('.chat-title-input'), null, '切会话后不得残留编辑框');
  assert.strictEqual(ui.container.querySelector('.chat-title')?.textContent, '会话二', '标题显示新会话');
  assert.deepEqual(renamed, [], '旧草稿不得被提交成新会话标题');
});

test('② AddMenu「目标」打开对话框前收起菜单（关掉对话框后菜单不残留）', () => {
  let prompted = 0;
  const ui = renderUi(AddMenu, {
    props: {
      threadId: '',
      api: flatApiStub({}),
      onAttach: () => {},
      onToast: () => {},
      onOpenTab: () => {},
      onOpenFile: () => {},
      onLoadThread: () => {},
    },
    app: {
      dialog: {
        prompt: () => {
          prompted += 1;
          return Promise.resolve(null);
        },
      },
    },
  });
  fireEvent.click(ui.container.querySelector('.addmenu')!);
  assert.ok(ui.container.querySelector('.addmenu-pop') !== null, '点击「＋」后弹层出现');
  const item = Array.from(ui.container.querySelectorAll<HTMLElement>('[data-menu-item]')).find(
    (el) => el.querySelector('.addmenu-item-label')?.textContent === '目标',
  );
  assert.ok(item !== undefined, '菜单里有「目标」项');
  fireEvent.click(item);
  assert.strictEqual(prompted, 1, '点击「目标」确实打开持续目标对话框');
  assert.strictEqual(ui.container.querySelector('.addmenu-pop'), null, '对话框打开时菜单必须已收起');
});

test('③ busy 态发送按钮在无内容 / 无项目时禁点，有内容时恢复可点', () => {
  const base = {
    busy: true,
    mode: undefined,
    disabled: false,
    onSend: () => {},
    onStop: () => {},
  };
  const empty = renderUi(ComposerSendControls, { props: { ...base, canSend: false } });
  const sendEmpty = empty.container.querySelector<HTMLButtonElement>('button.send');
  assert.ok(sendEmpty !== null);
  assert.strictEqual(sendEmpty.disabled, true, '空内容时「加入队列 / 插话」禁点');

  const disabled = renderUi(ComposerSendControls, { props: { ...base, canSend: true, disabled: true } });
  assert.strictEqual(disabled.container.querySelector<HTMLButtonElement>('button.send')?.disabled, true, '无项目时禁点');

  const ready = renderUi(ComposerSendControls, { props: { ...base, canSend: true } });
  assert.strictEqual(ready.container.querySelector<HTMLButtonElement>('button.send')?.disabled, false, '有内容且可用时可点');
});

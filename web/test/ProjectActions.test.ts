// @vitest-environment jsdom
// SessionPanel 项目动作：跨项目「新建线程」必须先切项目，失败不新建；
// 项目卡右键「移除项目」只删列表记录（确认框取消则不调用）。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { act, fireEvent, renderFacadeAsync, waitFor } from './RtlHarness.ts';
import { allText, byClass, byTag, facadeOf } from './DomFacade.ts';
import { SessionPanel } from '../src/ui/components/SessionPanel.tsx';

test('点击项目“+”先切换项目，再新建会话', async () => {
  const calls: string[] = [];
  const responses: Record<string, unknown> = {
    async listWorkspaces() {
      return { current: 'D:\\work\\alpha', workspaces: ['D:\\work\\alpha', 'D:\\work\\beta'] };
    },
    async listFs() {
      return { tree: [] };
    },
    async switchWorkspace(path: string) {
      calls.push(`switch:${path}`);
      return { ok: true, workspace: path };
    },
  };
  const ui = await renderFacadeAsync(SessionPanel, {
    props: {
      sessions: [],
      currentThreadId: null,
      onSelect: () => {},
      onNew: () => calls.push('new'),
      onOpenFile: () => {},
      onRename: () => {},
      onDelete: () => {},
      onFork: () => {},
      open: true,
      style: {},
    },
    responses,
  });
  const tree = (): ReturnType<typeof facadeOf> => facadeOf(ui.container.firstElementChild);
  const trigger = byTag(tree(), 'button').find((n) => n.props['className'] === 'ws-switch-btn');
  assert.ok(trigger !== undefined);
  fireEvent.click(trigger.el);
  await waitFor(() => assert.strictEqual(byClass(tree(), 'ws-project').length, 2));
  const plus = byClass(tree(), 'ws-project-act').find(
    (n) => n.props['aria-label'] === '在 beta 新建线程',
  );
  assert.ok(plus !== undefined);
  await act(async () => {
    fireEvent.click(plus.el);
    await Promise.resolve();
  });
  assert.deepStrictEqual(calls, ['switch:D:\\work\\beta', 'new']);
});

test('切换项目失败时不得新建会话', async () => {
  const calls: string[] = [];
  const ui = await renderFacadeAsync(SessionPanel, {
    props: {
      sessions: [],
      currentThreadId: null,
      onSelect: () => {},
      onNew: () => calls.push('new'),
      onOpenFile: () => {},
      onRename: () => {},
      onDelete: () => {},
      onFork: () => {},
      open: true,
      style: {},
    },
    responses: {
      listWorkspaces: async () => ({
        current: 'D:\\work\\alpha',
        workspaces: ['D:\\work\\alpha', 'D:\\work\\beta'],
      }),
      listFs: async () => ({ tree: [] }),
      switchWorkspace: async () => {
        throw new Error('boom');
      },
    },
  });
  const tree = (): ReturnType<typeof facadeOf> => facadeOf(ui.container.firstElementChild);
  const trigger = byTag(tree(), 'button').find((n) => n.props['className'] === 'ws-switch-btn');
  assert.ok(trigger !== undefined);
  fireEvent.click(trigger.el);
  await waitFor(() => assert.strictEqual(byClass(tree(), 'ws-project').length, 2));
  const plus = byClass(tree(), 'ws-project-act').find(
    (n) => n.props['aria-label'] === '在 beta 新建线程',
  );
  assert.ok(plus !== undefined);
  await act(async () => {
    fireEvent.click(plus.el);
    await Promise.resolve();
  });
  assert.deepStrictEqual(calls, []);
});

/** 左栏面板的公共 props（本文件两类用例共用）。 */
const PANEL_PROPS = {
  sessions: [],
  currentThreadId: null,
  onSelect: () => {},
  onNew: () => {},
  onOpenFile: () => {},
  onRename: () => {},
  onDelete: () => {},
  onFork: () => {},
  open: true,
  style: {},
} as const;

/**
 * 打开项目下拉，等两张项目卡出现。
 * @param ui renderFacadeAsync 的返回值
 * @returns 取外观节点的函数
 */
async function openProjectMenu(ui: Awaited<ReturnType<typeof renderFacadeAsync>>): Promise<() => ReturnType<typeof facadeOf>> {
  const tree = (): ReturnType<typeof facadeOf> => facadeOf(ui.container.firstElementChild);
  const trigger = byTag(tree(), 'button').find((n) => n.props['className'] === 'ws-switch-btn');
  assert.ok(trigger !== undefined);
  fireEvent.click(trigger.el);
  await waitFor(() => assert.strictEqual(byClass(tree(), 'ws-project').length, 2));
  return tree;
}

test('项目卡右键「移除项目…」：确认后调 workspace.remove 并从列表移除', async () => {
  const calls: string[] = [];
  const confirmations: string[] = [];
  const ui = await renderFacadeAsync(SessionPanel, {
    props: PANEL_PROPS,
    responses: {
      listWorkspaces: async () => ({
        current: 'D:\\work\\alpha',
        workspaces: ['D:\\work\\alpha', 'D:\\work\\beta'],
      }),
      listFs: async () => ({ tree: [] }),
      removeWorkspace: async (path: string) => {
        calls.push(`remove:${path}`);
        return { workspaces: ['D:\\work\\alpha'] };
      },
    },
    app: {
      dialog: {
        confirm: async (message: string) => {
          confirmations.push(message);
          return true;
        },
      } as never,
    },
  });
  const tree = await openProjectMenu(ui);
  const beta = byClass(tree(), 'ws-project')[1];
  assert.ok(beta !== undefined);
  fireEvent.contextMenu(beta.el, { clientX: 100, clientY: 50 });

  const menu = byClass(tree(), 'row-menu')[0];
  assert.ok(menu !== undefined, '右键项目卡必须渲染菜单');
  const remove = byClass(menu, 'danger')[0];
  assert.ok(remove !== undefined);
  assert.match(allText(remove), /移除项目/u);
  await act(async () => {
    fireEvent.click(remove.el);
    await Promise.resolve();
  });
  await waitFor(() => assert.strictEqual(byClass(tree(), 'ws-project').length, 1));
  assert.deepStrictEqual(calls, ['remove:D:\\work\\beta']);
  assert.match(confirmations[0] ?? '', /只移除记录/u);
});

test('项目卡右键「移除项目…」：确认框取消则不调服务端、列表不变', async () => {
  const calls: string[] = [];
  const ui = await renderFacadeAsync(SessionPanel, {
    props: PANEL_PROPS,
    responses: {
      listWorkspaces: async () => ({
        current: 'D:\\work\\alpha',
        workspaces: ['D:\\work\\alpha', 'D:\\work\\beta'],
      }),
      listFs: async () => ({ tree: [] }),
      removeWorkspace: async (path: string) => {
        calls.push(`remove:${path}`);
        return { workspaces: ['D:\\work\\alpha'] };
      },
    },
    app: {
      dialog: { confirm: async () => false } as never,
    },
  });
  const tree = await openProjectMenu(ui);
  const beta = byClass(tree(), 'ws-project')[1];
  assert.ok(beta !== undefined);
  fireEvent.contextMenu(beta.el, { clientX: 100, clientY: 50 });
  const menu = byClass(tree(), 'row-menu')[0];
  assert.ok(menu !== undefined);
  const remove = byClass(menu, 'danger')[0];
  assert.ok(remove !== undefined);
  await act(async () => {
    fireEvent.click(remove.el);
    await Promise.resolve();
  });
  assert.deepStrictEqual(calls, [], '取消确认后不得调用移除');
  assert.strictEqual(byClass(tree(), 'ws-project').length, 2, '列表必须保持不变');
});

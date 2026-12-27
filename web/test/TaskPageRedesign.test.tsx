// @vitest-environment jsdom
// 对话页重设计组件契约（2026-12）：任务头状态胶囊、新任务首屏、即时任务卡、错误块、读取失败条。
//
// 钉住设计文档里的几件事：
//   · 任务头只有一个状态胶囊（失败数并排第二枚），完成后显示静态「有效用时」而非第二个运行钟；
//   · 新任务首屏没有 tab；无项目时明确「先选择项目」；起点示例点击只回填、绝不发送；
//   · 任务卡是 --panel 底 + 发丝边（状态可见），失败块按结果未知 / 可重试给不同按钮。

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { fireEvent, flatApiStub, renderFacadeAsync, renderUi } from './RtlHarness.ts';
import { ChatHeader } from '../src/ui/components/ChatHeader.tsx';
import { Composer } from '../src/ui/components/Composer.tsx';
import { ComposerDraftStore } from '../src/ui/models/ComposerDraftStore.ts';
import type { ApiClient } from '../src/core/ApiClient.ts';
import { NewTaskIntro, NewTaskStarters } from '../src/ui/components/stream/NewTaskLaunch.tsx';
import { ComposerAttachments } from '../src/ui/components/composer/ComposerAttachments.tsx';
import { PermissionPicker } from '../src/ui/components/PermissionPicker.tsx';
import {
  ClosureFactsRow,
  LoadErrorBanner,
  PendingTaskCard,
  TaskFailureBlock,
} from '../src/ui/components/stream/TaskCards.tsx';
import { WorkbenchHome } from '../src/ui/components/workbench/WorkbenchHome.tsx';
import { SessionSideNav } from '../src/ui/components/SessionSideNav.tsx';
import { SystemNoteNode } from '../src/ui/components/stream/ContextBriefingCard.tsx';
import { StarterTasks } from '../src/ui/models/StarterTasks.ts';
import type { TaskStatusView } from '../src/ui/models/TaskState.ts';

/** 造一个状态胶囊视图。 */
function statusOf(patch: Partial<TaskStatusView>): TaskStatusView {
  return {
    phase: 'running',
    label: '进行中',
    tone: 'run',
    time: '04:36',
    failures: 0,
    showTabs: true,
    running: true,
    ...patch,
  };
}

const HEADER_PROPS = {
  title: '修复登录流程',
  busy: true,
  view: 'chat' as const,
  onView: () => {},
};

test('任务头（新路径）：唯一状态胶囊 + 计时 + 进度线，失败数并排独立胶囊', () => {
  const ui = renderUi(ChatHeader, {
    props: {
      ...HEADER_PROPS,
      status: statusOf({ failures: 2 }),
    },
  });
  const pills = ui.container.querySelectorAll('.chat-pill');
  assert.strictEqual(pills.length, 2, '进行中 + 失败数两枚胶囊');
  assert.ok((pills[0]?.textContent ?? '').includes('进行中'));
  assert.ok((pills[0]?.textContent ?? '').includes('04:36'));
  assert.strictEqual(ui.container.querySelector('.chat-pill-time')?.textContent, '04:36');
  assert.strictEqual(ui.container.querySelector('.chat-pill--err')?.textContent, '2 个步骤失败');
  assert.ok(ui.container.querySelector('.chat-progress') !== null, '运行中给出页头进度线');
  assert.strictEqual(ui.container.querySelectorAll('.chat-duration').length, 0, '新路径不再渲染旧时长');
  const tabs = Array.from(ui.container.querySelectorAll('[role="tab"]')).map((n) => n.textContent);
  assert.deepStrictEqual(tabs, ['对话', '证据']);
});

test('任务头（新任务）：无 tab 无计时，标题回落「新任务」', () => {
  const ui = renderUi(ChatHeader, {
    props: {
      ...HEADER_PROPS,
      title: '',
      busy: false,
      status: statusOf({
        phase: 'new',
        label: '新任务',
        tone: 'idle',
        time: '',
        showTabs: false,
        running: false,
      }),
    },
  });
  assert.strictEqual(ui.container.querySelector('h1.chat-title')?.textContent, '新任务');
  assert.strictEqual(ui.container.querySelectorAll('[role="tab"]').length, 0);
  assert.strictEqual(ui.container.querySelector('.chat-progress'), null);
});

test('任务头：完成后显示静态有效用时（不再走字）', () => {
  const ui = renderUi(ChatHeader, {
    props: {
      ...HEADER_PROPS,
      busy: false,
      status: statusOf({
        phase: 'completed',
        label: '已完成',
        tone: 'ok',
        time: '有效用时 5分3秒',
        running: false,
      }),
    },
  });
  const pill = ui.container.querySelector('.chat-pill--ok');
  assert.ok(pill !== null);
  assert.ok((pill?.textContent ?? '').includes('有效用时 5分3秒'));
  assert.strictEqual(ui.container.querySelector('.chat-progress'), null);
});

test('任务头：标题可重命名（Enter 保存、Esc 取消）', () => {
  const saved: string[] = [];
  const ui = renderUi(ChatHeader, {
    props: {
      ...HEADER_PROPS,
      status: statusOf({}),
      onRename: (next: string) => saved.push(next),
    },
  });
  const rename = ui.container.querySelector('.chat-rename');
  assert.ok(rename !== null);
  fireEvent.click(rename!);
  const input = ui.container.querySelector('.chat-title-input') as HTMLInputElement | null;
  assert.ok(input !== null);
  fireEvent.change(input!, { target: { value: '  新目标  ' } });
  fireEvent.keyDown(input!, { key: 'Enter' });
  assert.deepStrictEqual(saved, ['新目标'], 'Enter 保存并 trim，空值不提交');

  fireEvent.click(ui.container.querySelector('.chat-rename')!);
  const again = ui.container.querySelector('.chat-title-input') as HTMLInputElement | null;
  fireEvent.change(again!, { target: { value: '不要保存' } });
  fireEvent.keyDown(again!, { key: 'Escape' });
  assert.deepStrictEqual(saved, ['新目标'], 'Esc 取消不提交');
});

test('新任务首屏：无项目时显示「先选择项目」，起点示例点击只回填不发送', () => {
  const intro = renderUi(NewTaskIntro, { props: {} });
  assert.ok(intro.container.querySelector('.launch-noproject') !== null);
  assert.ok((intro.container.textContent ?? '').includes('先选择项目'));

  // 2026-12-27（用户口径）：「NEW TASK / 新任务」标题区退场——任务头已有标题，
  // 同屏两份是重复信息；有项目时首屏只留起点示例，不再渲染任何标题节点。
  const styled = renderUi(NewTaskIntro, { props: { workspacePath: 'D:/work/alpha' } });
  assert.strictEqual(styled.container.querySelector('.launch-title'), null, '标题区已退场');
  assert.strictEqual(styled.container.querySelector('.launch-eyebrow'), null, '装饰标签已退场');
  assert.strictEqual(styled.container.querySelector('.launch-lead'), null, '说明行已退场');

  const seeded: string[] = [];
  const starters = renderUi(NewTaskStarters, {
    props: { onUseStarter: (text: string) => seeded.push(text) },
  });
  const chips = Array.from(starters.container.querySelectorAll('.starter-chip'));
  assert.strictEqual(chips.length, StarterTasks.list().length);
  // 美化稿：每个示例前有 accent 装饰圆点（hover 微交互的锚点）。
  for (const chip of chips) {
    assert.ok(chip.querySelector('.starter-dot[aria-hidden="true"]') !== null, '示例 chip 必须带装饰圆点');
  }
  fireEvent.click(chips[0]!);
  assert.deepStrictEqual(seeded, [StarterTasks.list()[0]!.prompt], '点击回填完整 prompt');
});

test('即时任务卡：准备中 / 未开始 · 发送失败（含附件计数）', () => {
  const pending = renderUi(PendingTaskCard, {
    props: {
      pending: { text: '修一下构建', images: 2, files: ['a.ts'], at: 1, phase: 'submitting' },
      round: 1,
    },
  });
  const card = pending.container.querySelector('.taskcard');
  assert.ok(card !== null);
  assert.ok((card?.textContent ?? '').includes('第 1 轮'));
  assert.ok((card?.textContent ?? '').includes('准备中'));
  assert.ok((card?.textContent ?? '').includes('修一下构建'));
  assert.ok((card?.textContent ?? '').includes('2 张图片'));
  assert.ok((card?.textContent ?? '').includes('a.ts'));

  const failed = renderUi(PendingTaskCard, {
    props: {
      pending: { text: '没发出去', images: 0, files: [], at: 1, phase: 'failed' },
      round: 2,
    },
  });
  const failedCard = failed.container.querySelector('.taskcard');
  assert.ok(String(failedCard?.getAttribute('class')).includes('is-failed'));
  assert.ok((failedCard?.textContent ?? '').includes('未开始 · 发送失败'));
  assert.strictEqual(failedCard?.querySelector('.taskcard-pending-dots'), null);
});

test('错误块：结果未知只给刷新状态 / 编辑后重发 / 查看证据，不给重试', () => {
  const calls: string[] = [];
  const ui = renderUi(TaskFailureBlock, {
    props: {
      failure: {
        scope: 'turn',
        unknown: true,
        message: '结果未知：停止尚未得到确认，任务可能已停止或仍在继续',
        detail: '停止请求超时（8 秒）',
        retryable: true,
        at: 1,
      },
      onRetry: () => calls.push('retry'),
      onRefresh: () => calls.push('refresh'),
      onEdit: () => calls.push('edit'),
      onViewEvidence: () => calls.push('evidence'),
    },
  });
  const labels = Array.from(ui.container.querySelectorAll('.task-failure-btn')).map((n) => n.textContent);
  assert.deepStrictEqual(labels, ['刷新状态', '编辑后重发', '查看证据']);
  assert.ok(ui.container.querySelector('.task-failure-detail') !== null, '技术详情可展开');
  fireEvent.click(ui.container.querySelectorAll('.task-failure-btn')[0]!);
  assert.deepStrictEqual(calls, ['refresh']);
});

test('错误块：可重试本轮给「重试本轮」，提交级失败给「重试发送」', () => {
  const retry = renderUi(TaskFailureBlock, {
    props: {
      failure: { scope: 'turn', message: '模型断开', retryable: true, operationId: 'op1', at: 1 },
      onRetry: () => {},
    },
  });
  assert.deepStrictEqual(
    Array.from(retry.container.querySelectorAll('.task-failure-btn')).map((n) => n.textContent),
    ['重试本轮'],
  );

  const submit = renderUi(TaskFailureBlock, {
    props: {
      failure: { scope: 'submit', message: '没发出去', retryable: true, at: 1 },
      onRetry: () => {},
      onEdit: () => {},
    },
  });
  assert.deepStrictEqual(
    Array.from(submit.container.querySelectorAll('.task-failure-btn')).map((n) => n.textContent),
    ['重试发送', '编辑后重发'],
  );
});

test('读取失败条：展示原因与消息，重试可点', () => {
  let retried = 0;
  const ui = renderUi(LoadErrorBanner, {
    props: { message: 'ECONNRESET', onRetry: () => (retried += 1) },
  });
  assert.ok((ui.container.textContent ?? '').includes('读取任务历史失败：ECONNRESET'));
  fireEvent.click(ui.container.querySelector('.task-failure-btn')!);
  assert.strictEqual(retried, 1);
});

test('右栏任务旁注：新任务态只给占位说明，不出现 0 统计', async () => {
  const ui = await renderFacadeAsync(WorkbenchHome, {
    props: {
      workspacePath: 'D:/work/alpha',
      workspaceEpoch: 1,
      events: [],
      onOpenFile: () => {},
      onOpenChanges: () => {},
      isNewTask: true,
      api: flatApiStub({ listChanges: () => Promise.resolve({ source: 'git', files: [] }) }),
    },
  });
  assert.ok(ui.container.querySelector('.wb-home--new') !== null);
  assert.ok((ui.container.textContent ?? '').includes('任务旁注'));
  assert.strictEqual(ui.container.querySelector('.wb-receipt'), null, '新任务不显示 0 回合 / 0 工具');
  assert.strictEqual(ui.container.querySelector('.wb-chip--clean'), null);
});

test('右栏任务旁注：任务收据与变更；失败步骤数同源', async () => {
  const events = [
    { id: 'u1', type: 'user', timestamp: 1, payload: { content: '做事' } },
    { id: 'c1', type: 'tool_call', timestamp: 2, payload: { callId: 'k1', name: 'shell' } },
    { id: 'x1', type: 'tool_result', timestamp: 3, payload: { callId: 'k1', ok: false } },
  ];
  const ui = await renderFacadeAsync(WorkbenchHome, {
    props: {
      workspacePath: 'D:/work/alpha',
      workspaceEpoch: 1,
      events,
      api: flatApiStub({
        listChanges: () =>
          Promise.resolve({
            source: 'git',
            branch: 'main',
            files: [{ path: 'a.ts', status: 'M', additions: 2, deletions: 1 }],
          }),
      }),
      onOpenFile: () => {},
      onOpenChanges: () => {},
    },
  });
  assert.ok(ui.container.querySelector('.wb-receipt') !== null);
  const metrics = Array.from(ui.container.querySelectorAll('.wb-metric')).map((n) => n.textContent);
  assert.strictEqual(metrics.length, 3, '回合 / 工具 / 步骤失败（无费用数据不显示成本）');
  assert.strictEqual(ui.container.querySelector('.wb-metric--fail')?.textContent, '1 步骤失败');
  assert.ok((ui.container.textContent ?? '').includes('a.ts'));
});

test('右栏任务旁注：变更读取失败只给一个错误块 + 重试，不出红色 chip', async () => {
  const api = flatApiStub({ listChanges: () => Promise.reject(new Error('git 不可用')) });
  const ui = await renderFacadeAsync(WorkbenchHome, {
    props: {
      workspacePath: 'D:/work/alpha',
      workspaceEpoch: 1,
      events: [],
      api,
      onOpenFile: () => {},
      onOpenChanges: () => {},
    },
  });
  const err = ui.container.querySelector('.wb-error');
  assert.ok(err !== null);
  assert.ok((err?.textContent ?? '').includes('无法读取变更'));
  assert.ok((err?.textContent ?? '').includes('重试'));
  assert.strictEqual(ui.container.querySelector('.wb-chip--error'), null, '错误不重复成红色 chip');
  assert.strictEqual(ui.container.querySelector('.wb-receipt'), null, '无事件不显示 0 统计');
});

test('收束事实行：无事实不渲染；失败与变更各给一条事实入口（§5.4）', () => {
  const none = renderUi(ClosureFactsRow, {
    props: { failures: 0, changesCount: null, onOpenFailures: () => {} },
  });
  assert.strictEqual(none.container.firstElementChild, null, '无失败无变更不出额外行');
  assert.strictEqual(none.container.firstElementChild, null, '变更未读到（null）也不显示');

  const calls: string[] = [];
  const both = renderUi(ClosureFactsRow, {
    props: {
      failures: 5,
      changesCount: 3,
      onOpenFailures: () => calls.push('failures'),
      onOpenChanges: () => calls.push('changes'),
    },
  });
  const facts = Array.from(both.container.querySelectorAll('.stream-fact')).map((n) => n.textContent);
  assert.deepStrictEqual(facts, ['仍有 5 个步骤失败', '工作区有 3 个未提交文件']);
  const failBtn = both.container.querySelector('.stream-fact--fail');
  assert.strictEqual(failBtn?.getAttribute('aria-label'), '仍有 5 个步骤失败，展开过程查看');
  fireEvent.click(both.container.querySelectorAll('.stream-fact')[0]!);
  fireEvent.click(both.container.querySelectorAll('.stream-fact')[1]!);
  assert.deepStrictEqual(calls, ['failures', 'changes']);
});

// —— 需求补齐（2026-12-27）：附件可读名 / 权限后果说明 / 页头项目 chip 可点切换 ——

test('附件移除按钮有「移除附件 {name}」可读名（§7.3）', () => {
  const ui = renderUi(ComposerAttachments, {
    props: {
      attachments: [{ id: 'a1', kind: 'file', name: '需求截图.png', mediaType: 'image/png' }],
      onRemove: () => {},
    },
  });
  const btn = ui.container.querySelector('.att-x');
  assert.ok(btn !== null, '有附件必须有移除按钮');
  assert.strictEqual(btn?.getAttribute('aria-label'), '移除附件 需求截图.png');
  assert.strictEqual(btn?.getAttribute('title'), '移除');
});

test('权限高影响档：弹层顶部出「工具可直接读写当前项目」后果说明（§4.2）', async () => {
  const ui = renderUi(PermissionPicker, {
    props: {
      permission: 'auto',
      onPick: () => {},
      api: flatApiStub({ approvalTiers: async () => ({ tiers: [] }) }),
    },
  });
  fireEvent.click(ui.root as HTMLElement);
  const warn = ui.container.querySelector('.perm-warn');
  assert.ok(warn !== null, '完全访问档的弹层顶部必须有后果说明');
  assert.ok((warn?.textContent ?? '').includes('工具可直接读写当前项目'));
});

test('权限非高影响档：弹层不出后果说明', async () => {
  const ui = renderUi(PermissionPicker, {
    props: {
      permission: 'ask',
      onPick: () => {},
      api: flatApiStub({ approvalTiers: async () => ({ tiers: [] }) }),
    },
  });
  fireEvent.click(ui.root as HTMLElement);
  assert.strictEqual(ui.container.querySelector('.perm-warn'), null);
  assert.ok(ui.container.querySelectorAll('.dd-item').length > 0, '菜单正常展开');
});

test('新任务页头项目 chip 可点切换；无项目时显示「未选择项目」入口（§4.2）', () => {
  const picked: number[] = [];
  const withProject = renderUi(ChatHeader, {
    props: { ...HEADER_PROPS, projectPath: 'D:/work/alpha', onPickProject: () => picked.push(1) },
  });
  const chip = withProject.container.querySelector('button.chat-project');
  assert.ok(chip !== null, '提供 onPickProject 时项目 chip 必须是可点按钮');
  assert.ok((chip?.getAttribute('title') ?? '').includes('D:/work/alpha'), 'title 给完整绝对路径');
  fireEvent.click(chip!);
  assert.deepStrictEqual(picked, [1]);

  const noProject = renderUi(ChatHeader, {
    props: { ...HEADER_PROPS, projectPath: '', onPickProject: () => picked.push(2) },
  });
  const noneBtn = noProject.container.querySelector('.chat-project--none');
  assert.ok(noneBtn !== null, '无项目时显示「未选择项目」入口');
  assert.ok((noneBtn?.textContent ?? '').includes('未选择项目'));
  fireEvent.click(noneBtn!);
  assert.deepStrictEqual(picked, [1, 2]);

  // 未提供 onPickProject：维持旧渲染（span / 不渲染），不出现按钮。
  const legacy = renderUi(ChatHeader, { props: { ...HEADER_PROPS, projectPath: 'D:/work/alpha' } });
  assert.strictEqual(legacy.container.querySelector('button.chat-project'), null);
  assert.ok(legacy.container.querySelector('.chat-project') !== null);
});

// —— 第八轮 CR（2026-12-27）：seed 回填的草稿诚实性 ——

test('seed 回填后草稿立即落盘，「已保存在本机」标注如实出现', async () => {
  const ui = await renderFacadeAsync(Composer, {
    props: {
      model: 'mock',
      modelOptions: ['mock'],
      reasoning: 'medium',
      permission: 'auto',
      api: flatApiStub({} as Record<string, unknown>) as unknown as ApiClient,
      onModelChange: () => {},
      onReasoningChange: () => {},
      onPermissionChange: () => {},
      onSend: () => {},
      variant: 'new',
      seed: { text: '修复登录流程', nonce: 1 },
    },
  });
  const ta = ui.container.querySelector('textarea');
  assert.ok(ta !== null, 'Composer 必须渲染输入框');
  assert.strictEqual((ta as HTMLTextAreaElement).value, '修复登录流程', 'seed 文本已回填');
  // 回填即落盘（threadId 缺省 → 空串键）：标注可以如实为真，不必等用户再键入触发防抖。
  assert.strictEqual(ComposerDraftStore.read(null), '修复登录流程', 'seed 回填文本已写入草稿 store');
  assert.ok(
    ui.container.querySelector('.composer-draft-saved') !== null,
    '草稿已落盘 → 标注如实出现（此前 seed 路径永不落盘，标注从不显示）',
  );
});

// —— 截图圈注版式精简收尾（2026-12-27） ——
test('左栏一等导航只剩「新建任务」，点击走显式新建通道', () => {
  const calls: string[] = [];
  const ui = renderUi(SessionSideNav, { props: { rail: false, onNew: () => calls.push('new') } });
  const items = Array.from(ui.container.querySelectorAll('.side-item'));
  assert.strictEqual(items.length, 0, '自动化 / 插件市场两个一级入口已退场');
  const btn = ui.container.querySelector('.new-chat');
  assert.ok(btn !== null, '新建任务入口仍在');
  fireEvent.click(btn!);
  assert.deepStrictEqual(calls, ['new']);
});

test('工作流记忆单行注：省略号截断时 title 给完整引导语', () => {
  const content =
    '[WorkflowMemory] 相似任务曾成功走完以下步骤（仅参考，不自动重放）：' +
    '→ shell cd /d %CD% && dir /b → read_file package.json → scratchpad';
  const ui = renderUi(SystemNoteNode, { props: { content, threadId: null } });
  const text = ui.container.querySelector('.ctx-inline__text');
  assert.ok(text !== null, '记忆注带单行引导语');
  assert.match(text?.getAttribute('title') ?? '', /相似任务曾成功走完以下步骤/u, '悬停可看全句');
});

test('右栏干净态：「工作区干净」只说一次，不在页头重复挂 chip', async () => {
  const ui = await renderFacadeAsync(WorkbenchHome, {
    props: {
      workspacePath: 'D:/work/alpha',
      workspaceEpoch: 1,
      events: [{ id: 'u1', type: 'user', timestamp: 1, payload: { content: '做事' } }],
      onOpenFile: () => {},
      onOpenChanges: () => {},
      isNewTask: false,
      api: flatApiStub({ listChanges: () => Promise.resolve({ source: 'git', files: [] }) }),
    },
  });
  assert.strictEqual(ui.container.querySelector('.wb-chip--clean'), null, '页头不重复挂干净 chip');
  assert.strictEqual(
    (ui.container.textContent ?? '').split('工作区干净').length - 1,
    1,
    '「工作区干净」只在工作区变更区出现一次',
  );
});

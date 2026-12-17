// 模型接入配置列表判据（2026-12「标准模板 + 配置实例」重设计，替换旧厂商网格判据）。
// ① 列表只显示厂商 / 协议 / 端点 / 状态 / 操作，不显示可选模型（用户明确要求）；
// ② 点「＋ 添加配置」才弹面板，保存走 config.update(addProviderConfig) + 立即 probe；
// ③ 删除走行内二次确认，确认后才发 config.update(deleteProviderConfig)。
// @vitest-environment jsdom
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { fireEvent, renderFacadeAsync, waitFor } from './RtlHarness.ts';

const { ConsoleView } = await import('../src/ui/components/console/ConsoleView.tsx');

/** 打开控制台「模型与厂商」页所需的最小 props。 */
const PROPS = {
  open: true,
  active: 'model' as const,
  onPick: () => {},
  onClose: () => {},
  settings: {
    theme: 'light' as const,
    themePref: 'light' as const,
    onThemePrefChange: () => {},
    locale: 'zh' as const,
    onLocaleChange: () => {},
    workspacePath: '',
    sessionScopeAll: false,
    onToggleSessionsScope: () => {},
    leftWidth: 248,
    rightWidth: 420,
    onLeftWidthChange: () => {},
    onRightWidthChange: () => {},
  },
  workspacePath: '',
  connected: true,
};

/** 两个模板（面板按此顺序渲染选项卡）。 */
const TEMPLATES = [
  {
    id: 'openai-compatible',
    label: 'OpenAI 兼容',
    adapter: 'openai',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    needsKey: true,
    hint: 'Chat Completions · DeepSeek / Kimi / 自建',
  },
  {
    id: 'local',
    label: '本地模型',
    adapter: 'openai',
    defaultBaseUrl: 'http://localhost:11434/v1',
    needsKey: false,
    hint: '免 Key · Ollama / llama.cpp',
  },
];

/** 两条配置实例：一条已实测连通，一条待检测。 */
const CONFIGS = [
  {
    id: 'pc-openai-compatible-1',
    label: '我的 DeepSeek',
    templateId: 'openai-compatible',
    adapter: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    needsKey: true,
    maskedKey: 'sk-****5137',
    status: 'ok',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'pc-local-1',
    label: '本地 Ollama',
    templateId: 'local',
    adapter: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    needsKey: false,
    status: 'warn',
    models: [],
  },
];

/**
 * 按文本找按钮（antd 在中文两个字之间插空格，去空白再比）。
 * @param root 查找根
 * @param text 目标文案
 * @returns 命中的按钮
 */
function buttonOf(root: ParentNode, text: string): HTMLElement | null {
  const hit = Array.from(root.querySelectorAll('button')).find((b) =>
    (b.textContent ?? '').replace(/\s/g, '').includes(text.replace(/\s/g, '')),
  );
  return hit instanceof HTMLElement ? hit : null;
}

test('配置列表：五列渲染、不泄漏模型名；添加配置落盘并立即探测；删除走二次确认', async () => {
  /** api 调用记录。 */
  const calls: Record<string, unknown[]> = {};
  const record = (method: string, arg: unknown): void => {
    calls[method] = [...(calls[method] ?? []), arg];
  };
  const ui = await renderFacadeAsync(ConsoleView, {
    props: PROPS,
    responses: {
      listProfiles: () => Promise.resolve([]),
      getActiveProfile: () => Promise.resolve({}),
      getConfig: () => Promise.resolve({ model: 'deepseek-chat' }),
      modelCatalog: () =>
        Promise.resolve({
          providers: [],
          templates: TEMPLATES,
          configs: CONFIGS,
          active: {
            id: 'pc-openai-compatible-1',
            label: '我的 DeepSeek',
            defaultModel: 'auto',
            model: 'deepseek-chat',
            models: ['deepseek-chat', 'deepseek-reasoner'],
          },
        }),
      probeModels: (id: string) => {
        record('probeModels', id);
        return Promise.resolve({
          providers: [{ id, ok: true, models: ['deepseek-chat', 'deepseek-reasoner'], source: 'models-endpoint' }],
        });
      },
      updateConfig: (patch: Record<string, unknown>) => {
        record('updateConfig', patch);
        return Promise.resolve({ ok: true, autoApprove: false });
      },
    },
  });

  // ① 列表结构：两行，五列表头，模型名不出现在列表里。
  await waitFor(() => {
    if (ui.container.querySelectorAll('.pcl-row').length < 2) throw new Error('配置列表未渲染');
  });
  assert.strictEqual(ui.container.querySelectorAll('.pcl-row').length, 2);
  const head = ui.container.querySelector('.pcl-head');
  assert.ok(head !== null, '表头缺失');
  for (const col of ['厂商', '协议', '端点', '状态', '操作']) {
    assert.ok((head.textContent ?? '').includes(col), `表头缺列：${col}`);
  }
  const listText = ui.container.querySelector('.pcl')?.textContent ?? '';
  assert.match(listText, /我的 DeepSeek/u);
  assert.match(listText, /OpenAI 兼容/u);
  assert.match(listText, /已连接/u);
  assert.match(listText, /待检测/u);
  assert.doesNotMatch(listText, /deepseek-chat/u, '配置列表不得显示可选模型');

  // ② 点「＋ 添加配置」才弹面板（打开前不应存在）。
  assert.strictEqual(document.querySelector('.ant-modal'), null, '面板不应默认打开');
  const addBtn = buttonOf(ui.container, '添加配置');
  assert.ok(addBtn !== null, '找不到「＋ 添加配置」');
  fireEvent.click(addBtn);
  await waitFor(() => {
    if (document.querySelector('.ant-modal') === null) throw new Error('添加面板未弹出');
  });
  const modal = document.querySelector('.ant-modal');
  assert.ok(modal instanceof HTMLElement);
  assert.match(modal.textContent ?? '', /协议模板/u);
  assert.match(modal.textContent ?? '', /保存后自动从厂商拉取固定可选清单/u);

  // 填名称 / 端点 / Key（模板默认选中第一张 OpenAI 兼容）。
  const nameInput = modal.querySelector('input[aria-label="配置名称"]');
  const urlInput = modal.querySelector('input[aria-label="端点"]');
  const keyInput = modal.querySelector('input[aria-label="API Key"]');
  assert.ok(nameInput instanceof HTMLInputElement, '缺配置名称输入');
  assert.ok(urlInput instanceof HTMLInputElement, '缺端点输入');
  assert.ok(keyInput instanceof HTMLInputElement, '缺 API Key 输入');
  fireEvent.change(nameInput, { target: { value: '公司网关' } });
  fireEvent.change(urlInput, { target: { value: 'https://gw.example.com/v1' } });
  fireEvent.change(keyInput, { target: { value: 'sk-new' } });
  const saveBtn = buttonOf(modal, '保存并测试');
  assert.ok(saveBtn !== null, '找不到「保存并测试」');
  fireEvent.click(saveBtn);
  await waitFor(() => {
    if ((calls['updateConfig'] ?? []).length === 0) throw new Error('添加未写配置');
  });
  const addPatch = (calls['updateConfig'] ?? [])[0] as Record<string, unknown>;
  const added = addPatch['addProviderConfig'] as Record<string, unknown>;
  assert.strictEqual(added['label'], '公司网关');
  assert.strictEqual(added['baseUrl'], 'https://gw.example.com/v1');
  assert.strictEqual(added['templateId'], 'openai-compatible');
  assert.strictEqual(added['key'], 'sk-new');
  await waitFor(() => {
    if ((calls['probeModels'] ?? []).length === 0) throw new Error('保存后未立即探测');
  });

  // ③ 删除：第一次点只进入行内确认，不发 RPC；确认后才发 deleteProviderConfig。
  const row = ui.container.querySelector('.pcl-row');
  assert.ok(row instanceof HTMLElement);
  const delBtn = row.querySelector('.pcl-del');
  assert.ok(delBtn instanceof HTMLElement, '找不到删除按钮');
  fireEvent.click(delBtn);
  await waitFor(() => {
    if (!(row.textContent ?? '').includes('删除此配置？')) throw new Error('未进入二次确认');
  });
  assert.ok(
    !(calls['updateConfig'] ?? []).some((a) => 'deleteProviderConfig' in (a as Record<string, unknown>)),
    '仅点删除图标不得直接删除',
  );
  const confirmBtn = buttonOf(row, '删除');
  assert.ok(confirmBtn !== null, '找不到确认删除按钮');
  fireEvent.click(confirmBtn);
  await waitFor(() => {
    if (
      !(calls['updateConfig'] ?? []).some((a) =>
        'deleteProviderConfig' in (a as Record<string, unknown>),
      )
    )
      throw new Error('确认后未发删除 RPC');
  });

  ui.unmount();
});

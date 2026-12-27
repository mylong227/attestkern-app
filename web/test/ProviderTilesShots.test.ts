// 模型接入页真机观感判据（2026-12「标准模板 + 配置实例」重设计，替换旧厂商网格截图）。
// 明暗两主题各存两张：配置列表 + 添加配置面板。行为判据见 ProviderTiles.test.tsx（jsdom）。
// node 环境（openStubSession 需要 Node WebSocket）。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openStubSession, archiveDir, stubHtmlCdp, type CdpSession } from './BrowserHarness.ts';

const ARCHIVE = archiveDir();

/** 目录 stub： templates（模板选项卡）+ configs（配置列表）+ active（当前生效实例）。 */
const CATALOG = {
  providers: [],
  templates: [
    { id: 'openai-compatible', label: 'OpenAI 兼容', adapter: 'openai', defaultBaseUrl: 'https://api.deepseek.com/v1', needsKey: true, hint: 'Chat Completions · DeepSeek / Kimi / 自建' },
    { id: 'anthropic', label: 'Anthropic', adapter: 'anthropic', defaultBaseUrl: 'https://api.anthropic.com/v1', needsKey: true, hint: 'Messages 协议 · Claude 系列' },
    { id: 'local', label: '本地模型', adapter: 'openai', defaultBaseUrl: 'http://localhost:11434/v1', needsKey: false, hint: '免 Key · Ollama / llama.cpp' },
    { id: 'custom', label: '自定义端点', adapter: 'openai', defaultBaseUrl: '', needsKey: true, hint: '完整 URL + 适配器 · 自建网关' },
  ],
  configs: [
    { id: 'pc-openai-compatible-1', label: '我的 DeepSeek', templateId: 'openai-compatible', adapter: 'openai', baseUrl: 'https://api.deepseek.com/v1', needsKey: true, maskedKey: 'sk-****5137', status: 'ok', models: ['deepseek-chat'] },
    { id: 'pc-anthropic-1', label: 'Claude 网关', templateId: 'anthropic', adapter: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', needsKey: true, maskedKey: 'sk-****9f2a', status: 'warn', models: [] },
    { id: 'pc-local-1', label: '本地 Ollama', templateId: 'local', adapter: 'openai', baseUrl: 'http://localhost:11434/v1', needsKey: false, status: 'ok', models: ['qwen2.5'] },
  ],
  active: {
    id: 'pc-openai-compatible-1',
    label: '我的 DeepSeek',
    defaultModel: 'auto',
    model: 'deepseek-chat',
    models: ['deepseek-chat'],
  },
};

/** stub 页：默认桩 + 目录覆盖。 */
function stubWithCatalog(): string {
  const base = stubHtmlCdp();
  const marker = '<script>';
  return base.replace(marker, `<script>window.__RPC_OVERRIDES__ = { 'model.catalog': ${JSON.stringify(CATALOG)} };</script><script>`);
}

/** 真机：打开设置「模型接入」列表。 */
async function openModelPane(cdp: CdpSession): Promise<void> {
  assert.ok(
    await cdp.waitFor("!!document.querySelector('.side-foot button[aria-label=\"打开设置\"]')", 4000),
    '设置入口未出现',
  );
  const clicked = await cdp.evaluate(`(function(){
    var b = document.querySelector('.side-foot button[aria-label="打开设置"]');
    if (b === null) return false;
    b.click();
    return true;
  })()`);
  assert.strictEqual(clicked, true, '找不到设置入口');
  assert.ok(await cdp.waitFor("!!document.querySelector('.csl')", 4000), '控制台未出现');
  const nav = await cdp.evaluate(`(function(){
    var hit = [].slice.call(document.querySelectorAll('.csl-nav-item')).filter(function(i){
      return (i.textContent || '').indexOf('模型与厂商') >= 0;
    })[0];
    if (hit === undefined) return false;
    hit.click();
    return true;
  })()`);
  assert.strictEqual(nav, true, '找不到「模型与厂商」导航项');
  assert.ok(await cdp.waitFor("document.querySelectorAll('.pcl-row').length >= 3", 4000), '配置列表未渲染');
}

for (const theme of ['light', 'dark'] as const) {
  test(`真机观感：${theme} 主题下配置列表与添加面板截图存档`, { timeout: 120_000 }, async (t) => {
    const page = await openStubSession(t, { width: 1440, height: 900, stub: '_prov-stub.html', html: stubWithCatalog() });
    if (page === null) return;
    try {
      const { cdp } = page;
      // 高负载下 Chrome 初始 about:blank 导航可能滞后于 openStubSession 的 cdp.navigate，
      // 首帧读 localStorage 会吃 SecurityError；先等到页面落在 http origin 再写主题。
      assert.ok(
        await cdp.waitFor("location.protocol === 'http:' || location.protocol === 'https:'", 400),
        '页面 origin 未就绪',
      );
      await cdp.evaluate(`(function(){
        localStorage.setItem('attestkern-theme', '${theme}');
        return true;
      })()`);
      await cdp.navigate((await cdp.evaluate('location.href')) as string);
      await cdp.waitFor("!!document.querySelector('.composer-input textarea')", 4000);
      await openModelPane(cdp);
      const shot = (await cdp.send('Page.captureScreenshot', { format: 'png' })) as { data: string };
      writeFileSync(join(ARCHIVE, 'provider-config-list-' + theme + '.png'), Buffer.from(shot.data, 'base64'));

      const opened = await cdp.evaluate(`(function(){
        var b = [].slice.call(document.querySelectorAll('button')).filter(function(x){
          return (x.textContent || '').replace(/\\s/g, '').indexOf('添加配置') >= 0;
        })[0];
        if (b === undefined) return false;
        b.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        return true;
      })()`);
      assert.strictEqual(opened, true, '找不到「添加配置」按钮');
      assert.ok(await cdp.waitFor("!!document.querySelector('.pcm-tpls')", 6000), '添加面板未弹出');
      // antd Modal 有入场动画：内容挂载后立刻截图会拿到半透明帧，等动画走完再拍。
      await cdp.evaluate('new Promise(function(r){ setTimeout(function(){ r(true); }, 500); })');
      const modalShot = (await cdp.send('Page.captureScreenshot', { format: 'png' })) as { data: string };
      writeFileSync(join(ARCHIVE, 'provider-config-modal-' + theme + '.png'), Buffer.from(modalShot.data, 'base64'));
    } finally {
      await page.close();
    }
  });
}

// 草图预览真浏览器判据：结果卡打开 .mmd → 渲染图 / 源码切换 / 坏语法降级 / 主题重渲染 / 沙箱属性。
// 运行前需 npm run web:build（BrowserHarness 托管 web/dist）。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import { UI_TUNABLES } from '../src/config/RuntimeConfig.ts';
import { LIGHT } from '../src/ui/theme/Palette.ts';
import { openConversationStubSession, stubHtmlCdp, type CdpSession } from './BrowserHarness.ts';

const MERMAID = 'flowchart TD\n  A[Data Ingress] --> B[Signal Generation]\n  B --> C[Risk Control]\n';
const SKETCH_PATH = '.attestkern/sketches/demo.mmd';
const SKETCH_RECEIPT = '草图已保存: .attestkern/sketches/demo.mmd（64 字符，格式 mermaid）';
const DIST_ASSETS = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'assets');

/**
 * 取构建产物中的 Mermaid Worker 脚本文件名。
 * @returns Worker 脚本文件名（含 hash）
 */
function mermaidWorkerFile(): string {
  const workerFile = readdirSync(DIST_ASSETS).find((name) => /^MermaidWorker-.*\.js$/u.test(name));
  assert.ok(workerFile !== undefined, '构建产物缺少 MermaidWorker 脚本');
  return workerFile;
}

/**
 * 从构建产物的 Worker 脚本解析 flowchart 懒加载分块文件名（用于注入一次请求失败）。
 * @returns 分块文件名（含 hash）
 */
function flowchartChunkFile(): string {
  const workerText = readFileSync(join(DIST_ASSETS, mermaidWorkerFile()), 'utf8');
  const match = /id:\s*[`"']flowchart[`"'][^}]*?import\(\s*[`"']\.\/([^`"']+)[`"']\s*\)/u.exec(
    workerText,
  );
  assert.ok(match?.[1] !== undefined, 'Worker 脚本中没有 flowchart 动态分块');
  return match[1];
}

/**
 * 按时间而非固定轮询次数等待页面条件（CDP roundtrip 耗时可变，固定大次数会拖爆测试超时）。
 * @param cdp CDP 会话
 * @param expression 页面布尔表达式
 * @param timeoutMs 最长等待毫秒
 * @returns 超时前条件是否成立
 */
async function waitUntil(cdp: CdpSession, expression: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cdp.evaluate(expression)) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

/**
 * 等待 Node 侧夹具条件成立（如服务端已收到被延迟的请求）。
 * @param predicate 条件
 * @param timeoutMs 最长等待毫秒
 * @returns 超时前是否成立
 */
async function waitForNode(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return predicate();
}

/**
 * 构造可手动释放的 Promise（用于确定性挂起一次 HTTP 响应）。
 * @returns Promise 与释放函数
 */
function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let release: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
}

/**
 * 构造带 fs.read 覆盖的桩页。
 * @param content fs.read 返回的草图源码
 * @param isBinary 是否模拟二进制文件
 * @param truncated 是否模拟读取层截断
 * @param path 文件路径（缺省为草图目录下的 demo.mmd）
 * @returns 完整 HTML
 */
function stubWithSketch(
  content: string,
  isBinary = false,
  truncated = false,
  path = SKETCH_PATH,
): string {
  const overrides = {
    'fs.read': {
      path,
      content,
      size: content.length,
      isBinary,
      truncated,
    },
  };
  const serialized = JSON.stringify(overrides).replace(/</gu, '\\u003c');
  return stubHtmlCdp().replace(
    '<div id="root"></div>',
    '<div id="root"></div>\n<script>window.__RPC_OVERRIDES__ = ' + serialized + ';</script>',
  );
}

/**
 * 在应用模块执行前记录 Worker 构造，验证草图渲染确实走专用 Worker 而非主线程。
 * @param html 已注入 RPC 覆盖脚本的页面
 * @returns 注入探针后的完整 HTML
 */
function withWorkerProbe(html: string): string {
  const probe = [
    '<script>',
    '(function(){',
    '  var NativeWorker = window.Worker;',
    '  window.__sketchWorkers = [];',
    '  window.__sketchWorkerTerminations = 0;',
    '  var nativeTerminate = NativeWorker.prototype.terminate;',
    '  NativeWorker.prototype.terminate = function() {',
    '    window.__sketchWorkerTerminations += 1;',
    '    return nativeTerminate.call(this);',
    '  };',
    '  window.Worker = function(url, options) {',
    '    window.__sketchWorkers.push({ url: String(url), type: options && options.type ? options.type : "" });',
    '    return new NativeWorker(url, options);',
    '  };',
    '  window.Worker.prototype = NativeWorker.prototype;',
    '})();',
    '</script>',
  ].join('\n');
  return html.replace(
    '<div id="root"></div>',
    '<div id="root"></div>\n' + probe,
  );
}

/**
 * 推入一轮含 sketch_write 成功回执的事件（结果卡会列出草图产物）。
 * @param cdp CDP 会话
 * @param path 产物路径（缺省为 demo.mmd）
 * @param content sketch_write 写入的源文本（缺省为 flowchart 样例）
 * @returns 无
 */
async function pushSketchTurn(
  cdp: { evaluate(expression: string): Promise<unknown> },
  path = SKETCH_PATH,
  content = MERMAID,
): Promise<void> {
  const receipt = SKETCH_RECEIPT.replace(SKETCH_PATH, path);
  await cdp.evaluate(`(function(){
    var push = window.__PUSH_TO_ACTIVE__;
    var base = Date.now();
    var ev = function(i, type, payload) {
      push({ method:'thread.event', params:{ event:{ id:'sk' + i, type:type, timestamp:base + i * 1000, payload:payload } } });
    };
    ev(0, 'user', { content: '请生成草图' });
    ev(1, 'tool_call', { callId:'sk-call', name:'sketch_write', args:{ name:'demo', format:'mermaid', content:${JSON.stringify(content)} } });
    ev(2, 'tool_result', { callId:'sk-call', ok:true, output:${JSON.stringify(receipt)} });
    ev(3, 'assistant', { content: '草图已生成。' });
    ev(4, 'turn_diff', { diff:'--- a/src/app.ts\\n+++ b/src/app.ts\\n@@ -1,1 +1,2 @@\\n const a = 1;\\n+const b = 2;\\n' });
    return true;
  })()`);
}

/**
 * 读取 iframe 安全属性与 srcdoc。
 * @param cdp CDP 会话
 * @returns 属性快照
 */
async function readFrame(cdp: { evaluate(expression: string): Promise<unknown> }): Promise<{
  sandbox: string | null;
  referrerPolicy: string | null;
  srcdoc: string;
  sourceVisible: boolean;
}> {
  const raw = (await cdp.evaluate(`(function(){
    var f = document.querySelector('.diagram-frame');
    if (!f) return null;
    return {
      sandbox: f.getAttribute('sandbox'),
      referrerPolicy: f.getAttribute('referrerpolicy'),
      srcdoc: f.getAttribute('srcdoc') || '',
      sourceVisible: !!document.querySelector('.diagram-source'),
    };
  })()`)) as {
    sandbox: string | null;
    referrerPolicy: string | null;
    srcdoc: string;
    sourceVisible: boolean;
  } | null;
  assert.ok(raw !== null, '未找到 .diagram-frame');
  return raw;
}

test('结果卡打开 .mmd：默认出图、源码切换、主题变化重渲染、iframe 沙箱安全属性', { timeout: 120_000 }, async (t) => {
  const page = await openConversationStubSession(t, {
    width: 1400,
    height: 900,
    html: withWorkerProbe(stubWithSketch(MERMAID)),
  });
  if (page === null) return;
  try {
    const { cdp } = page;
    await pushSketchTurn(cdp);
    const rowReady = await waitUntil(cdp, "!!document.querySelector('.turn-summary .ts-file.created .ts-main')", 3000);
    assert.equal(rowReady, true, '结果卡未出现草图产物行');
    const label = await cdp.evaluate(
      "(function(){ var e=document.querySelector('.turn-summary .ts-file.created .ts-kind'); return e ? e.textContent : ''; })()",
    );
    assert.equal(label, 'Mermaid 草图');
    await cdp.click('.turn-summary .ts-file.created .ts-main');
    const rendered = await waitUntil(cdp, "!!document.querySelector('.diagram-frame')", 15000);
    if (!rendered) {
      const debug = await cdp.evaluate(
        "(function(){ var p=document.querySelector('.diagram-pane'); var b=document.querySelector('.rv-pane-body'); return { pane: !!p, paneHtml: p ? p.innerHTML.slice(0,1200) : '', bodyHtml: b ? b.innerHTML.slice(0,1200) : '' }; })()",
      );
      assert.fail('打开 .mmd 后没有出现渲染 iframe：' + JSON.stringify(debug));
    }
    const first = await readFrame(cdp);
    assert.equal(first.sandbox, '', 'iframe 必须 sandbox=""（无 allow-scripts / allow-same-origin）');
    assert.equal(first.referrerPolicy, 'no-referrer');
    assert.equal(first.sourceVisible, false, '默认应显示渲染图，而不是源码');
    assert.ok(first.srcdoc.includes('<svg'), 'srcdoc 内没有渲染后的 SVG');
    assert.ok(first.srcdoc.includes('Data Ingress'), 'srcdoc 内缺少节点文本');
    assert.ok(first.srcdoc.includes('Content-Security-Policy'));
    assert.ok(first.srcdoc.includes("default-src 'none'"));
    assert.ok(first.srcdoc.includes("style-src 'unsafe-inline'"));
    const frameSize = (await cdp.evaluate(`(function(){
      var f = document.querySelector('.diagram-frame');
      if (!f) return { width: 0, height: 0 };
      var r = f.getBoundingClientRect();
      return { width: r.width, height: r.height };
    })()`)) as { width: number; height: number };
    assert.ok(frameSize.width > 0 && frameSize.height > 0, '草图 iframe 必须真实可见：' + JSON.stringify(frameSize));
    const workers = (await cdp.evaluate('window.__sketchWorkers || []')) as Array<{
      url: string;
      type: string;
    }>;
    assert.ok(
      workers.some((worker) => /MermaidWorker-.*\.js$/u.test(worker.url) && worker.type === 'module'),
      '草图渲染没有使用 ES module 专用 Worker：' + JSON.stringify(workers),
    );

    // 源码切换
    await cdp.click('.diagram-toolbar button:nth-child(2)');
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.diagram-source')", 2000), true);
    const source = await cdp.evaluate(
      "(function(){ var e=document.querySelector('.diagram-source'); return e ? e.textContent : ''; })()",
    );
    assert.ok(typeof source === 'string' && source.includes('flowchart TD'), '源码视图没有原始 Mermaid 文本');
    await cdp.click('.diagram-toolbar button:nth-child(1)');
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.diagram-frame')", 5000), true);

    // 主题变化：应重新解析 CSS token 并更新 srcdoc（不能因 FileTab memo 而停在旧主题）
    const before = (await readFrame(cdp)).srcdoc;
    await cdp.evaluate(
      "(function(){ var root=document.documentElement; var next=root.getAttribute('data-theme') === 'light' ? 'dark' : 'light'; root.setAttribute('data-theme', next); return next; })()",
    );
    const changed = await waitUntil(
      cdp,
      "(function(){ var f=document.querySelector('.diagram-frame'); return !!f && (f.getAttribute('srcdoc') || '') !== " + JSON.stringify(before) + "; })()",
      8000,
    );
    assert.equal(changed, true, '切换 data-theme 后草图没有重渲染');
    const after = await readFrame(cdp);
    assert.ok(after.srcdoc.includes('<svg'));
  } finally {
    await page.close();
  }
});

test('坏 Mermaid 语法：显示可读错误卡与源码回退，工作台不卸载', { timeout: 120_000 }, async (t) => {
  const broken = 'flowchart TD\n  A -->';
  const page = await openConversationStubSession(t, {
    width: 1400,
    height: 900,
    html: stubWithSketch(broken),
  });
  if (page === null) return;
  try {
    const { cdp } = page;
    await pushSketchTurn(cdp);
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.turn-summary .ts-file.created .ts-main')", 3000), true);
    await cdp.click('.turn-summary .ts-file.created .ts-main');
    const failed = await waitUntil(cdp, "!!document.querySelector('.diagram-error')", 15000);
    assert.equal(failed, true, '坏语法没有进入错误态');
    const info = (await cdp.evaluate(`(function(){
      var e = document.querySelector('.diagram-error');
      return {
        role: e ? e.getAttribute('role') : '',
        text: e ? e.textContent : '',
        source: !!document.querySelector('.diagram-source'),
        appAlive: !!document.querySelector('.file-pane'),
      };
    })()`)) as { role: string; text: string; source: boolean; appAlive: boolean };
    assert.equal(info.role, 'alert');
    assert.ok(info.text.includes('草图渲染失败'));
    assert.equal(info.source, false);
    assert.equal(info.appAlive, true, '错误态不应卸载工作台/文件面板');

    await cdp.click('.diagram-error-actions button:nth-child(1)');
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.diagram-source')", 2000), true);
    const src = await cdp.evaluate(
      "(function(){ var e=document.querySelector('.diagram-source'); return e ? e.textContent : ''; })()",
    );
    assert.equal(src, broken, '源码回退内容应原样显示');
  } finally {
    await page.close();
  }
});

test('空 .mmd：显示“草图为空”错误态而不是空白面板', { timeout: 120_000 }, async (t) => {
  const page = await openConversationStubSession(t, {
    width: 1400,
    height: 900,
    html: stubWithSketch(''),
  });
  if (page === null) return;
  try {
    const { cdp } = page;
    await pushSketchTurn(cdp);
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.turn-summary .ts-file.created .ts-main')", 3000), true);
    await cdp.click('.turn-summary .ts-file.created .ts-main');
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.diagram-error')", 15000), true, '空草图没有进入错误态');
    const text = (await cdp.evaluate(
      "(function(){ var e=document.querySelector('.diagram-error'); return e ? e.textContent : ''; })()",
    )) as string;
    assert.ok(text.includes('草图为空'));
  } finally {
    await page.close();
  }
});

test('二进制 .mmd：保留二进制占位提示，不进入 Mermaid 渲染', { timeout: 120_000 }, async (t) => {
  const page = await openConversationStubSession(t, {
    width: 1400,
    height: 900,
    html: stubWithSketch('', true),
  });
  if (page === null) return;
  try {
    const { cdp } = page;
    await pushSketchTurn(cdp);
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.turn-summary .ts-file.created .ts-main')", 3000), true);
    await cdp.click('.turn-summary .ts-file.created .ts-main');
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.file-pane .file-content')", 5000), true);
    const info = (await cdp.evaluate(`(function(){
      var pre = document.querySelector('.file-pane .file-content');
      return {
        text: pre ? pre.textContent : '',
        pane: !!document.querySelector('.diagram-pane'),
        error: !!document.querySelector('.diagram-error'),
      };
    })()`)) as { text: string; pane: boolean; error: boolean };
    assert.ok(info.text.includes('二进制文件'));
    assert.equal(info.pane, false);
    assert.equal(info.error, false);
  } finally {
    await page.close();
  }
});

test('截断的 .mmd：不调用渲染器，显示截断错误并可查看源码', { timeout: 120_000 }, async (t) => {
  const page = await openConversationStubSession(t, {
    width: 1400,
    height: 900,
    html: withWorkerProbe(stubWithSketch(MERMAID, false, true)),
  });
  if (page === null) return;
  try {
    const { cdp } = page;
    await pushSketchTurn(cdp);
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.turn-summary .ts-file.created .ts-main')", 3000), true);
    await cdp.click('.turn-summary .ts-file.created .ts-main');
    assert.equal(
      await waitUntil(cdp, "!!document.querySelector('.diagram-error')", 5000),
      true,
      '截断的草图没有进入错误态',
    );
    const info = (await cdp.evaluate(`(function(){
      var e = document.querySelector('.diagram-error');
      return {
        text: e ? e.textContent : '',
        frame: !!document.querySelector('.diagram-frame'),
        workers: (window.__sketchWorkers || []).length,
        actions: document.querySelectorAll('.diagram-error-actions button').length,
      };
    })()`)) as { text: string; frame: boolean; workers: number; actions: number };
    assert.ok(info.text.includes('文件已截断'), '截断错误文案缺失：' + info.text);
    assert.equal(info.frame, false, '截断文件不得生成草图 iframe');
    assert.equal(info.workers, 0, '截断文件不得启动 Mermaid Worker');
    assert.equal(info.actions, 1, '截断错误只提供查看源码，不提供无效的重试');

    await cdp.click('.diagram-error-actions button:nth-child(1)');
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.diagram-source')", 2000), true);
    const source = (await cdp.evaluate(
      "(function(){ var e=document.querySelector('.diagram-source'); return e ? e.textContent : ''; })()",
    )) as string;
    assert.ok(source.includes('Data Ingress'), '截断文件仍应可查看已读取的源码');
  } finally {
    await page.close();
  }
});

test('无扩展名文件名为 mmd：不作为 Mermaid 草图，结果卡标签与打开内容均为纯文本', { timeout: 120_000 }, async (t) => {
  const page = await openConversationStubSession(t, {
    width: 1400,
    height: 900,
    html: withWorkerProbe(stubWithSketch(MERMAID, false, false, 'mmd')),
  });
  if (page === null) return;
  try {
    const { cdp } = page;
    await pushSketchTurn(cdp, 'mmd');
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.turn-summary .ts-file.created .ts-main')", 3000), true);
    const label = (await cdp.evaluate(
      "(function(){ var e=document.querySelector('.turn-summary .ts-file.created .ts-kind'); return e ? e.textContent : ''; })()",
    )) as string;
    assert.equal(label, '文本草图', '无扩展名文件名不能被当作语言 id');
    await cdp.click('.turn-summary .ts-file.created .ts-main');
    assert.equal(
      await waitUntil(cdp, "!!document.querySelector('.file-pane .file-content')", 5000),
      true,
      '无扩展名文件应按纯文本打开',
    );
    const info = (await cdp.evaluate(`(function(){
      var pre = document.querySelector('.file-pane .file-content');
      return {
        text: pre ? pre.textContent : '',
        diagram: !!document.querySelector('.diagram-pane'),
        workers: (window.__sketchWorkers || []).length,
      };
    })()`)) as { text: string; diagram: boolean; workers: number };
    assert.ok(info.text.includes('flowchart TD'));
    assert.equal(info.diagram, false);
    assert.equal(info.workers, 0, '无扩展名文件不得启动 Mermaid Worker');
  } finally {
    await page.close();
  }
});

test('超过 diagramMaxSourceChars 的 .mmd：不启动 Worker，显示上限错误并可查看完整源码', { timeout: 120_000 }, async (t) => {
  const oversized = 'flowchart TD\n  A --> B\n' + 'x'.repeat(UI_TUNABLES.diagramMaxSourceChars);
  const page = await openConversationStubSession(t, {
    width: 1400,
    height: 900,
    html: withWorkerProbe(stubWithSketch(oversized)),
  });
  if (page === null) return;
  try {
    const { cdp } = page;
    await pushSketchTurn(cdp);
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.turn-summary .ts-file.created .ts-main')", 3000), true);
    await cdp.click('.turn-summary .ts-file.created .ts-main');
    assert.equal(
      await waitUntil(cdp, "!!document.querySelector('.diagram-error')", 5000),
      true,
      '超长草图没有进入错误态',
    );
    const info = (await cdp.evaluate(`(function(){
      var e = document.querySelector('.diagram-error');
      return {
        text: e ? e.textContent : '',
        frame: !!document.querySelector('.diagram-frame'),
        workers: (window.__sketchWorkers || []).length,
      };
    })()`)) as { text: string; frame: boolean; workers: number };
    assert.ok(info.text.includes('草图源码超过渲染上限'), '超长草图错误文案缺失：' + info.text);
    assert.equal(info.frame, false);
    assert.equal(info.workers, 0, '超长草图应在创建 Worker 前被拒绝');

    await cdp.click('.diagram-error-actions button:nth-child(1)');
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.diagram-source')", 2000), true);
    const sourceLength = (await cdp.evaluate(
      "(function(){ var e=document.querySelector('.diagram-source'); return e ? e.textContent.length : 0; })()",
    )) as number;
    assert.equal(sourceLength, oversized.length, '查看源码不得被 40k 预览截断');
  } finally {
    await page.close();
  }
});

test('图型分块首次加载失败：错误可读、回收 Worker，重试后恢复出图', { timeout: 120_000 }, async (t) => {
  const chunk = flowchartChunkFile();
  let failuresRemaining = 1;
  const failRequest = (path: string): boolean => {
    if (failuresRemaining > 0 && path.endsWith('/' + chunk)) {
      failuresRemaining -= 1;
      return true;
    }
    return false;
  };
  const page = await openConversationStubSession(t, {
    width: 1400,
    height: 900,
    html: withWorkerProbe(stubWithSketch(MERMAID)),
    failRequest,
  });
  if (page === null) return;
  try {
    const { cdp } = page;
    await pushSketchTurn(cdp);
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.turn-summary .ts-file.created .ts-main')", 3000), true);
    await cdp.click('.turn-summary .ts-file.created .ts-main');
    assert.equal(
      await waitUntil(cdp, "!!document.querySelector('.diagram-error')", 15000),
      true,
      '分块加载失败没有进入错误态',
    );
    const failed = (await cdp.evaluate(`(function(){
      var e = document.querySelector('.diagram-error');
      return {
        text: e ? e.textContent : '',
        workers: (window.__sketchWorkers || []).length,
      };
    })()`)) as { text: string; workers: number };
    assert.ok(failed.text.includes('草图渲染组件加载失败'), '分块加载失败应映射为 load_failed：' + failed.text);
    assert.equal(failed.workers, 1, '首次渲染应只创建一个 Worker');
    assert.equal(failuresRemaining, 0, '测试没有真正拦截到 flowchart 分块请求');

    await cdp.click('.diagram-error-actions button:nth-child(2)');
    assert.equal(
      await waitUntil(cdp, "!!document.querySelector('.diagram-frame')", 15000),
      true,
      '重试后没有恢复出图',
    );
    const frame = await readFrame(cdp);
    assert.ok(frame.srcdoc.includes('<svg'));
    assert.ok(frame.srcdoc.includes('Data Ingress'));
    const workers = (await cdp.evaluate('(window.__sketchWorkers || []).length')) as number;
    assert.equal(workers, 2, '重试必须使用新的 Worker，绕开浏览器缓存的失败模块请求');
  } finally {
    await page.close();
  }
});

test('Worker 脚本首次加载失败：错误可读、重建后重试恢复', { timeout: 120_000 }, async (t) => {
  const workerFile = mermaidWorkerFile();
  let failuresRemaining = 1;
  const failRequest = (path: string): boolean => {
    if (failuresRemaining > 0 && path.endsWith('/' + workerFile)) {
      failuresRemaining -= 1;
      return true;
    }
    return false;
  };
  const page = await openConversationStubSession(t, {
    width: 1400,
    height: 900,
    html: withWorkerProbe(stubWithSketch(MERMAID)),
    failRequest,
  });
  if (page === null) return;
  try {
    const { cdp } = page;
    await pushSketchTurn(cdp);
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.turn-summary .ts-file.created .ts-main')", 3000), true);
    await cdp.click('.turn-summary .ts-file.created .ts-main');
    assert.equal(
      await waitUntil(cdp, "!!document.querySelector('.diagram-error')", 15000),
      true,
      'Worker 脚本加载失败没有进入错误态',
    );
    const failed = (await cdp.evaluate(`(function(){
      var e = document.querySelector('.diagram-error');
      return { text: e ? e.textContent : '', workers: (window.__sketchWorkers || []).length };
    })()`)) as { text: string; workers: number };
    assert.ok(failed.text.includes('草图渲染组件加载失败'), 'Worker 脚本加载失败应映射为 load_failed：' + failed.text);
    assert.equal(failed.workers, 1, '首次加载应只构造一个 Worker');
    assert.equal(failuresRemaining, 0, '测试没有真正拦截到 Worker 脚本请求');

    await cdp.click('.diagram-error-actions button:nth-child(2)');
    assert.equal(
      await waitUntil(cdp, "!!document.querySelector('.diagram-frame')", 15000),
      true,
      'Worker 脚本加载失败后重试没有恢复出图',
    );
    const frame = await readFrame(cdp);
    assert.ok(frame.srcdoc.includes('<svg'));
    assert.ok(frame.srcdoc.includes('Data Ingress'));
    const workers = (await cdp.evaluate('(window.__sketchWorkers || []).length')) as number;
    assert.equal(workers, 2, '重试必须重建 Worker 并重新请求脚本');
  } finally {
    await page.close();
  }
});

test('在途渲染取消：真实 Worker 被 terminate、加载态可见且新主题恢复出图', { timeout: 120_000 }, async (t) => {
  const chunk = flowchartChunkFile();
  let held = false;
  const gate = deferred();
  const holdRequest = (path: string): Promise<void> | undefined => {
    if (!held && path.endsWith('/' + chunk)) {
      held = true;
      return gate.promise;
    }
    return undefined;
  };
  const page = await openConversationStubSession(t, {
    width: 1400,
    height: 900,
    html: withWorkerProbe(stubWithSketch(MERMAID)),
    holdRequest,
  });
  if (page === null) return;
  try {
    const { cdp } = page;
    await pushSketchTurn(cdp);
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.turn-summary .ts-file.created .ts-main')", 3000), true);
    await cdp.click('.turn-summary .ts-file.created .ts-main');
    assert.equal(
      await waitUntil(
        cdp,
        "!!document.querySelector('.diagram-status[aria-busy=\"true\"]') && (window.__sketchWorkers || []).length > 0",
        5000,
      ),
      true,
      '延迟渲染期间应显示加载态并已创建 Worker',
    );
    assert.equal(await waitForNode(() => held, 5000), true, '夹具没有挂起 flowchart 分块请求');
    const before = (await cdp.evaluate(`(function(){
      return {
        loading: !!document.querySelector('.diagram-status'),
        frame: !!document.querySelector('.diagram-frame'),
      };
    })()`)) as { loading: boolean; frame: boolean };
    assert.equal(before.loading, true, '分块在途时应保持加载态');
    assert.equal(before.frame, false, '分块在途时不得提前显示旧图');

    await cdp.evaluate(
      "(function(){ document.documentElement.setAttribute('data-theme', 'light'); return true; })()",
    );
    assert.equal(
      await waitUntil(cdp, '(window.__sketchWorkerTerminations || 0) >= 1', 5000),
      true,
      '切换主题时旧 Worker 必须被真实终止',
    );
    gate.resolve();
    assert.equal(
      await waitUntil(cdp, "!!document.querySelector('.diagram-frame')", 15000),
      true,
      '取消旧渲染后新主题没有恢复出图',
    );
    const after = (await cdp.evaluate(`(function(){
      var f = document.querySelector('.diagram-frame');
      return {
        workers: (window.__sketchWorkers || []).length,
        terminations: window.__sketchWorkerTerminations || 0,
        svg: !!(f && (f.getAttribute('srcdoc') || '').includes('<svg')),
        srcdoc: f ? (f.getAttribute('srcdoc') || '') : '',
      };
    })()`)) as { workers: number; terminations: number; svg: boolean; srcdoc: string };
    assert.ok(after.terminations >= 1, '切换主题必须真实终止在途 Worker');
    assert.ok(after.workers >= 2, '在途取消后必须创建新 Worker 重渲染');
    assert.equal(after.svg, true, '新主题应恢复出图');
    assert.ok(after.srcdoc.includes(LIGHT.panel), '恢复出的图必须使用切换后的浅色主题');
  } finally {
    gate.resolve();
    await page.close();
  }
});

test('真实 Worker：sequence / state / class / er 四类图均可出图', { timeout: 180_000 }, async (t) => {
  const samples: ReadonlyArray<readonly [string, string, string]> = [
    ['sequence', 'sequenceDiagram\n  Alice->>Bob: Hello', 'Hello'],
    ['state', 'stateDiagram-v2\n  [*] --> Still\n  Still --> [*]', 'Still'],
    ['class', 'classDiagram\n  class Animal\n  Animal : +int age', 'Animal'],
    ['er', 'erDiagram\n  CUSTOMER ||--o{ ORDER : places', 'CUSTOMER'],
  ];
  for (const [name, source, expected] of samples) {
    const page = await openConversationStubSession(t, {
      width: 1400,
      height: 900,
      html: withWorkerProbe(stubWithSketch(source)),
    });
    if (page === null) return;
    try {
      const { cdp } = page;
      await pushSketchTurn(cdp);
      assert.equal(await waitUntil(cdp, "!!document.querySelector('.turn-summary .ts-file.created .ts-main')", 3000), true);
      await cdp.click('.turn-summary .ts-file.created .ts-main');
      assert.equal(
        await waitUntil(cdp, "!!document.querySelector('.diagram-frame')", 20000),
        true,
        `${name} 没有通过真实 Worker 出图`,
      );
      const frame = await readFrame(cdp);
      assert.ok(frame.srcdoc.includes('<svg'), `${name} 未返回 SVG`);
      assert.ok(frame.srcdoc.includes(expected), `${name} 缺少预期图元文本 ${expected}`);
      const workers = (await cdp.evaluate('window.__sketchWorkers || []')) as Array<{
        url: string;
        type: string;
      }>;
      assert.ok(
        workers.some((worker) => /MermaidWorker-.*\.js$/u.test(worker.url) && worker.type === 'module'),
        `${name} 渲染没有经过真实 ES module Worker`,
      );
    } finally {
      await page.close();
    }
  }
});

test('敌意 Mermaid 标签：经 Worker 与沙箱 iframe 后不发起外链探测、不执行脚本', { timeout: 120_000 }, async (t) => {
  const hostile = [
    'flowchart TD',
    "  A[\"<img src='/evil-probe.png'>\"] --> B[\"<script>window.top.__pwned=1</script>\"]",
  ].join('\n');
  let probeRequested = false;
  const failRequest = (path: string): boolean => {
    if (path.includes('evil-probe.png')) {
      probeRequested = true;
      return true;
    }
    return false;
  };
  const page = await openConversationStubSession(t, {
    width: 1400,
    height: 900,
    html: withWorkerProbe(stubWithSketch(hostile)),
    failRequest,
  });
  if (page === null) return;
  try {
    const { cdp } = page;
    await cdp.startDiagnostics();
    await pushSketchTurn(cdp, SKETCH_PATH, hostile);
    assert.equal(await waitUntil(cdp, "!!document.querySelector('.turn-summary .ts-file.created .ts-main')", 3000), true);
    await cdp.click('.turn-summary .ts-file.created .ts-main');
    assert.equal(
      await waitUntil(cdp, "!!document.querySelector('.diagram-frame')", 15000),
      true,
      '敌意标签样例没有完成渲染',
    );
    const frame = await readFrame(cdp);
    assert.ok(frame.srcdoc.includes('<svg'));
    assert.doesNotMatch(frame.srcdoc, /<img\b/iu, 'SVG 中不得保留可加载图片节点');
    assert.doesNotMatch(frame.srcdoc, /<script\b/iu, 'SVG 中不得保留脚本节点');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const pwned = (await cdp.evaluate('window.__pwned === undefined')) as boolean;
    assert.equal(pwned, true, '父页面不得被 iframe 脚本改写');
    assert.equal(probeRequested, false, '敌意标签不得产生任何探测请求');
    assert.equal(cdp.diagnostics().exceptions.length, 0, '安全渲染不应产生未捕获异常');
  } finally {
    await page.close();
  }
});

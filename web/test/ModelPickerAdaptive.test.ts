// 真机判据（adaptive-reasoning，2026-12-18「统一 4 档」口径）：
// 「模型与推理强度」弹窗的档位进度条对**任何模型**都渲染四段（弱/中/强/极强），
// 不再有"确证不支持 ⇒ 整条隐藏"的分支；越界档位在切换时钳到四档内并随同一次
// config.update 写回。与 node 单测分工：这里验证真 DOM 里的段数/标签与观感截图。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStubSession, stubHtmlCdp, type CdpSession } from './BrowserHarness.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ARCHIVE = join(HERE, '..', 'archive');

/**
 * 多模型目录 stub（2026-12-18 统一 4 档口径）：
 * 三个模型都给四档——其中 mock-chat 故意保留"旧实现会下发空档"的形状注释，
 * 验证新口径下任何模型都可直接调节，不再隐藏强度控件。
 */
const CATALOG = {
  providers: [],
  active: {
    id: 'mock',
    label: 'Mock 厂商',
    defaultModel: 'mock-e2e',
    model: 'mock-e2e',
    models: ['mock-e2e', 'mock-mini', 'mock-chat'],
    reasoningEffort: ['low', 'medium', 'high', 'xhigh'],
    effortsByModel: {
      'mock-e2e': ['low', 'medium', 'high', 'xhigh'],
      'mock-mini': ['low', 'medium', 'high', 'xhigh'],
      // 旧实现这里是 []（确证不接收 effort ⇒ 整条隐藏）；现在同样四档可调节。
      'mock-chat': ['low', 'medium', 'high', 'xhigh'],
    },
  },
};

/** stub 页：默认桩 + 目录覆盖 + config.get 强度覆盖（越界用例）+ config.update 记录 params。 */
function stubWithCatalog(reasoning = 'medium'): string {
  const base = stubHtmlCdp();
  const config = { modelAdapter: 'mock', model: 'mock-e2e', reasoning, approval: 'ask' };
  return base.replace(
      '<script>',
      `<script>window.__RPC_OVERRIDES__ = { 'model.catalog': ${JSON.stringify(CATALOG)}, 'config.get': ${JSON.stringify(config)} };</script><script>`,
  );
}

/** 打开「模型与推理强度」弹窗并等菜单出现（已在开态则直接复用——档位段点击不关弹窗）。 */
async function openPicker(cdp: CdpSession): Promise<void> {
  const already = await cdp.evaluate("!!document.querySelector('.mp-menu')");
  if (already === true) return;
  const clicked = await cdp.evaluate(`(function(){
    var t = document.querySelector('.mp');
    if (t === null) return false;
    t.click();
    return true;
  })()`);
  assert.strictEqual(clicked, true, '找不到模型触发器 .mp');
  assert.ok(await cdp.waitFor("!!document.querySelector('.mp-menu')", 3000), '弹窗未出现');
}

/** 读弹窗内进度条段（档位值/标签/当前态）。 */
function readLadder(cdp: CdpSession): Promise<{ values: string[]; current: string | null; hasLadder: boolean; sub: string | null }> {
  return cdp.evaluate(`(function(){
    var steps = [].slice.call(document.querySelectorAll('.mp-ladder .mp-step'));
    var cur = document.querySelector('.mp-step.current .mp-step-name');
    var trig = document.querySelector('.mp');
    return {
      values: steps.map(function(s){ return (s.querySelector('.mp-step-name') || {}).textContent || ''; }),
      current: cur === null ? null : cur.textContent,
      hasLadder: document.querySelector('.mp-ladder') !== null,
      sub: trig === null ? null : ((trig.querySelector('.mp-sub') || {}).textContent ?? null),
    };
  })()`) as Promise<{ values: string[]; current: string | null; hasLadder: boolean; sub: string | null }>;
}

/** 点弹窗里指定文本的模型行（点击即选并关闭弹窗）。 */
async function pickModel(cdp: CdpSession, model: string): Promise<void> {
  const picked = await cdp.evaluate(`(function(){
    var hit = [].slice.call(document.querySelectorAll('.mp-menu .mp-item')).filter(function(i){
      return (i.textContent || '').indexOf('${model}') >= 0;
    })[0];
    if (hit === undefined) return false;
    hit.click();
    return true;
  })()`);
  assert.strictEqual(picked, true, `找不到模型行 ${model}`);
}

test('真机：任何模型都渲染统一 4 档，不再隐藏强度', { timeout: 120_000 }, async (t) => {
  const page = await openStubSession(t, { width: 1440, height: 900, stub: '_adaptive-stub.html', html: stubWithCatalog() });
  if (page === null) return;
  try {
    const { cdp } = page;
    await openPicker(cdp);
    const first = await readLadder(cdp);
    assert.deepStrictEqual(first.values, ['弱', '中', '强', '极强']);
    assert.strictEqual(first.current, '中', 'stub config.get reasoning=medium');

    // 切到 mock-mini：仍是统一四档，合法值跨模型保留。
    await pickModel(cdp, 'mock-mini');
    await openPicker(cdp);
    const second = await readLadder(cdp);
    assert.deepStrictEqual(second.values, ['弱', '中', '强', '极强']);
    assert.strictEqual(second.current, '中', '合法档位跨模型保留');

    // 切到 mock-chat（旧实现是空档隐藏）：现在同样四档、进度条仍在、副文案仍在。
    await pickModel(cdp, 'mock-chat');
    await openPicker(cdp);
    const restored = await readLadder(cdp);
    assert.deepStrictEqual(restored.values, ['弱', '中', '强', '极强'], '任何模型都可直接调节');
    assert.strictEqual(restored.hasLadder, true, '强度控件不得整条消失');
    assert.strictEqual(restored.sub, '中', '触发按钮副文案与刻度同源');
  } finally {
    await page.close();
  }
});

test('真机：配置里的越界强度不占档位，只按四档渲染', { timeout: 120_000 }, async (t) => {
  const page = await openStubSession(t, { width: 1440, height: 900, stub: '_adaptive-stub.html', html: stubWithCatalog('max') });
  if (page === null) return;
  try {
    const { cdp } = page;
    await openPicker(cdp);
    const shown = await readLadder(cdp);
    // max 是厂商原始七档里的值，不属于统一四档：不得变成第 5 段，钳到极强。
    assert.deepStrictEqual(shown.values, ['弱', '中', '强', '极强']);
    assert.strictEqual(shown.current, '极强', '越界值显示钳到该模型的最强档');
    assert.strictEqual(shown.sub, '极强', '触发按钮副文案与刻度同源');
  } finally {
    await page.close();
  }
});

test('真机：配置里的越界强度（max）切换模型时钳到四档内并写回', { timeout: 120_000 }, async (t) => {
  const page = await openStubSession(t, { width: 1440, height: 900, stub: '_adaptive-stub.html', html: stubWithCatalog('max') });
  if (page === null) return;
  try {
    const { cdp } = page;
    await openPicker(cdp);
    const clamped = await readLadder(cdp);
    assert.strictEqual(clamped.current, '极强', '越界值钳到最近支持档（max → xhigh）');

    await pickModel(cdp, 'mock-mini');
    const updates = (await cdp.evaluate(
      "window.__RPC_CALLS__.filter(function(c){ return c.method === 'config.update'; }).map(function(c){ return c.params; })",
    )) as Record<string, unknown>[];
    const last = updates[updates.length - 1];
    assert.ok(last !== undefined, '没有 config.update 调用');
    assert.strictEqual(last['model'], 'mock-mini');
    assert.strictEqual(last['reasoning'], 'xhigh', '钳制结果必须写回配置');
  } finally {
    await page.close();
  }
});

for (const theme of ['light', 'dark'] as const) {
  test(`真机观感：${theme} 主题下四档进度条截图存档`, { timeout: 120_000 }, async (t) => {
    const page = await openStubSession(t, { width: 1440, height: 900, stub: '_adaptive-stub.html', html: stubWithCatalog() });
    if (page === null) return;
    try {
      const { cdp } = page;
      // 与 themeSchemes ③ 同口径：antd token 挂载时定型，先写偏好再重载。
      await cdp.evaluate(`(function(){
        localStorage.setItem('attestkern-theme', '${theme}');
        return true;
      })()`);
      await cdp.navigate((await cdp.evaluate('location.href')) as string);
      await cdp.waitFor("!!document.querySelector('.composer-input textarea')", 10000);
      await openPicker(cdp);
      const shot = (await cdp.send('Page.captureScreenshot', { format: 'png' })) as { data: string };
      if (!existsSync(ARCHIVE)) mkdirSync(ARCHIVE);
      writeFileSync(join(ARCHIVE, `adaptive-reasoning-${theme}.png`), Buffer.from(shot.data, 'base64'));
    } finally {
      await page.close();
    }
  });
}

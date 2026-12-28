// MermaidRenderer 单元判据：限长、缓存、串行、错误映射与安全配置；不加载真实 Mermaid/不依赖 DOM。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { SvgRenderOptions } from '@mermaid-js/mermaid-base';
import { DiagramThemeResolver } from '../src/ui/diagram/DiagramThemeResolver.ts';
import type { DiagramTokenReader } from '../src/ui/diagram/DiagramThemeResolver.ts';
import { MermaidRenderer } from '../src/ui/diagram/MermaidRenderer.ts';
import type { MermaidRendererOptions } from '../src/ui/diagram/MermaidRenderer.ts';
import type { MermaidLibrary, MermaidRenderApi } from '../src/ui/diagram/MermaidBundleLoader.ts';
import { contrastRatio } from '../src/ui/theme/Contrast.ts';
import { SCHEMES } from '../src/ui/theme/Palette.ts';

const OPTIONS: MermaidRendererOptions = { maxSourceChars: 100, cacheEntries: 2, cacheChars: 10000 };
const SOURCE = 'flowchart TD\n  A --> B';
const MIN_CONTRAST_RATIO = 4.5;

interface TokenFixture {
  readonly reader: DiagramTokenReader;
  setAccent(value: string): void;
}

/**
 * 构造可改主题 token 的测试夹具（值只需稳定唯一，不做颜色校验）。
 * @param accent 初始签名色值
 * @returns token reader 与修改方法
 */
function tokenFixture(accent = 'accent-a'): TokenFixture {
  const base: Record<string, string> = {
    '--panel': 'bg',
    '--panel-2': 'surface',
    '--text': 'text',
    '--dim': 'dim',
    '--border': 'line',
    '--accent': accent,
    '--ink-fg': 'ink',
    '--font-sans': 'sans-serif',
  };
  let currentAccent = accent;
  return {
    reader: {
      read: (name) => (name === '--accent' ? currentAccent : (base[name] ?? '')),
    },
    setAccent: (value) => {
      currentAccent = value;
    },
  };
}

/**
 * 构造假 Mermaid 库。
 * @param render 假渲染函数
 * @param onLoad 可选的 load 计数回调
 * @returns MermaidLibrary 假实现
 */
function fakeLibrary(
  render: MermaidRenderApi['render'],
  onLoad?: () => void,
): MermaidLibrary {
  return {
    load: () => {
      onLoad?.();
      return Promise.resolve({ render });
    },
  };
}

/**
 * 轮询等待微任务/短任务条件成立。
 * @param predicate 条件
 * @returns 条件成立后 resolve
 */
async function waitFor(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('waitFor timeout');
}

test('空源码：返回 empty 且不加载 Mermaid 库', async () => {
  let loaded = 0;
  const renderer = new MermaidRenderer(
    fakeLibrary(async () => ({ svg: '<svg/>' }), () => {
      loaded += 1;
    }),
    new DiagramThemeResolver(tokenFixture().reader),
    OPTIONS,
  );
  const result = await renderer.render({ source: '   ' });
  assert.deepEqual(result, { ok: false, reason: 'empty', detail: '' });
  assert.equal(loaded, 0);
});

test('超长源码：返回 too_large 且不调用渲染', async () => {
  let calls = 0;
  const renderer = new MermaidRenderer(
    fakeLibrary(async () => {
      calls += 1;
      return { svg: '<svg/>' };
    }),
    new DiagramThemeResolver(tokenFixture().reader),
    OPTIONS,
  );
  const result = await renderer.render({ source: 'a'.repeat(OPTIONS.maxSourceChars + 1) });
  assert.equal(result.ok, false);
  if (result.ok) throw new Error('unreachable');
  assert.equal(result.reason, 'too_large');
  assert.equal(result.detail, '');
  assert.equal(calls, 0);
});

test('成功渲染：返回 SVG 并传入安全配置与上限', async () => {
  let seen: SvgRenderOptions | undefined;
  const renderer = new MermaidRenderer(
    fakeLibrary(async (id, text, options) => {
      seen = options;
      return { svg: `<svg id="${id}">${text}</svg>` };
    }),
    new DiagramThemeResolver(tokenFixture().reader),
    OPTIONS,
  );
  const result = await renderer.render({ source: SOURCE });
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('unreachable');
  assert.match(result.svg, /^<svg id="attestkern-diagram-1">/u);
  assert.ok(result.svg.includes(SOURCE));
  const config = seen?.config;
  assert.ok(config);
  assert.equal(config.securityLevel, 'stricter');
  assert.equal(config.imageLabels, false);
  assert.equal(config.startOnLoad, false);
  assert.equal(config.suppressErrorRendering, true);
  assert.equal(config.theme, 'base');
  assert.equal(config.limits?.maxSourceLength, OPTIONS.maxSourceChars);
  const variables = config.themeVariables as Record<string, unknown> | undefined;
  assert.equal(variables?.['darkMode'], true, '暗色 token 必须让 Mermaid base 使用暗色派生规则');
  assert.equal(variables?.['signalColor'], 'accent-a', 'sequence signal 使用签名色');
  assert.equal(variables?.['sequenceNumberColor'], 'ink', 'autonumber 序号用签名色前景，保证对比度');
});

test('错误映射：SYNTAX / UNSUPPORTED_DIAGRAM / LIMIT 与短消息透传', async () => {
  const cases = [
    ['SYNTAX', 'render_failed'],
    ['UNSUPPORTED_DIAGRAM', 'unsupported_diagram'],
    ['LIMIT', 'too_large'],
  ] as const;
  for (const [code, expected] of cases) {
    const renderer = new MermaidRenderer(
      fakeLibrary(async () => {
        throw { code, shortMessage: `err-${code}` };
      }),
      new DiagramThemeResolver(tokenFixture().reader),
      OPTIONS,
    );
    const result = await renderer.render({ source: SOURCE });
    assert.equal(result.ok, false);
    if (result.ok) throw new Error('unreachable');
    assert.equal(result.reason, expected, code);
    assert.equal(result.detail, `err-${code}`);
  }
});

test('库加载失败：返回 load_failed，下次 render 可重试成功', async () => {
  let attempts = 0;
  const library: MermaidLibrary = {
    load: () => {
      attempts += 1;
      if (attempts === 1) return Promise.reject(new Error('chunk missing'));
      return Promise.resolve({ render: async () => ({ svg: '<svg/>' }) });
    },
  };
  const renderer = new MermaidRenderer(library, new DiagramThemeResolver(tokenFixture().reader), OPTIONS);
  const first = await renderer.render({ source: SOURCE });
  assert.equal(first.ok, false);
  if (first.ok) throw new Error('unreachable');
  assert.equal(first.reason, 'load_failed');
  assert.equal(first.detail, 'chunk missing');
  const second = await renderer.render({ source: SOURCE });
  assert.equal(second.ok, true);
  assert.equal(attempts, 2);
});

test('缓存：相同源码+主题命中；主题变化后重新渲染', async () => {
  let calls = 0;
  const tokens = tokenFixture();
  const renderer = new MermaidRenderer(
    fakeLibrary(async () => {
      calls += 1;
      return { svg: `<svg>${String(calls)}</svg>` };
    }),
    new DiagramThemeResolver(tokens.reader),
    OPTIONS,
  );
  const first = await renderer.render({ source: SOURCE });
  const second = await renderer.render({ source: SOURCE });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(calls, 1);
  tokens.setAccent('accent-b');
  const third = await renderer.render({ source: SOURCE });
  assert.equal(third.ok, true);
  assert.equal(calls, 2);
});

test('串行队列：并发 render 最大并发为 1，失败不阻断后续任务', async () => {
  let started = 0;
  let active = 0;
  let maxActive = 0;
  const releases: Array<() => void> = [];
  const render: MermaidRenderApi['render'] = (id, text) => {
    started += 1;
    active += 1;
    maxActive = Math.max(maxActive, active);
    return new Promise((resolve, reject) => {
      releases.push(() => {
        active -= 1;
        if (text.includes('FAIL')) reject(Object.assign(new Error('bad'), { code: 'SYNTAX', shortMessage: 'bad' }));
        else resolve({ svg: `<svg id="${id}"/>` });
      });
    });
  };
  const renderer = new MermaidRenderer(
    fakeLibrary(render),
    new DiagramThemeResolver(tokenFixture().reader),
    OPTIONS,
  );
  const first = renderer.render({ source: 'flowchart TD\n  A --> B' });
  const second = renderer.render({ source: 'flowchart TD\n  FAIL --> C' });
  const third = renderer.render({ source: 'flowchart TD\n  D --> E' });
  await waitFor(() => started === 1);
  assert.equal(releases.length, 1);
  releases.shift()?.();
  await waitFor(() => started === 2);
  releases.shift()?.();
  await waitFor(() => started === 3);
  releases.shift()?.();
  const [r1, r2, r3] = await Promise.all([first, second, third]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, false);
  assert.equal(r3.ok, true);
  assert.equal(maxActive, 1);
});

test('缓存有界：超过条数上限时淘汰最久未使用项', async () => {
  let calls = 0;
  const renderer = new MermaidRenderer(
    fakeLibrary(async () => {
      calls += 1;
      return { svg: `<svg>${String(calls)}</svg>` };
    }),
    new DiagramThemeResolver(tokenFixture().reader),
    { maxSourceChars: 100, cacheEntries: 1, cacheChars: 10000 },
  );
  await renderer.render({ source: 'flowchart TD\n  A --> B' });
  await renderer.render({ source: 'flowchart TD\n  C --> D' });
  await renderer.render({ source: 'flowchart TD\n  A --> B' });
  assert.equal(calls, 3, 'entries=1 时第二次不同源码应淘汰第一项，再次打开第一项需重新渲染');
});

test('取消：排队中的过期任务在开始前被跳过', async () => {
  let started = 0;
  const releases: Array<() => void> = [];
  const render: MermaidRenderApi['render'] = (id) => {
    started += 1;
    return new Promise((resolve) => {
      releases.push(() => resolve({ svg: `<svg id="${id}"/>` }));
    });
  };
  const renderer = new MermaidRenderer(
    fakeLibrary(render),
    new DiagramThemeResolver(tokenFixture().reader),
    OPTIONS,
  );
  const first = renderer.render({ source: 'flowchart TD\n  A --> B' });
  const controller = new AbortController();
  const second = renderer.render({ source: 'flowchart TD\n  C --> D', signal: controller.signal });
  await waitFor(() => started === 1);
  controller.abort();
  releases.shift()?.();
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, false);
  if (r2.ok) throw new Error('unreachable');
  assert.equal(r2.reason, 'cancelled');
  assert.equal(started, 1, '已取消的排队任务不应再调用 Mermaid');
});

test('取消：已派发的渲染收到 signal 取消，队列立即继续下一张图', async () => {
  let started = 0;
  const render: MermaidRenderApi['render'] = (id, _text, _options, signal) => {
    started += 1;
    if (started === 1) {
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('cancelled'), { code: 'CANCELLED' }));
        }, { once: true });
      });
    }
    return Promise.resolve({ svg: `<svg id="${id}"/>` });
  };
  const renderer = new MermaidRenderer(
    fakeLibrary(render),
    new DiagramThemeResolver(tokenFixture().reader),
    OPTIONS,
  );
  const controller = new AbortController();
  const first = renderer.render({ source: 'flowchart TD\n  A --> B', signal: controller.signal });
  const second = renderer.render({ source: 'flowchart TD\n  C --> D' });
  await waitFor(() => started === 1);
  controller.abort();
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.ok, false);
  if (r1.ok) throw new Error('unreachable');
  assert.equal(r1.reason, 'cancelled');
  assert.equal(r2.ok, true, '在途任务取消后队列必须继续处理下一张图');
  assert.equal(started, 2);
});

test('缓存真正 LRU：命中提升顺序，容量 2 时淘汰最久未使用项', async () => {
  const calls: string[] = [];
  const renderer = new MermaidRenderer(
    fakeLibrary(async (_id, text) => {
      calls.push(text);
      return { svg: `<svg>${text}</svg>` };
    }),
    new DiagramThemeResolver(tokenFixture().reader),
    OPTIONS,
  );
  const a = 'flowchart TD\n  A --> B';
  const b = 'flowchart TD\n  B --> C';
  const c = 'flowchart TD\n  C --> D';
  await renderer.render({ source: a });
  await renderer.render({ source: b });
  await renderer.render({ source: a });
  await renderer.render({ source: c });
  await renderer.render({ source: b });
  assert.deepEqual(calls, [a, b, c, b], 'A 命中后应仍在缓存；插入 C 后应淘汰 B，再次打开 B 必须重新渲染');
});

test('缓存字符预算：超大 SVG 不缓存，容量溢出时淘汰最久未使用项', async () => {
  const calls: string[] = [];
  const a = 'flowchart TD\n  A --> B';
  const b = 'flowchart TD\n  B --> C';
  const c = 'flowchart TD\n  C --> D';
  const svgs: Readonly<Record<string, string>> = {
    [a]: `<svg>${'a'.repeat(250)}</svg>`,
    [b]: `<svg>${'b'.repeat(20)}</svg>`,
    [c]: `<svg>${'c'.repeat(60)}</svg>`,
  };
  const renderer = new MermaidRenderer(
    fakeLibrary(async (_id, text) => {
      calls.push(text);
      return { svg: svgs[text] ?? '<svg/>' };
    }),
    new DiagramThemeResolver(tokenFixture().reader),
    { maxSourceChars: 100, cacheEntries: 10, cacheChars: 200 },
  );
  await renderer.render({ source: a });
  await renderer.render({ source: a });
  await renderer.render({ source: b });
  await renderer.render({ source: c });
  await renderer.render({ source: b });
  assert.deepEqual(
    calls,
    [a, a, b, c, b],
    'A 的 key+SVG 超过字符预算不应缓存；B+C 超出后应淘汰 B，再次打开 B 必须重新渲染',
  );
});

test('缓存字符预算：单次写入超出多项时一次性淘汰足够的最旧项', async () => {
  const calls: string[] = [];
  const sources = [
    'flowchart TD\n  A --> B',
    'flowchart TD\n  B --> C',
    'flowchart TD\n  C --> D',
    'flowchart TD\n  D --> E',
  ] as const;
  const small = `<svg>${'s'.repeat(20)}</svg>`;
  const large = `<svg>${'l'.repeat(200)}</svg>`;
  const renderer = new MermaidRenderer(
    fakeLibrary(async (_id, text) => {
      calls.push(text);
      return { svg: text === sources[3] ? large : small };
    }),
    new DiagramThemeResolver(tokenFixture().reader),
    { maxSourceChars: 100, cacheEntries: 10, cacheChars: 400 },
  );
  await renderer.render({ source: sources[0] });
  await renderer.render({ source: sources[1] });
  await renderer.render({ source: sources[2] });
  await renderer.render({ source: sources[3] });
  await renderer.render({ source: sources[1] });
  await renderer.render({ source: sources[2] });
  assert.deepEqual(
    calls,
    [sources[0], sources[1], sources[2], sources[3], sources[1], sources[2]],
    'large 写入后应淘汰最旧的两项；仅淘汰一项会让 sources[1] 仍命中，测试会失败',
  );
});

test('主题配色：六套方案 × 明暗的序号线/序号前景均达到 WCAG AA', () => {
  for (const [scheme, modes] of Object.entries(SCHEMES)) {
    for (const mode of ['dark', 'light'] as const) {
      const colors = modes[mode];
      const ratio = contrastRatio(colors.accent, colors.inkFg);
      assert.ok(ratio !== null, `${scheme}/${mode} 颜色非法`);
      assert.ok(
        ratio >= MIN_CONTRAST_RATIO,
        `${scheme}/${mode} sequence autonumber 对比度 ${String(ratio)} 低于 AA`,
      );
    }
  }
});

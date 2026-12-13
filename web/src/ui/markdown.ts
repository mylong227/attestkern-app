import { UI_TUNABLES } from '../config/RuntimeConfig.ts';
// 成熟依赖加持的 Markdown 渲染器（回复模式 / 会话模式核心展示层）。
//
// 设计取舍（回应「不要求无第三方依赖，善用成熟知识代替从零造轮子」）：
//   - 解析交给 markdown-it（成熟 Markdown 方案），
//     取代 format.ts 里手写、易踩坑的无第三方依赖解析器；
//   - 行内/块级数学交给 KaTeX（业界常用方案）；
//   - 代码高亮交给 highlight.js（业界常用 Shiki，这里用零构建步骤、
//     离线可用的 highlight.js，效果同级且更轻）。
//
// 安全：markdown-it 以 `html:false` 运行——用户原始 HTML 一律被转义，仅以下产出为受信任 HTML：
//   - KaTeX.renderToString 的结果（我们自己生成的数学排版）；
//   - highlight.js 的结果（先转义源码再包 span，绝不注入用户输入）。
//   => 整体不弱于原「零 innerHTML」安全姿态（用户内容仍不可注入）。
//
// ## 2026-10-17：从 UMD 全局改为 npm import（随 Vite 迁移一并完成）
//
// 迁移前这三个库以 UMD `<script>` 注入 `window.markdownit / window.katex / window.hljs`，
// 本文件再做运行时特性检测（缺任一即回落到 `format.ts` 的手写渲染器）。
// 现在改为**标准 npm import + Vite 打包**，`web/vendor/` 因此可以整体删除。
//
// 关于回落路径：`markdownLibsReady()` 仍保留，但打包后的依赖**不存在"加载失败"这种运行时态**
// （要么构建期就失败、要么一定在）。所以它现在恒为 true —— 手写实现
// （`format.ts` 的 `legacyRenderMarkdown`）按 `docs/DEPENDENCY_POLICY.md` 的
// 「既有手写实现保留为资产与回退路径」继续存在并有独立判据，只是生产路径不再会走到它。
//
// `katex` 与它的样式**不再静态 import**（2026-10-18，首屏体积优化）：
// KaTeX 是 266 KB min / 75 KB gzip，而数学公式在对话里是低频内容——静态引入等于让
// 每个用户都为"也许会用到的公式"付首屏解析代价。现在改成**首次遇到 `$…$` / `$$…$$` 时**
// 才 `import('katex')`（Vite 会拆成独立异步 chunk，含 CSS 与字体）。
//
// 公式在库到位前先渲染成**占位元素**（`<span class="md-math" data-tex="…">`，内容是转义后的
// TeX 源码，读起来像等宽文本），库到位后由 `upgradeMathInDocument()` 原地替换成排版结果。
// 这样：① 消息流不会被异步加载阻塞；② 无公式的会话永不下载 KaTeX；③ 渲染顺序不变。
// highlight.js 用 **core + 显式注册的语言子集**（2026-10-18 起，18 种）——
// **2026-11-21 批次六 B2 起 core/语言改为惰性动态 import**（见下方 ensureMarkdownLibs）：
// markdown-it + hljs + 18 语言此前静态打进入口块（index 实测 550KB 的大头之一）；
// renderMarkdown 已有 `markdownLibsReady()` 分支（legacy 手写实现回落），惰性化后
// 未就绪窗口内走 legacy、就绪后新渲染走 full——本地服务下 chunk 加载远快于首条
// 消息到达，混渲窗口接近于零。数学公式不受影响（KaTeX 占位+升级模式早已独立）。
//
//   · `lib/common` 是 36 种语言的打包入口，实测 **291 KB 原始 / 94 KB gzip**；
//     全量入口更大（+800 KB），而代理产出的代码其实集中在下面这 18 种里。
//   · 未注册的语言**不会报错**：`getLanguage()` 返回 undefined ⇒ 回落到 `highlightAuto()`
//     （自动识别只在已注册集合里挑，所以冷门语言会退化成"不精确但不坏"的着色）。
//   · 加一门语言的成本约 5–25 KB 原始（gzip 2–8 KB）：在 ensureMarkdownLibs 内加一行。
//     2026-10-18 刻意**没有**注册 csharp / kotlin / php / ruby：四门合计约 61 KB 原始，
//     而本仓产出的上下文里它们极少出现；需要时按上面加回即可（判据会随语言表同步）。
//   · 判据：`web/test/vendorAndTypeSource.test.ts` 断言"core + 注册表"，并检查关键语言在列。

/** 18 种语言的静态动态-import 装载器（Vite 静态可分析，逐语言独立 chunk）。 */
const HLJS_LANGUAGE_LOADERS: readonly { readonly name: string; readonly load: () => Promise<{ default: unknown }> }[] = [
  { name: 'bash', load: () => import('highlight.js/lib/languages/bash') },
  { name: 'c', load: () => import('highlight.js/lib/languages/c') },
  { name: 'cpp', load: () => import('highlight.js/lib/languages/cpp') },
  { name: 'css', load: () => import('highlight.js/lib/languages/css') },
  { name: 'diff', load: () => import('highlight.js/lib/languages/diff') },
  { name: 'go', load: () => import('highlight.js/lib/languages/go') },
  { name: 'ini', load: () => import('highlight.js/lib/languages/ini') },
  { name: 'java', load: () => import('highlight.js/lib/languages/java') },
  { name: 'javascript', load: () => import('highlight.js/lib/languages/javascript') },
  { name: 'json', load: () => import('highlight.js/lib/languages/json') },
  { name: 'markdown', load: () => import('highlight.js/lib/languages/markdown') },
  { name: 'python', load: () => import('highlight.js/lib/languages/python') },
  { name: 'rust', load: () => import('highlight.js/lib/languages/rust') },
  { name: 'shell', load: () => import('highlight.js/lib/languages/shell') },
  { name: 'sql', load: () => import('highlight.js/lib/languages/sql') },
  { name: 'typescript', load: () => import('highlight.js/lib/languages/typescript') },
  { name: 'xml', load: () => import('highlight.js/lib/languages/xml') },
  { name: 'yaml', load: () => import('highlight.js/lib/languages/yaml') },
];

/**
 * 惰性装载 markdown-it + highlight.js core + 18 语言并注册（2026-11-21 B2）。
 * 幂等：已装载直接返回。调用点 = AppController.mount（应用启动预热）；
 * 未就绪窗口内 renderMarkdown 走 legacy 回落（format.ts 分支已存在）。
 * @returns 装载完成（Vite 拆独立异步 chunk）
 */
export async function ensureMarkdownLibs(): Promise<void> {
  if (libs.markdownit !== undefined && libs.hljs !== undefined) return;
  const [markdownitMod, hljsMod, ...languages] = await Promise.all([
    import('markdown-it'),
    import('highlight.js/lib/core'),
    ...HLJS_LANGUAGE_LOADERS.map((loader) => loader.load()),
  ]);
  libs.markdownit = markdownitMod.default as unknown as MarkdownItFactory;
  const core = hljsMod.default;
  languages.forEach((lang, index) => {
    const name = HLJS_LANGUAGE_LOADERS[index]?.name ?? '';
    core.registerLanguage(name, lang.default as Parameters<typeof core.registerLanguage>[1]);
  });
  libs.hljs = core as unknown as HljsApi;
}

import * as React from 'react';
import { ClipboardCopier } from './models/ClipboardCopier.ts';
import { currentLocale, t } from './i18n/i18n.ts';

/** markdown-it 单条 token 的最小接口（避免引入 any / 第三方类型）。 */
interface MdToken {
  type: string;
  content: string;
  markup: string;
  info: string;
  block?: boolean;
  map?: number[];
  attrGet(name: string): string | null;
  attrSet(name: string, value: string): void;
}

/** markdown-it 行内状态的最小接口。 */
interface MdInlineState {
  src: string;
  pos: number;
  push(name: string, type: string, nesting: number): MdToken;
}

/** markdown-it 块状态的最小接口。 */
interface MdBlockState {
  src: string;
  bMarks: number[];
  eMarks: number[];
  tShift: number[];
  blkIndent: number;
  line: number;
  getLines(begin: number, end: number, indent: number, keepLastLF: boolean): string;
  push(name: string, type: string, nesting: number): MdToken;
}

/** markdown-it 渲染器 self 的最小接口（用于回退默认规则）。 */
interface MdSelf {
  renderToken(tokens: MdToken[], idx: number, options: unknown): string;
}

/** markdown-it 渲染规则签名（用于回退默认 fence 规则）。 */
type MdRenderRule = (
  tokens: MdToken[],
  idx: number,
  options: unknown,
  env: unknown,
  self: MdSelf,
) => string;

/** markdown-it 构造器与实例的最小接口（避免引入 any / 第三方类型）。 */
interface MarkdownItInstance {
  render(src: string): string;
  set(options: Record<string, unknown>): MarkdownItInstance;
  use(plugin: unknown, ...args: unknown[]): MarkdownItInstance;
  utils: { escapeHtml(s: string): string };
  inline: { ruler: { after(before: string, name: string, fn: unknown): void } };
  block: { ruler: { before(before: string, name: string, fn: unknown, opts?: unknown): void } };
  core: { ruler: { push(name: string, fn: (state: { tokens: MdToken[] }) => void): void } };
  renderer: { rules: Record<string, unknown> };
}

interface KatexApi {
  renderToString(tex: string, options?: Record<string, unknown>): string;
}

/** markdown-it 构造器签名（npm 包默认导出即工厂函数）。 */
type MarkdownItFactory = (options?: Record<string, unknown>) => MarkdownItInstance;

/** highlight.js 最小接口（本仓消费面：registerLanguage / getLanguage / highlight / highlightAuto）。 */
interface HljsApi {
  registerLanguage(name: string, fn: unknown): void;
  getLanguage(name: string): unknown;
  highlight(code: string, options: { language?: string; ignoreIllegals?: boolean }): { value: string };
  highlightAuto(code: string): { value: string };
}

/** 三个依赖的绑定（2026-11-21 B2 起由 ensureMarkdownLibs 惰性装载；KaTeX 见下方懒加载状态）。 */
const libs: {
  markdownit: MarkdownItFactory | undefined;
  hljs: HljsApi | undefined;
} = {
  markdownit: undefined,
  hljs: undefined,
};

/**
 * KaTeX 的懒加载状态（2026-10-18）：
 *   · `katexApi` 就位前，公式渲染成占位元素；
 *   · `katexLoading` 保证只发一次动态 import（流式渲染会反复经过同一条规则）；
 *   · 失败只记 debug（不抛）：公式退化成等宽源码，对话其余部分照常。
 */
let katexApi: KatexApi | undefined;
let katexLoading = false;

/** 触发 KaTeX 的异步加载（幂等）。 */
function requestKatex(): void {
  if (katexApi !== undefined || katexLoading) return;
  katexLoading = true;
  void Promise.all([import('katex'), import('katex/dist/katex.min.css')])
    .then(([mod]) => {
      katexApi = (mod.default ?? mod) as unknown as KatexApi;
      // 先前缓存的是占位 HTML（`<span class="md-math">`）；不清掉的话，虚拟滚动/切会话重挂
      // 命中缓存会再次注入占位，而 upgradeMathInDocument 只跑这一次——公式永久退回 TeX 源码。
      clearHtmlCache();
      upgradeMathInDocument();
    })
    .catch(() => {
      // 加载失败保持占位（源码可读），下次有公式时可以重试。
      katexLoading = false;
    });
}

/**
 * 把文档里所有公式占位替换成 KaTeX 排版结果（库到位后调用一次）。
 *
 * 为什么扫全文档而不是只扫新渲染的节点：占位可能在**多个容器**里（消息流、详情面板、
 * 折叠文档），而加载回调只有一个；统一扫一遍最简单，且占位数量通常是个位数。
 * @returns 无返回值。
 */
function upgradeMathInDocument(): void {
  if (katexApi === undefined || typeof document === 'undefined') return;
  const nodes = document.querySelectorAll<HTMLElement>('.md-math[data-display]');
  for (const node of nodes) {
    const tex = node.textContent ?? '';
    const display = node.getAttribute('data-display') === '1';
    try {
      const html = katexApi.renderToString(tex, { displayMode: display, throwOnError: false });
      if (display) {
        const block = node.closest('.md-math-block') ?? node;
        block.outerHTML = '<div class="md-math-block">' + html + '</div>';
      } else {
        node.outerHTML = html;
      }
    } catch {
      // 单条公式失败就保留占位文本（已转义，安全）。
    }
  }
}

/**
 * 三个成熟依赖是否全部就绪。
 *
 * KaTeX 自 2026-10-18 起是**懒加载**的，因此这里只要求「静态那两项」存在：
 * 数学渲染在库到位前走占位、到位后原地升级，主渲染管线不需要等它。
 * 保留这个函数是为了不动 `format.ts` 的调用形态。
 * @returns 恒 true（markdown-it / highlight.js 已随 bundle 就位）。
 */
export function markdownLibsReady(): boolean {
  return libs.markdownit !== undefined && libs.hljs !== undefined;
}

/**
 * 代码块「一键复制」的事件委托处理：挂在 md-content 容器上，点击命中
 * `.md-codeblock__copy` 按钮时，取出同块 `<pre><code>` 文本经 ClipboardCopier 写入剪贴板，
 * 并给按钮一个短暂的「已复制」反馈。命中其它元素则静默跳过（与文件链接点击委托互不干扰）。
 * @param e 冒泡到此容器的点击事件。
 */
/** 代码块复制按钮的待恢复定时器（按钮 → 定时器）：连点时撤旧定时器、原文只记首次。 */
const copyRevertTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/**
 * 代码块「一键复制」的事件委托处理：挂在 md-content 容器上，点击命中
 * `.md-codeblock__copy` 按钮时，取出同块 `<pre><code>` 文本经 ClipboardCopier 写入剪贴板，
 * 并给按钮一个短暂的「已复制」反馈。命中其它元素则静默跳过（与文件链接点击委托互不干扰）。
 * @param e 冒泡到此容器的点击事件。
 */
export function handleCodeblockCopyClick(e: MouseEvent): void {
  const target = e.target as HTMLElement | null;
  if (!target) return;
  const btn = target.closest('.md-codeblock__copy') as HTMLButtonElement | null;
  if (!btn) return;
  const block = btn.closest('.md-codeblock');
  const codeEl = block ? (block.querySelector('pre code') ?? block.querySelector('pre')) : null;
  const text = codeEl?.textContent ?? '';
  // 反馈必须与真实写入结果一致（2026-10-31 用户口径）：成功才 ✓，失败如实报
  // 「复制失败」——降级链路见 ClipboardCopier（Clipboard API → execCommand）。
  void ClipboardCopier.copy(text).then((ok) => {
    // 连点（1.4s 反馈窗口内再点）：先撤上一轮还没落地的恢复定时器；原文用 dataset
    // 只记首次——否则恢复值会把「已复制」当原文，按钮永远回不到「复制」。
    const pending = copyRevertTimers.get(btn);
    if (pending !== undefined) clearTimeout(pending);
    if (btn.dataset.copyLabel === undefined) {
      btn.dataset.copyLabel = btn.textContent ?? t('复制');
    }
    btn.classList.remove('md-codeblock__copy--done', 'md-codeblock__copy--fail');
    btn.textContent = ok ? '✓ ' + t('已复制') : t('复制失败');
    btn.classList.add(ok ? 'md-codeblock__copy--done' : 'md-codeblock__copy--fail');
    copyRevertTimers.set(
      btn,
      setTimeout(() => {
        btn.textContent = btn.dataset.copyLabel ?? t('复制');
        delete btn.dataset.copyLabel;
        btn.classList.remove('md-codeblock__copy--done', 'md-codeblock__copy--fail');
        copyRevertTimers.delete(btn);
      }, 1400),
    );
  });
}

/** 模块级单例缓存：首次用到时才构造（配置一次、渲染多次）。 */
let mdCache: MarkdownItInstance | null = null;

/**
 * `src → HTML` 有界 LRU（2026-10-25）。
 *
 * 为什么需要：历史上卡并不是原始 Markdown 没缓存，而是**同一条消息被反复渲染**——父组件每次
 * 流式刷新/滚动重渲染都会重新解析全文（markdown-it 3.7–6.1 ms/次，20k 字回复累计可达秒级）。
 * 这里缓存「已渲染 HTML」而不是 React 元素：元素每次新建很便宜，HTML 字符串才是解析产物。
 *
 * 上限：64 条 / 8M 字符；只缓存 ≤64KB 的文本（更大的渲染本来就低频，避免缓存常驻）。
 */
const HTML_CACHE_MAX_ENTRIES = UI_TUNABLES.markdownCacheEntries;
const HTML_CACHE_MAX_CHARS = UI_TUNABLES.markdownCacheChars;
const HTML_CACHE_MAX_TEXT = UI_TUNABLES.markdownCacheTextChars;
const htmlCache = new Map<string, string>();
let htmlCacheChars = 0;

/** hljs 高亮结果缓存：键 = lang + '\u0000' + 代码原文（流式期闭合围栏内容不可变，见 highlight 实现）。 */
const HIGHLIGHT_CACHE_MAX = UI_TUNABLES.highlightCacheEntries;
const highlightCache = new Map<string, string>();

/**
 * 缓存键 = 语言 + 源码。
 *
 * 代码块工具条里的 `t('复制')` 在首次渲染时就固化进 HTML；只以源码为键会让切换语言后
 * 已渲染的按钮停留在旧语言。语言进入键后自然分流（旧语言的条目由 LRU 淘汰）。
 * @param text Markdown 源码
 * @returns 缓存键
 */
function htmlCacheKey(text: string): string {
  return `${currentLocale()}\u0000${text}`;
}

/**
 * 清空 HTML 缓存（KaTeX 就绪 / 语言切换等会使已渲染结果失效的事件）。
 * @returns 无返回值
 */
function clearHtmlCache(): void {
  htmlCache.clear();
  htmlCacheChars = 0;
}

/**
 * 读缓存（命中刷新 LRU 顺序）。
 * @param text Markdown 源码。
 * @returns 命中的 HTML；未命中 undefined。
 */
function readHtmlCache(text: string): string | undefined {
  const key = htmlCacheKey(text);
  const hit = htmlCache.get(key);
  if (hit === undefined) return undefined;
  htmlCache.delete(key);
  htmlCache.set(key, hit);
  return hit;
}

/**
 * 写缓存（有界；超限淘汰最旧）。
 * @param key Markdown 源码。
 * @param html 渲染结果。
 * @returns 无返回值。
 */
function writeHtmlCache(text: string, html: string): void {
  const key = htmlCacheKey(text);
  if (key.length > HTML_CACHE_MAX_TEXT) return;
  if (htmlCache.has(key)) return;
  htmlCache.set(key, html);
  htmlCacheChars += key.length + html.length;
  while (
    htmlCache.size > HTML_CACHE_MAX_ENTRIES ||
    htmlCacheChars > HTML_CACHE_MAX_CHARS
  ) {
    const oldest = htmlCache.keys().next();
    if (oldest.done === true) break;
    const value = htmlCache.get(oldest.value) ?? '';
    htmlCacheChars -= oldest.value.length + value.length;
    htmlCache.delete(oldest.value);
  }
}

/**
 * 构造并缓存配置好的 markdown-it 实例（含数学插件与代码高亮）。
 *
 * 插件安装按域拆五个 install 函数（2026-10-31，原 getMd 186 行贴函数上限）：
 * 数学解析 / 数学渲染 / 链接分流 / 表格类名 / 代码块工具条——本函数只做装配与缓存。
 */
function getMd(): MarkdownItInstance {
  if (mdCache !== null) return mdCache;
  // 调用前置条件：markdownLibsReady() 为真（markdownRender 分支保证）——未就绪到不了这里。
  const markdownitFactory = libs.markdownit;
  const hljsApi = libs.hljs;
  if (markdownitFactory === undefined || hljsApi === undefined) {
    throw new Error('markdown libs not ready');
  }
  const md = markdownitFactory();

  // 代码高亮：优先按语言高亮，未知语言走自动识别。输出受信任（hljs 先转义后加色）。
  md.set({
    highlight: (str: string, lang: string): string => {
      // 高亮结果缓存（2026-11-17 性能批次）：流式会话的 markdown 渲染以 ~80ms 节流频率重跑整段
      // 已闭合前缀，而**已闭合围栏的代码内容不可变**——hljs 高亮是管线里最贵的一步，按
      // (lang, code) 内容缓存后重复渲染直接命中，结构解析照旧（零正确性风险）。
      const cacheKey = lang + '\u0000' + str;
      const hit = highlightCache.get(cacheKey);
      if (hit !== undefined) return hit;
      const esc = (s: string): string => md.utils.escapeHtml(s);
      let out: string;
      try {
        if (lang && hljsApi.getLanguage(lang)) {
          out = '<pre class="hljs"><code>' + hljsApi.highlight(str, { language: lang, ignoreIllegals: true }).value + '</code></pre>';
        } else {
          out = '<pre class="hljs"><code>' + hljsApi.highlightAuto(str).value + '</code></pre>';
        }
      } catch {
        out = '<pre class="hljs"><code>' + esc(str) + '</code></pre>';
      }
      if (highlightCache.size >= HIGHLIGHT_CACHE_MAX) highlightCache.clear();
      highlightCache.set(cacheKey, out);
      return out;
    },
  });

  installMathParsers(md);
  installMathRenderers(md);
  installLinkRouting(md);
  installTableClass(md);
  installFenceToolbar(md);

  mdCache = md;
  return md;
}
/** 行内数学（$...$，避免与货币误匹配）与块级数学（$$...$$）的解析规则。 */
function installMathParsers(md: MarkdownItInstance): void {
  // ---- 行内数学：$...$（避免与货币 $5 / 5$ 误匹配） ----
  md.inline.ruler.after(
    'escape',
    'math_inline',
    (state: MdInlineState, silent: boolean): boolean => {
      const src = state.src;
      const start = state.pos;
      if (src[start] !== '$') return false;
      const prevChar = start > 0 ? (src[start - 1] ?? '') : ' ';
      if (/\d/.test(prevChar)) return false;
      const end = src.indexOf('$', start + 1);
      if (end === -1) return false;
      const nextChar = src[end + 1] ?? '';
      if (/\d/.test(nextChar)) return false;
      const content = src.slice(start + 1, end);
      if (content.length === 0) return false;
      if (!silent) {
        const token = state.push('math_inline', 'math', 0);
        token.content = content;
        token.markup = '$';
      }
      state.pos = end + 1;
      return true;
    },
  );

  // ---- 块级数学：$$...$$ 独立成块 ----
  md.block.ruler.before(
    'fence',
    'math_block',
    (state: MdBlockState, begLine: number, endLine: number, silent: boolean): boolean => {
      const src = state.src;
      const pos = (state.bMarks[begLine] ?? 0) + (state.tShift[begLine] ?? 0);
      const max = state.eMarks[begLine] ?? 0;
      if (pos + 1 > max || src.slice(pos, pos + 2) !== '$$') return false;
      let found = false;
      let last = begLine;
      for (let i = begLine + 1; i < endLine; i++) {
        const p = (state.bMarks[i] ?? 0) + (state.tShift[i] ?? 0);
        if (src.slice(p, p + 2) === '$$') {
          found = true;
          last = i;
          break;
        }
      }
      if (!found) return false;
      if (!silent) {
        const content = state.getLines(begLine + 1, last, state.blkIndent, false);
        const token = state.push('math_block', 'math', 0);
        token.block = true;
        token.content = content;
        token.map = [begLine, last + 1];
        token.markup = '$$';
      }
      state.line = last + 1;
      return true;
    },
    { alt: [] } as unknown,
  );



}

/** 数学渲染：KaTeX 懒加载，未就绪时占位并触发一次异步加载。 */
function installMathRenderers(md: MarkdownItInstance): void {
  // ---- 渲染：数学交 KaTeX（懒加载；库未到位时先出占位，到位后原地升级） ----
  /** 数学统一入口：库就绪 ⇒ 直接排版；未就绪 ⇒ 占位 + 触发一次异步加载。 */
  const renderMath = (tex: string, display: boolean): string => {
    if (katexApi === undefined) {
      requestKatex();
      const body = md.utils.escapeHtml(tex);
      const span = '<span class="md-math" data-display="' + (display ? '1' : '0') + '">' + body + '</span>';
      return display ? '<div class="md-math-block">' + span + '</div>' : span;
    }
    try {
      const html = katexApi.renderToString(tex, { displayMode: display, throwOnError: false });
      return display ? '<div class="md-math-block">' + html + '</div>' : html;
    } catch {
      return display ? '<pre>' + md.utils.escapeHtml(tex) + '</pre>' : md.utils.escapeHtml(tex);
    }
  };
  md.renderer.rules.math_inline = (tokens: MdToken[], idx: number): string => {
    const token = tokens[idx];
    if (!token) return '';
    return renderMath(token.content, false);
  };
  md.renderer.rules.math_block = (tokens: MdToken[], idx: number): string => {
    const token = tokens[idx];
    if (!token) return '';
    return renderMath(token.content, true);
  };


}

/** 链接按「文件路径 / 外链」分流（保留右侧面板开文件体验）。 */
function installLinkRouting(md: MarkdownItInstance): void {
  // ---- 链接按「文件路径 / 外链」分流（保留右侧面板开文件体验） ----
  const defaultLinkOpen = (md.renderer.rules.link_open ??
    ((tokens: MdToken[], idx: number, opts: unknown, _env: unknown, self: MdSelf): string =>
      self.renderToken(tokens, idx, opts))) as (
    tokens: MdToken[],
    idx: number,
    opts: unknown,
    env: unknown,
    self: MdSelf,
  ) => string;

  md.renderer.rules.link_open = (
    tokens: MdToken[],
    idx: number,
    opts: unknown,
    env: unknown,
    self: MdSelf,
  ): string => {
    const token = tokens[idx];
    if (!token) return '';
    const href = token.attrGet('href') ?? '';
    const isExternal = /^https?:\/\//i.test(href);
    const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(href);
    const isFilePath = !hasScheme || /^file:/i.test(href);
    if (isFilePath && !isExternal) {
      // 去掉 file:// 前缀，挂 data-file-path，由 AssistantCard 的点击委托拦截并在右侧面板打开。
      token.attrSet('data-file-path', href.replace(/^file:\/\//i, ''));
    }
    if (isExternal) {
      token.attrSet('target', '_blank');
      token.attrSet('rel', 'noopener noreferrer');
    }
    return defaultLinkOpen(tokens, idx, opts, env, self);
  };


}

/** 表格补 .md-table 类名（用 core 规则，table_open 不经自定义 renderer 也生效）。 */
function installTableClass(md: MarkdownItInstance): void {
  // ---- 表格：markdown-it 默认输出裸 <table>，补上 .md-table 才能吃到设计系统
  //      （边框 / 圆角 / 表头底 / 行距）；否则表格在暗色主题里只是一片无边界文本。
  //      用 core 规则而不是 renderer 规则：table_open 不经过自定义 renderer 时也能生效。
  md.core.ruler.push('table_class', (state) => {
    for (const token of state.tokens) {
      if (token.type === 'table_open') token.attrSet('class', 'md-table');
    }
  });


}

/** 代码块包工具条：语言标签 + 一键复制。 */
function installFenceToolbar(md: MarkdownItInstance): void {
  // ---- 代码块包工具条：语言标签 + 一键复制 ----
  const defaultFence = (md.renderer.rules.fence ??
    ((tokens: MdToken[], idx: number, opts: unknown, _env: unknown, self: MdSelf): string =>
      self.renderToken(tokens, idx, opts))) as MdRenderRule;

  md.renderer.rules.fence = (
    tokens: MdToken[],
    idx: number,
    opts: unknown,
    env: unknown,
    self: MdSelf,
  ): string => {
    const token = tokens[idx];
    if (!token) return '';
    const info = (token.info ?? '').trim();
    const langName = info.split(/\s+/u)[0] ?? '';
    // 语言名来自围栏信息串，属用户输入——防注入先转义；未标注语言统一显示 text。
    const langLabel = langName ? md.utils.escapeHtml(langName) : 'text';
    const inner = defaultFence(tokens, idx, opts, env, self);
    return (
      '<div class="md-codeblock">' +
      '<div class="md-codeblock__bar">' +
      '<span class="md-codeblock__lang">' + langLabel + '</span>' +
      '<button type="button" class="md-codeblock__copy">' + t('复制') + '</button>' +
      '</div>' +
      inner +
      '</div>'
    );
  };
}


/**
 * 用成熟依赖管线渲染 Markdown 为受信任 HTML 并包进一个 React 容器。
 * 仅在 `markdownLibsReady()` 为真时调用；否则由 format.ts 回落到手写实现。
 * @param src Markdown 源码。
 * @returns 渲染结果元素（md-content 容器，内部用 dangerouslySetInnerHTML 注入受信任 HTML）。
 */
export function markdownRender(src: string): ReactElement {
  const text = src ?? '';
  if (text.trim() === '') {
    return React.createElement('div', {
      className: 'md-content md-empty',
      spellCheck: 'false',
      onClick: handleCodeblockCopyClick,
    });
  }
  // 剥掉 markdown-it 的**块终止符**：其 render() 给每个块（含整篇末尾）都补一个 `\n`。
  // 末尾那个 `\n` 在 DOM 里是一个真实文本节点，会进容器的 textContent —— 使「渲染出的文本」
  // 比原文多一个换行（文本选中、复制、无障碍朗读都会带上），与「textContent == 原文」这一契约
  // 不符（两条独立 e2e：D3 dump-DOM 与 E1 CDP，都是按该契约写的严格断言）。
  // 只剥**末尾一个字符**，块内换行（如 fenced code 的源码）一概不受影响。
  const cached = readHtmlCache(text);
  const html =
    cached ??
    getMd()
      .render(text)
      .replace(/\n$/, '');
  if (cached === undefined) writeHtmlCache(text, html);
  return React.createElement('div', {
    className: 'md-content',
    spellCheck: 'false',
    dangerouslySetInnerHTML: { __html: html },
    onClick: handleCodeblockCopyClick,
  });
}

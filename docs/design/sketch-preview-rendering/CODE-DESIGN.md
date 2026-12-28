# 草图渲染实现级代码设计（CODE-DESIGN）

> 日期：2026-12-28（Asia/Shanghai） · 状态：**已按本文实现（P0）；验证记录见 [IMPLEMENTATION.md](IMPLEMENTATION.md)**
> 前置文档：[需求与详细设计](DESIGN.md)
> 范围：P0（`.mmd` Mermaid 草图在右栏出图）；P1 的代码接入点见 §8。
> 本文是实现时的权威代码设计：接口、类字段/方法、算法、错误码、测试与逐文件改动点。
> 与 DESIGN.md 有冲突时，以本文为准（尤其是 Mermaid 版本与安全配置）。
> 实施偏差（以实际代码与 [IMPLEMENTATION.md](IMPLEMENTATION.md) 为准）：
> 1. `StyleTokenReader` 按仓内 NamingConvention 拆到独立文件 `StyleTokenReader.ts`；
> 2. Mermaid 解析/布局/SVG 生成在专用 Web Worker（`MermaidWorker.ts`）中执行，主线程通过 `MermaidWorkerLibrary.ts` 收发结构化消息；`DiagramRuntime.ts` 注入 `MermaidWorkerLibrary`，两份 Vite 配置启用 `worker.format: 'es'`；
> 3. 渲染输入增加 `signal?: AbortSignal`：排队中的过期任务直接返回 `cancelled`；已派发任务取消时终止在途 Worker 并以 `CANCELLED` 结束，队列立即继续。图型 chunk 加载失败被打标记并映射为 `load_failed`，主线程回收 Worker 使重试重新请求模块；Worker 运行/传输失败同样重建设施；
> 4. `FileLanguageMap.ts` 是扩展名→语言唯一映射，`Highlight.langOf` 与 `FileKindClassifier` 共用；文件路径不按 URL 剥离 `#`/`?`；`FileView` 增加 `isBinary` 与 `truncated`；截断文件显示专用错误态并跳过渲染；
> 5. 本文 §3.6–§3.9 的代码块保留初版适配器形态（未含 Worker 与取消），实际实现以仓库代码和 IMPLEMENTATION 为准。
> 6. `DiagramTheme` 记录 `mode`，`buildConfig` 透传 `themeVariables.darkMode`，修正深色主题下 ER 行底使用浅色派生的问题；产物卡 `.txt` 草图标签为“文本草图”。

---

## 0. 实现基线（先看结论）

### 0.1 功能基线

- 内核 `sketch_write` 已把 Mermaid 源文本写入 `.attestkern/sketches/*.mmd`，回执正确；P0 不改内核、不改后端 RPC、不改模型提示词。
- `workspace.readFs` 能读回 `.mmd` 文本（NUL 检测判非二进制）；`FileController.openFile` 已能构造 `FileView`。
- 当前前端只有 code / markdown / plain 三条预览分支，`FileTab.renderBody` 把 `.mmd` 落入 `<pre>`；`web/package.json` 无 Mermaid。
- 因此 P0 的实现面集中在 `web/`，外加配置单一来源（contracts + 两侧 RuntimeConfig）。

### 0.2 依赖与 API 核对（2026-12-28 实测 npm 元数据）

Mermaid 13.x 已采用模块化架构：

- `mermaid` 整包会带入所有 first-party 图型（约 30 个图型包，unpacked 约 16.7 MB），不适合本项目。
- `@mermaid-js/mermaid-base`：只含 API/核心，无图型包（推荐直接安装它，避免安装整包 `mermaid`）。
- 图型包按需安装，例如 `@mermaid-js/diagram-flowchart`、`@mermaid-js/diagram-sequence`、`@mermaid-js/diagram-state`、`@mermaid-js/diagram-class`、`@mermaid-js/diagram-er`。
- `registerPlugins([{ id, loader }])` 支持懒加载；每个图型包由 bundler 拆成独立异步 chunk，首次渲染该图型才加载。
- `render(id, text, options)` **不依赖浏览器 DOM**（可在浏览器、Web Worker、Node 中渲染），返回 `{ svg, diagramType, width, height, warnings }`；**不再需要 Mermaid v11 式的临时 DOM 节点清理**。
- `render` 的 `options.config` 可以按次传入 `InitializeConfig`（包含 v13 的 `limits`），无需每张图调用全局 `initialize`。
- 安全配置：`securityLevel: 'stricter'`（只允许相对链接与 raster `data:image/*`；拒绝 `http:`/`https:` 外链）、`imageLabels: false`、`suppressErrorRendering: true`。
- 内置资源上限 `limits`：`maxSourceLength`、`maxEdges`、`maxNodes`、`maxDepth`、`maxOutputLength`、`maxLayoutWork`。默认值：`maxSourceLength=50000`、`maxEdges=5000`、`maxNodes=10000`、`maxDepth=100`、`maxOutputLength=4000000`、`maxLayoutWork=1500000`。本设计只把 `maxSourceLength` 接到产品配置，其余保留 Mermaid 默认安全上限（C 类安全常量，不交给运营配置）。
- 错误类型 `MermaidError` 有 `code: 'SYNTAX' | 'SEMANTIC' | 'UNSUPPORTED_DIAGRAM' | 'UNSUPPORTED_FORMAT' | 'NOT_LOADED' | 'LIMIT' | 'INTERNAL'` 与单行摘要 `shortMessage`；用于错误码映射，不把多行源码片段直接塞进 UI。
- 图型插件 id（实测）：`flowchart`、`sequence`、`state`、`class`、`er`。未注册的图型会被检测到并拒绝为 `UNSUPPORTED_DIAGRAM`，由 UI 显示错误卡 + 查看源码。

**版本策略**：安装时锁定经审计的精确版本（package.json 用精确版本/由 lockfile 固定），以安装当日的 13.x 为准；如果只能使用 v12，则新增一个 v12 适配器实现同一 `MermaidRenderApi`/`MermaidLibrary` 接口，上层组件、缓存、错误码与测试不变。

### 0.3 实施前构建门禁的既有事实（历史快照，最终已按实测更新预算）

2026-12-28 运行 `node scripts/CheckWebBundleBudget.ts`（针对现有 `web/dist`，未加入 Mermaid）实测：

```text
entry: 443.7 KB raw / 133.0 KB gzip
FAIL entryRawBytes: 443.7 KB (454356 bytes) / limit 429.7 KB (440000 bytes)
其余 initial/total/largest 及 growth 指标 PASS
```

即：**实施前工作树的 entry raw 预算已经因既有代码超出 14356 bytes**。这不是 Mermaid 引入造成的，但会阻塞“加完 Mermaid 后全绿”的验收。实施时：

1. 先记录并交由基线负责人决定如何消除既有 entry 超限（或按仓库流程更新预算，写清是既有负债）；
2. 本次实现必须把自己的**入口增量**压到最小：`DiagramPane` 及适配器代码静态进入入口（不走 `React.lazy`，避免组件 chunk 加载失败打穿面板错误边界，详见 §3.3）；Mermaid base、各图型包只允许动态 import；新增的英文词条和分类器改动不可避免但体量很小；
3. 验收报告中分开列出“既有超限”和“本需求新增 chunk/gzip/entry 增量”，不得用整体 PASS 掩盖既有失败。

---

## 1. 模块结构与依赖方向

```text
FileTab.tsx（入口静态）
  ├─ FileKindClassifier（静态，纯模型）
  ├─ Highlight.langOf（静态，纯模型）
  └─ DiagramPane.tsx（静态导入，可在局部错误边界设计后再考虑懒加载）
        ├─ diagram.css（随组件进入初始 CSS；不放入 web/styles）
              ├─ DiagramDocument.ts（纯静态，CSP/srcDoc）
              ├─ DiagramRuntime.ts（组合根，惰性单例）
              │     ├─ DiagramThemeResolver.ts + StyleTokenReader.ts
              │     ├─ MermaidWorkerLibrary.ts
              │     │     └─ new Worker(MermaidWorker.ts)（ES module）
              │     │           └─ MermaidBundleLoader.ts
              │     │                 ├─ dynamic import('@mermaid-js/mermaid-base')
              │     │                 └─ registerPlugins(lazy loaders) → dynamic import('@mermaid-js/diagram-*')
              │     └─ MermaidRenderer.ts（主题/缓存/串行队列/取消，不含 Mermaid 实现）
              └─ MermaidRenderer 接口（测试可注入 fake）

TurnSummaryCard.tsx（入口静态）
  └─ FileKindClassifier（同一判定口径，不复制扩展名列表）
```

硬不变量：

- `@mermaid-js/*` 只能出现在 `MermaidBundleLoader.ts` 的 `import()` 表达式中（以及 `import type`）；任何其他文件不得静态/动态 import Mermaid。
- `DiagramPane.tsx` 只被 `FileTab.tsx` 静态 import（以及测试直接 import）；Mermaid 的实现代码只能经 `MermaidBundleLoader.ts` 的动态 `import()` 进入，不得被任何入口静态引入。
- `MermaidRenderer` 不依赖 React/DOM；`DiagramThemeResolver` 是唯一接触 `document`/`getComputedStyle` 的主题读取点（`StyleTokenReader`）；`DiagramDocument` 是唯一拼接 CSP/HTML 的点。
- `FileKindClassifier` 是唯一的预览类型判定；`FileTab`、`TurnSummaryCard` 都调用它。

---

## 2. 文件与导出契约

| 文件 | 状态 | 导出（主要） | 说明 |
|---|---|---|---|
| `web/src/ui/models/FileKindClassifier.ts` | 改 | `FilePreviewKind`、`FileKindClassifier.previewKindOf/isMermaid/isSvg/isRasterImage` | 保留旧 API |
| `web/src/ui/models/FileLanguageMap.ts` | 新（CR 后） | `languageOfPath` | 扩展名→语言唯一映射，供 Highlight 与分类器共用 |
| `web/src/ui/Highlight.ts` | 改 | 无新增导出 | `LANG_CLASS` 补 `.mmd`、`.svg` |
| `web/src/ui/components/tabs/FileTab.tsx` | 改 | 原 `FileTab` | 静态导入 `DiagramPane`；接 `previewKindOf` |
| `web/src/ui/components/sketch/DiagramPane.tsx` | 新 | `DiagramPaneProps`、`DiagramPane` | 预览/源码/错误/主题 |
| `web/src/ui/components/sketch/diagram.css` | 新 | — | 组件级 CSS（随静态组件进入初始 CSS；不放入 `web/styles`，避免全局样式表门禁扩张） |
| `web/src/ui/diagram/DiagramThemeResolver.ts` | 新 | `DiagramTheme`、`DiagramTokenReader`、`DiagramThemeResolver` | 从 CSS token 解析主题 |
| `web/src/ui/diagram/StyleTokenReader.ts` | 新 | `StyleTokenReader` | 生产 CSS token 读取实现 |
| `web/src/ui/diagram/DiagramDocument.ts` | 新 | `DiagramDocument.forSvg()` | 唯一 CSP/样式模板 |
| `web/src/ui/diagram/MermaidBundleLoader.ts` | 新 | `MermaidRenderApi`、`MermaidLibrary`、`MermaidBundleLoader` | Worker 内动态加载 base + 登记懒加载图型 |
| `web/src/ui/diagram/MermaidWorker.ts` | 新（CR 后） | 无导出 | Worker 入口：接收源码+配置，调用 Mermaid 并回传 SVG/错误 |
| `web/src/ui/diagram/MermaidWorkerLibrary.ts` | 新（CR 后） | `MermaidWorkerLibrary` | 主线程 Worker 客户端，实现 `MermaidLibrary` |
| `web/src/ui/diagram/MermaidWorkerProtocol.ts` | 新（CR 后） | 请求/响应类型 | 主线程与 Worker 的可克隆消息协议 |
| `web/src/ui/diagram/MermaidRenderer.ts` | 新 | 错误联合类型、`DiagramRenderInput`、`DiagramRenderResult`、`DiagramRenderer`、`MermaidRendererOptions`、`MermaidRenderer` | 串行/缓存/限长/错误映射 |
| `web/src/ui/diagram/DiagramRuntime.ts` | 新 | `defaultDiagramRenderer()` 或 `DiagramRuntime.defaultRenderer()` | 组合根单例，注入 `MermaidWorkerLibrary` |
| `web/src/ui/components/stream/TurnSummaryCard.tsx` | 改 | 原组件 | 标签/图标按分类器 |
| `web/src/ui/i18n/en/Files.ts` | 改 | — | 新增英文词条 |
| `packages/contracts/src/config/app.json` | 改 | — | 新增 3 个 `web.diagram*` |
| `web/src/config/RuntimeConfig.ts` | 改 | `UiTunables` 增字段 | Web 侧类型 |
| `src/apps/config/RuntimeConfig.ts` | 改 | `WebTunables` 增字段 | 服务端侧镜像（类型/测试 parity） |
| `web/package.json` / `package-lock.json` | 改 | — | 精确版本依赖 |
| `vite.config.ts` / `web/vite.config.ts` | 改 | — | `vendor-antd` 排除 `@mermaid-js` |
| `scripts/web-bundle-budget.json` | 改（实测后） | — | 既有超限与本需求增量分开记录 |
| `web/test/MermaidRenderer.test.ts` 等 | 新/改 | — | 见 §6 |

---

## 3. 文件级详细代码设计

### 3.1 `FileKindClassifier.ts`（扩展，P0）

在现有文件顶部新增类型与常量，保留原有 `CODE_LANGS`、`MD_LANGS`、`isCode`、`isMarkdown`、`isWebPage`、`classify` 全部不变（避免破坏现有测试与调用）。

```ts
/** 右栏文件预览类型（唯一判定口径）。 */
export type FilePreviewKind = 'code' | 'markdown' | 'mermaid' | 'svg' | 'image' | 'plain';

/** Mermaid 的语言 id（与 Highlight.langOf 的输出、用户直接传语言 id 两种输入兼容）。 */
const MERMAID_LANGS: ReadonlySet<string> = new Set(['mermaid', 'mmd']);
/** SVG 的语言 id。 */
const SVG_LANGS: ReadonlySet<string> = new Set(['svg']);
/** 位图的扩展名（SVG 不在此列：SVG 走文本 + 沙箱渲染）。 */
const RASTER_EXTENSIONS: readonly string[] = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif', '.ico'];

export class FileKindClassifier {
  /**
   * 是否为 Mermaid 草图（支持语言 id 与路径两种输入）。
   * @param langOrPath 语言 id 或文件路径
   * @returns 命中返回 true
   */
  public static isMermaid(langOrPath: string | undefined): boolean {
    const text = FileKindClassifier.normalize(langOrPath);
    return MERMAID_LANGS.has(text) || text.endsWith('.mmd');
  }

  /**
   * 是否为 SVG 草图（支持语言 id 与路径两种输入）。
   * @param langOrPath 语言 id 或文件路径
   * @returns 命中返回 true
   */
  public static isSvg(langOrPath: string | undefined): boolean {
    const text = FileKindClassifier.normalize(langOrPath);
    return SVG_LANGS.has(text) || text.endsWith('.svg');
  }

  /**
   * 是否为可直接用 <img> 展示的位图（不含 SVG）。
   * @param langOrPath 语言 id 或文件路径
   * @returns 命中返回 true
   */
  public static isRasterImage(langOrPath: string | undefined): boolean {
    const text = FileKindClassifier.normalize(langOrPath);
    return RASTER_EXTENSIONS.some((extension) => text.endsWith(extension));
  }

  /**
   * 预览类型唯一判定：先专用类型，再原有 code/markdown/plain。
   * @param langOrPath 语言 id 或文件路径
   * @returns 预览类型
   */
  public static previewKindOf(langOrPath: string | undefined): FilePreviewKind {
    if (FileKindClassifier.isMermaid(langOrPath)) return 'mermaid';
    if (FileKindClassifier.isSvg(langOrPath)) return 'svg';
    if (FileKindClassifier.isRasterImage(langOrPath)) return 'image';
    const text = FileKindClassifier.normalize(langOrPath);
    if (FileKindClassifier.isCode(text)) return 'code';
    if (FileKindClassifier.isMarkdown(text)) return 'markdown';
    return 'plain';
  }

  /**
   * 归一化输入：非字符串/空串安全返回空串；只做 trim + 小写，不把文件路径按 URL 截断。
   * @param langOrPath 原始输入
   * @returns 归一化文本
   */
  private static normalize(langOrPath: string | undefined): string {
    if (typeof langOrPath !== 'string') return '';
    return langOrPath.trim().toLowerCase();
  }
}
```

实现注意：

- 不把 `mermaid`/`svg` 加入 `CODE_LANGS`；`FileTab` 先看 `previewKindOf()`，不会落到代码分支。
- `langOf` 对 `.svg` 将返回 `'svg'`；`FileKindClassifier.isCode('svg')` 仍为 false（`CODE_LANGS` 不含 svg）。
- 单测边界：`undefined`、`''`、`'  '`、`'TS'`、`'C:\\a\\b.MMD'`、`'.mmd'`、`'a.mmd.bak'`（false）、`'image/svg+xml'` 不当作 image（false→plain/svg 由调用方按路径处理）。

### 3.2 `Highlight.ts`（最小 diff，P0）

在 `LANG_CLASS` 的 `.markdown` 条目附近追加：

```ts
'.mmd': 'mermaid',
'.svg': 'svg',
```

`langOf()` 的其他逻辑不动。这样 `FileController.openFile` 构造的 `FileView.lang` 分别为 `'mermaid'` / `'svg'`，`PathBar` 也会显示语言名。`CodeSurface` 只对 `CODE_LANGS` 生效，不会接管它们。

### 3.3 关于 `FileTab.tsx` 的组件加载方式（决策）

早期草案考虑用 `React.lazy` 懒加载整个 `DiagramPane` 以压缩入口，但 **`React.lazy` 的 chunk 加载失败会抛到最近 Error Boundary**。现有错误边界是面板/应用级，不能让一个草图 chunk 加载失败把整个右栏或工作台打掉。因此最终决策：

- `DiagramPane` **静态导入**（`import { DiagramPane } from '../sketch/DiagramPane.tsx'`），组件与适配器代码进入入口（预计数 KB，实测记录在预算增量中）；
- 只有 Mermaid base 与各图型包在 `MermaidBundleLoader` 内动态 `import()`；加载失败由 `MermaidRenderer` 捕获为 `load_failed` 错误态，不影响应用其他部分；
- 若未来必须严格压缩入口体积，应另行设计**局部错误边界**（仅包住草图预览）后再考虑懒加载 `DiagramPane`，不要直接 `React.lazy` 到面板级错误边界。

`FileTab` 的最终 `renderBody` 代码见 §3.11。

### 3.4 `DiagramThemeResolver.ts`（P0，新文件）

```ts
import { paletteOf } from '../theme/Palette.ts';

/** 当前主题快照（给 Mermaid 与 srcdoc 使用；所有值来自受信 CSS token）。 */
export interface DiagramTheme {
  /** 主题缓存键：颜色/字体任一变化都会变。 */
  readonly key: string;
  readonly background: string;
  readonly surface: string;
  readonly text: string;
  readonly muted: string;
  readonly line: string;
  readonly accent: string;
  readonly accentText: string;
  readonly fontFamily: string;
}

/** CSS token 读取面（测试注入，避免依赖真实浏览器）。 */
export interface DiagramTokenReader {
  /**
   * 读取一个 CSS 自定义属性。
   * @param name 属性名（如 --panel）
   * @returns 计算值；不可用返回空串
   */
  read(name: string): string;
}

/** 从 <html> 的计算样式读取 token 的生产实现。 */
export class StyleTokenReader implements DiagramTokenReader {
  /** @param name CSS 自定义属性名。 @returns 计算值或空串 */
  public read(name: string): string {
    if (typeof document === 'undefined') return '';
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }
}

/** 把当前主题 CSS token 解析成 Mermaid/srcdoc 可用的主题对象。 */
export class DiagramThemeResolver {
  private static readonly FALLBACK_FONT_FAMILY = 'sans-serif';

  /** @param tokens CSS token 读取器（构造注入） */
  public constructor(private readonly tokens: DiagramTokenReader) {}

  /**
   * 解析当前主题。颜色缺省回落到 Palette（唯一的 TS 侧颜色事实源，不写 hex）。
   * @returns 主题快照
   */
  public resolve(): DiagramTheme {
    const mode = DiagramThemeResolver.currentMode();
    const fallback = paletteOf(mode);
    const background = this.tokens.read('--panel') || fallback.panel;
    const surface = this.tokens.read('--panel-2') || fallback.panel2;
    const text = this.tokens.read('--text') || fallback.text;
    const muted = this.tokens.read('--dim') || fallback.dim;
    const line = this.tokens.read('--border') || fallback.border;
    const accent = this.tokens.read('--accent') || fallback.accent;
    const accentText = this.tokens.read('--ink-fg') || fallback.inkFg;
    const fontFamily = this.tokens.read('--font-sans') || DiagramThemeResolver.FALLBACK_FONT_FAMILY;
    return {
      key: [background, surface, text, muted, line, accent, accentText, fontFamily].join('\u0000'),
      background,
      surface,
      text,
      muted,
      line,
      accent,
      accentText,
      fontFamily,
    };
  }

  /** @returns 当前文档明暗模式；无 DOM 的测试环境按 dark 处理 */
  private static currentMode(): 'dark' | 'light' {
    if (typeof document === 'undefined') return 'dark';
    return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  }
}
```

为什么不只读 `data-theme`：主题色方案（`data-scheme`：ink/moss/plum/amber/rose/graphite）会改 `--accent` / `--accent-2`，`getComputedStyle` 读到的计算值能自然包含方案变化；`theme.key` 用全部解析值拼接，缓存自动区分。

### 3.5 `DiagramDocument.ts`（P0，新文件）

```ts
import type { DiagramTheme } from './DiagramThemeResolver.ts';

/** 把受信主题 + Mermaid SVG 组装为沙箱 iframe 的 srcdoc。 */
export class DiagramDocument {
  /** iframe 内文档内容安全策略：禁止脚本/网络/对象/表单，只允许内联样式与 data 图/字体。 */
  private static readonly CSP =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

  private constructor() {}

  /**
   * 生成草图 iframe 文档。
   * @param svg Mermaid（或可信渲染器）生成的 SVG 字符串
   * @param theme 当前主题快照
   * @returns 可赋给 iframe srcDoc 的完整 HTML
   */
  public static forSvg(svg: string, theme: DiagramTheme): string {
    return [
      '<!doctype html><html><head><meta charset="utf-8">',
      `<meta http-equiv="Content-Security-Policy" content="${DiagramDocument.CSP}">`,
      '<meta name="referrer" content="no-referrer">',
      `<style>${DiagramDocument.styleOf(theme)}</style>`,
      '</head><body>',
      svg,
      '</body></html>',
    ].join('');
  }

  /**
   * 生成主题样式。颜色/字体只来自受信 token，不来自草图内容；草图内容只出现在 body 的 SVG 段。
   * @param theme 主题快照
   * @returns CSS 文本
   */
  private static styleOf(theme: DiagramTheme): string {
    return [
      'html,body{margin:0;height:100%;}',
      `body{display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:12px;box-sizing:border-box;background:${theme.background};color:${theme.text};font-family:${theme.fontFamily};}`,
      'svg{max-width:100%;height:auto;display:block;}',
    ].join('');
  }
}
```

实现注意：

- 不把 `title`/`source`/错误消息拼入 HTML；错误消息由 React 文本节点渲染。
- `svg` 是唯一来自第三方的片段，放在 `srcdoc` 的 `<body>`；即使其中含 `<script>`/事件属性，iframe `sandbox=""`（无 `allow-scripts`/`allow-same-origin`）+ CSP 使它们不能执行、不能访问主文档。
- `DiagramDocument` 不做 SVG 字符串正则净化（不可靠）；安全依靠 `securityLevel:'stricter'` + sandbox + CSP 三层。若安全评审要求再加一层，可把 DOMPurify 作为直接依赖并在这里净化 SVG；当前不依赖传递依赖。

### 3.6 `MermaidBundleLoader.ts`（P0，新文件）

```ts
import type { SvgRenderOptions } from '@mermaid-js/mermaid-base';

/** 渲染器实际使用的最小 Mermaid API。 */
export interface MermaidRenderApi {
  /**
   * 渲染一张图。
   * @param id 根 SVG id（唯一）
   * @param text Mermaid 源文本
   * @param options 单次渲染配置（含 config/limits）
   * @returns 至少包含 svg 字符串
   */
  render(id: string, text: string, options: SvgRenderOptions): Promise<{ readonly svg: string }>;
}

/** 渲染器依赖的库加载面（测试可注入 fake）。 */
export interface MermaidLibrary {
  /**
   * 加载并登记图型。
   * @returns 可渲染的最小 API；失败时 reject
   */
  load(): Promise<MermaidRenderApi>;
}

/** Mermaid 13 registerPlugins 的懒加载图型描述。 */
interface LazyDiagramLoader {
  readonly id: string;
  readonly loader: () => Promise<unknown>;
}

/** 需支持的图型：flowchart/sequence/state/class/er；新增图型只加一行并安装对应包。 */
const DIAGRAM_LOADERS: readonly LazyDiagramLoader[] = [
  { id: 'flowchart', loader: () => import('@mermaid-js/diagram-flowchart') },
  { id: 'sequence', loader: () => import('@mermaid-js/diagram-sequence') },
  { id: 'state', loader: () => import('@mermaid-js/diagram-state') },
  { id: 'class', loader: () => import('@mermaid-js/diagram-class') },
  { id: 'er', loader: () => import('@mermaid-js/diagram-er') },
];

/** 动态加载 Mermaid base 并登记懒加载图型；base 加载失败后可重试。 */
export class MermaidBundleLoader implements MermaidLibrary {
  private pending: Promise<MermaidRenderApi> | undefined;

  /** @returns 已完成 registerPlugins 的最小渲染 API */
  public async load(): Promise<MermaidRenderApi> {
    if (this.pending === undefined) {
      this.pending = this.create().catch((error: unknown) => {
        this.pending = undefined;
        throw error;
      });
    }
    return this.pending;
  }

  /** @returns 第一次加载完成的 API；registerPlugins 只登记 loader，具体图型首次渲染才下载 */
  private async create(): Promise<MermaidRenderApi> {
    const module = await import('@mermaid-js/mermaid-base');
    const api = module.default as unknown as MermaidRenderApi & {
      registerPlugins(plugins: readonly LazyDiagramLoader[]): Promise<void>;
    };
    await api.registerPlugins(DIAGRAM_LOADERS);
    return api;
  }
}
```

实现注意：

- 这是全仓唯一出现 `@mermaid-js/*` 运行时 import 的文件；**不得**改成 `import mermaid from 'mermaid'`（整包会拉入全部图型包）。
- `import type { SvgRenderOptions } from '@mermaid-js/mermaid-base'` 是类型导入，打包期擦除，不会把 Mermaid 拉入入口。
- `MermaidBundleLoader` 的 `pending` 缓存保证并发只加载一次；失败后清空，下一次渲染可重试。
- 需安装的依赖（精确版本由 lockfile 固定）：`@mermaid-js/mermaid-base`、`@mermaid-js/diagram-flowchart`、`@mermaid-js/diagram-sequence`、`@mermaid-js/diagram-state`、`@mermaid-js/diagram-class`、`@mermaid-js/diagram-er`。各自版本必须一致（本次实测均为 13.0.0）；安装后 `npm ls @mermaid-js/*` 确认没有重复/不匹配版本。
- 若产品只需要 flowchart/sequence，可先只装这两个；`state/class/er` 是覆盖常见“结构/流程/时序/类图/ER”的最小集，是配置选择而非协议常量。

### 3.7 `MermaidRenderer.ts`（P0，新文件）

```ts
import type { SvgRenderOptions } from '@mermaid-js/mermaid-base';
import { DiagramThemeResolver, type DiagramTheme } from './DiagramThemeResolver.ts';
import type { MermaidLibrary, MermaidRenderApi } from './MermaidBundleLoader.ts';

/** 渲染失败原因（机读码，UI 负责翻译文案）。 */
export type DiagramFailureReason =
  | 'empty'
  | 'too_large'
  | 'load_failed'
  | 'unsupported_diagram'
  | 'render_failed';

/** 渲染输入（只含源文本；标题由组件用于 iframe title，不参与解析）。 */
export interface DiagramRenderInput {
  readonly source: string;
}

/** 渲染结果（判别联合）。失败时 detail 为底层单行错误摘要，不做本地化。 */
export type DiagramRenderResult =
  | { readonly ok: true; readonly svg: string; readonly theme: DiagramTheme }
  | { readonly ok: false; readonly reason: DiagramFailureReason; readonly detail: string };

/** 供组件/测试依赖的最小渲染器接口。 */
export interface DiagramRenderer {
  /**
   * 渲染草图源文本。
   * @param input 源文本
   * @returns 成功 SVG + 主题，或失败原因 + 原始详情
   */
  render(input: DiagramRenderInput): Promise<DiagramRenderResult>;
}

/** 渲染器配置（由 UI_TUNABLES 构造，禁止在类内写数字）。 */
export interface MermaidRendererOptions {
  readonly maxSourceChars: number;
  readonly cacheEntries: number;
  readonly cacheChars: number;
}

/** Mermaid 渲染器：限长 → 缓存 → 串行队列 → 调 Mermaid（DOM-less v13）。 */
export class MermaidRenderer implements DiagramRenderer {
  private readonly library: MermaidLibrary;
  private readonly themes: DiagramThemeResolver;
  private readonly options: MermaidRendererOptions;
  /** key = themeKey \0 source；value = 成功 SVG。 */
  private readonly cache = new Map<string, string>();
  private cacheChars = 0;
  /** 串行队尾；永远 resolve（错误由任务自己转成结果）。 */
  private tail: Promise<void> = Promise.resolve();
  /** 本次页面运行的渲染序号（只用于唯一 SVG id）。 */
  private sequence = 0;

  /**
   * @param library Mermaid 加载面（构造注入）
   * @param themes 主题解析器（构造注入）
   * @param options 限长/缓存配置（唯一来源 UI_TUNABLES）
   */
  public constructor(
    library: MermaidLibrary,
    themes: DiagramThemeResolver,
    options: MermaidRendererOptions,
  ) {
    this.library = library;
    this.themes = themes;
    this.options = options;
  }

  /**
   * 渲染 Mermaid 源文本；任何解析/加载/限制错误都转成失败结果，不向组件抛异常。
   * @param input 源文本
   * @returns 成功 SVG + 主题，或失败原因 + 原始详情
   */
  public async render(input: DiagramRenderInput): Promise<DiagramRenderResult> {
    if (input.source.trim() === '') {
      return { ok: false, reason: 'empty', detail: '' };
    }
    if (input.source.length > this.options.maxSourceChars) {
      return { ok: false, reason: 'too_large', detail: '' };
    }
    const theme = this.themes.resolve();
    const cacheKey = `${theme.key}\u0000${input.source}`;
    const hit = this.readCache(cacheKey);
    if (hit !== undefined) return { ok: true, svg: hit, theme };

    return this.enqueue(async () => {
      const raced = this.readCache(cacheKey);
      if (raced !== undefined) return { ok: true, svg: raced, theme };
      let api: MermaidRenderApi;
      try {
        api = await this.library.load();
      } catch (error: unknown) {
        return MermaidRenderer.failure('load_failed', MermaidRenderer.detailOf(error));
      }
      const renderId = `attestkern-diagram-${String(++this.sequence)}`;
      try {
        const result = await api.render(renderId, input.source, {
          config: this.buildConfig(theme),
        });
        this.writeCache(cacheKey, result.svg);
        return { ok: true, svg: result.svg, theme };
      } catch (error: unknown) {
        return MermaidRenderer.failure(MermaidRenderer.reasonOf(error), MermaidRenderer.detailOf(error));
      }
    });
  }

  /**
   * 把任务排到串行队尾；前一个任务失败不影响后一个。
   * @param task 实际渲染任务
   * @returns 任务结果
   */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * 读取并刷新 LRU 顺序。
   * @param key 缓存键
   * @returns 命中的 SVG；无命中 undefined
   */
  private readCache(key: string): string | undefined {
    const hit = this.cache.get(key);
    if (hit === undefined) return undefined;
    this.cache.delete(key);
    this.cache.set(key, hit);
    return hit;
  }

  /**
   * 写入有界 LRU 缓存；超过条数或总字符数时淘汰最旧项。
   * @param key 缓存键
   * @param svg 成功 SVG
   * @returns 无
   */
  private writeCache(key: string, svg: string): void {
    const size = key.length + svg.length;
    if (size > this.options.cacheChars) return;
    const previous = this.cache.get(key);
    if (previous !== undefined) {
      this.cacheChars -= key.length + previous.length;
      this.cache.delete(key);
    }
    this.cache.set(key, svg);
    this.cacheChars += size;
    while (
      this.cache.size > this.options.cacheEntries ||
      this.cacheChars > this.options.cacheChars
    ) {
      const oldest = this.cache.keys().next();
      if (oldest.done === true) break;
      const value = this.cache.get(oldest.value) ?? '';
      this.cacheChars -= oldest.value.length + value.length;
      this.cache.delete(oldest.value);
    }
  }

  /**
   * 生成单次渲染的 Mermaid 配置（主题 + 安全 + 资源上限）。
   * @param theme 当前主题
   * @returns Mermaid InitializeConfig（v13 per-call config）
   */
  private buildConfig(theme: DiagramTheme): NonNullable<SvgRenderOptions['config']> {
    return {
      theme: 'base',
      fontFamily: theme.fontFamily,
      themeVariables: {
        background: theme.background,
        primaryColor: theme.surface,
        primaryTextColor: theme.text,
        primaryBorderColor: theme.line,
        lineColor: theme.line,
        textColor: theme.text,
        mainBkg: theme.surface,
        nodeBorder: theme.line,
        secondaryColor: theme.surface,
        tertiaryColor: theme.background,
        clusterBkg: theme.surface,
        clusterBorder: theme.line,
        edgeLabelBackground: theme.background,
      },
      securityLevel: 'stricter',
      imageLabels: false,
      startOnLoad: false,
      suppressErrorRendering: true,
      limits: { maxSourceLength: this.options.maxSourceChars },
    };
  }

  /**
   * 构造失败结果。
   * @param reason 机读原因
   * @param detail 底层错误摘要
   * @returns 失败结果
   */
  private static failure(reason: DiagramFailureReason, detail: string): DiagramRenderResult {
    return { ok: false, reason, detail };
  }

  /**
   * 把 MermaidError（或任意异常）映射成机读原因。
   * @param error 抛出值
   * @returns 机读原因
   */
  private static reasonOf(error: unknown): DiagramFailureReason {
    const code = MermaidRenderer.codeOf(error);
    if (code === 'UNSUPPORTED_DIAGRAM') return 'unsupported_diagram';
    if (code === 'LIMIT') return 'too_large';
    return 'render_failed';
  }

  /**
   * 取底层错误码；不是 MermaidError 形状时返回空串。
   * @param error 抛出值
   * @returns 错误码或空串
   */
  private static codeOf(error: unknown): string {
    if (typeof error !== 'object' || error === null) return '';
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : '';
  }

  /**
   * 取适合 UI 的单行错误摘要（v13 MermaidError.shortMessage 优先）。
   * @param error 抛出值
   * @returns 单行文本
   */
  private static detailOf(error: unknown): string {
    if (typeof error === 'object' && error !== null) {
      const shortMessage = (error as { shortMessage?: unknown }).shortMessage;
      if (typeof shortMessage === 'string' && shortMessage !== '') return shortMessage;
    }
    if (error instanceof Error) return error.message;
    return String(error);
  }
}
```

实现细节说明：

- 用 Mermaid v13 的 `render(id, text, { config })`，不调用 `initialize`，避免全局配置快照竞争；`limits: { maxSourceLength }` 由 Mermaid 在预处理前再做一次源码长度检查（双保险）。
- `securityLevel: 'stricter'` 是 v13 取值；它拒绝 `http:`/`https:` 外链和远程图片，比 `strict` 更贴合“草图不应有外链”的语义。
- `imageLabels: false` 是 v13 的 integrator-only 选项，避免标签里的图片触发外部 GET/SSRF。
- `MermaidError.code === 'LIMIT'`（包括 `maxEdges/maxNodes/maxOutputLength` 等默认上限）统一归为 `too_large`，UI 文案为“超过渲染上限”；`UNSUPPORTED_DIAGRAM` 单列，提示当前未注册该图型；其余 `SYNTAX/SEMANTIC/NOT_LOADED/INTERNAL` 归为 `render_failed`。`detail` 只作为技术详情，不参与分类。
- 缓存 key 包含主题；主题变化后同一源码重新渲染。缓存只在成功时写入；失败不缓存，便于重试。
- 每次 render 的唯一 id 由单调序号生成；Mermaid v13 不依赖 DOM，无需临时节点清理；同一时刻只跑一个 render，队列失败不会阻断后续任务。
- `MermaidRenderer` 无 React/DOM 依赖；主题解析器是唯一接触 DOM token 的注入依赖，便于 node 单测。

### 3.8 `DiagramRuntime.ts`（P0，组合根）

```ts
import { UI_TUNABLES } from '../../config/RuntimeConfig.ts';
import { DiagramThemeResolver, StyleTokenReader } from './DiagramThemeResolver.ts';
import { MermaidBundleLoader } from './MermaidBundleLoader.ts';
import { MermaidRenderer } from './MermaidRenderer.ts';

/** 组合根：整个页面共享一个默认渲染器（首次取用时构造，不在组件 effect 内 new）。 */
export class DiagramRuntime {
  private static instance: MermaidRenderer | undefined;

  private constructor() {}

  /**
   * 取得默认渲染器单例。
   * @returns MermaidRenderer 实例
   */
  public static defaultRenderer(): MermaidRenderer {
    if (DiagramRuntime.instance === undefined) {
      DiagramRuntime.instance = new MermaidRenderer(
        new MermaidBundleLoader(),
        new DiagramThemeResolver(new StyleTokenReader()),
        {
          maxSourceChars: UI_TUNABLES.diagramMaxSourceChars,
          cacheEntries: UI_TUNABLES.diagramCacheEntries,
          cacheChars: UI_TUNABLES.diagramCacheChars,
        },
      );
    }
    return DiagramRuntime.instance;
  }
}
```

- 这是“依赖一律构造注入”的组合根；`DiagramPane` 的 `renderer` 可测试注入 fake，生产缺省调用 `DiagramRuntime.defaultRenderer()`。
- 单例只在首次打开草图时构造；此时 `RuntimeConfig` 已完成模块加载期校验；不会把 Mermaid 提前加载（`MermaidBundleLoader` 构造不 import）。

### 3.9 `DiagramPane.tsx`（P0，静态组件，新文件）

```tsx
import * as React from 'react';
import { icon } from '../../kit/Icon.tsx';
import { t } from '../../i18n/I18n.ts';
import { DiagramDocument } from '../../diagram/DiagramDocument.ts';
import { DiagramRuntime } from '../../diagram/DiagramRuntime.ts';
import type { DiagramTheme } from '../../diagram/DiagramThemeResolver.ts';
import type {
  DiagramFailureReason,
  DiagramRenderer,
  DiagramRenderResult,
} from '../../diagram/MermaidRenderer.ts';
import './diagram.css';

/** 预览组件入参。 */
export interface DiagramPaneProps {
  /** Mermaid 源文本。 */
  readonly source: string;
  /** 文件标题/路径（iframe title、错误标题与 key 重置由调用方处理）。 */
  readonly title: string;
  /** 测试/嵌入可注入；缺省用组合根单例。 */
  readonly renderer?: DiagramRenderer;
}

type ViewMode = 'preview' | 'source';

type RenderState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly svg: string; readonly theme: DiagramTheme }
  | { readonly kind: 'error'; readonly reason: DiagramFailureReason; readonly detail: string };

/** 错误详情展示截断（纯展示上限，命名常量）。 */
const DETAIL_MAX_CHARS = 240;

/**
 * 按失败原因生成用户文案（文案键全部走 i18n）。
 * @param reason 机读原因
 * @returns 可显示文案
 */
function failureTextOf(reason: DiagramFailureReason): string {
  switch (reason) {
    case 'empty':
      return t('草图为空');
    case 'too_large':
      return t('草图源码超过渲染上限，请查看源码');
    case 'load_failed':
      return t('草图渲染组件加载失败，请重试或查看源码');
    case 'unsupported_diagram':
      return t('暂不支持该草图类型，请查看源码');
    case 'render_failed':
      return t('草图渲染失败');
  }
}

/**
 * 截断技术详情（只影响显示，不改源文本）。
 * @param detail 原始单行摘要
 * @returns 展示文本
 */
function detailTextOf(detail: string): string {
  return detail.length > DETAIL_MAX_CHARS ? detail.slice(0, DETAIL_MAX_CHARS) + '…' : detail;
}

/**
 * 草图预览面板：Mermaid 出图 / 源码切换 / 加载与错误态 / 主题跟随。
 * @param props 源文本、标题与可选渲染器
 * @returns 面板元素
 */
export function DiagramPane(props: DiagramPaneProps): ReactElement {
  const renderer = props.renderer ?? DiagramRuntime.defaultRenderer();
  const [mode, setMode] = React.useState<ViewMode>('preview');
  const [retryToken, setRetryToken] = React.useState(0);
  const [themeRevision, setThemeRevision] = React.useState(0);
  const [state, setState] = React.useState<RenderState>({ kind: 'loading' });

  React.useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return undefined;
    const observer = new MutationObserver(() => setThemeRevision((value) => value + 1));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-scheme'],
    });
    return () => observer.disconnect();
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    void renderer.render({ source: props.source }).then((result: DiagramRenderResult) => {
      if (cancelled) return;
      setState(
        result.ok
          ? { kind: 'ready', svg: result.svg, theme: result.theme }
          : { kind: 'error', reason: result.reason, detail: result.detail },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [renderer, props.source, themeRevision, retryToken]);

  return (
    <div className="diagram-pane">
      <div className="diagram-toolbar">
        <button
          type="button"
          aria-pressed={mode === 'preview'}
          onClick={() => setMode('preview')}
        >
          {t('预览')}
        </button>
        <button
          type="button"
          aria-pressed={mode === 'source'}
          onClick={() => setMode('source')}
        >
          {t('源码')}
        </button>
      </div>
      <div className="diagram-surface">
        {mode === 'source' ? (
          <pre className="diagram-source" spellCheck={false}>{props.source}</pre>
        ) : state.kind === 'loading' ? (
          <div className="diagram-status" role="status" aria-busy="true">{t('正在渲染草图…')}</div>
        ) : state.kind === 'error' ? (
          <div className="diagram-error" role="alert">
            <div className="diagram-error-title">
              {icon('alert', { size: 14 })} {failureTextOf(state.reason)}
            </div>
            {state.detail === '' ? null : (
              <pre className="diagram-error-detail">{detailTextOf(state.detail)}</pre>
            )}
            <div className="diagram-error-actions">
              <button type="button" onClick={() => setMode('source')}>{t('查看源码')}</button>
              <button type="button" onClick={() => setRetryToken((value) => value + 1)}>{t('重试')}</button>
            </div>
          </div>
        ) : (
          <iframe
            className="diagram-frame"
            title={t('草图预览：{title}', { title: props.title })}
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={DiagramDocument.forSvg(state.svg, state.theme)}
          />
        )}
      </div>
    </div>
  );
}
```

实现注意：

- 错误卡与技术详情分开：`failureTextOf()` 的文案走 `t()`；`detail` 是底层单行摘要（可能含英文/符号），用 `<pre>` 文本节点输出，不拼 HTML。
- 切换 `props.source`（同一组件复用场景）时 effect 会重跑并先置 loading；`FileTab` 另外用 `key={title}` 让切文件彻底重建状态，双保险。
- 主题变化时 `themeRevision` 变化触发重渲染；旧请求的结果即使返回，因 `cancelled` 标志被丢弃；新的渲染会由 `MermaidRenderer` 串行队列排队。
- StrictMode 双跑：两个 effect 各自持 `cancelled`，只采纳最后一次；渲染器队列/缓存保证幂等。
- `renderer.render()` 永不 reject（内部 catch 所有失败），因此无需 `.catch`；若注入 fake 违反契约抛错，属于测试夹具错误，生产实现不会。
- `DETAIL_MAX_CHARS = 240` 是纯展示截断的命名常量，注释说明；不触发 `MagicValues`（非 TIMEOUT/TTL/CACHE 等可调参数）。
- `sandbox=""` 在 React 中传空字符串；不要写成 `sandbox="allow-scripts"`，也不要加 `allow-same-origin`。

### 3.10 `diagram.css`（P0，新文件，与组件同目录）

放在 `web/src/ui/components/sketch/diagram.css` 并由 `DiagramPane.tsx` 直接 `import './diagram.css'`。现有 `web/styles` 的样式表门禁只扫描 `web/styles/*.css`（要求全部被 `main.ts` import）；放到组件旁可避免扩张全局样式表，也符合 `features/*` 在组件旁放 CSS 的先例。由于 `DiagramPane` 最终静态导入，这段 CSS 会随组件进入初始 CSS 闭包，体量小但要计入预算增量。

```css
/* 草图预览面板：与右栏文件面板同高同宽；颜色只消费 theme.css token。 */
.diagram-pane {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  overflow: hidden;
}
.diagram-toolbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--hairline);
}
.diagram-toolbar button {
  padding: 3px 10px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--dim);
  font-size: 12px;
  cursor: pointer;
}
.diagram-toolbar button[aria-pressed='true'] {
  background: var(--panel-sel);
  border-color: var(--border-soft);
  color: var(--text);
}
.diagram-toolbar button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.diagram-surface {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.diagram-frame {
  flex: 1;
  display: block;
  width: 100%;
  height: 100%;
  min-height: 0;
  border: 0;
  background: transparent;
}
.diagram-status {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  color: var(--dim);
  font-size: 12.5px;
}
.diagram-error {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.diagram-error-title {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--err);
  font-size: 13px;
  font-weight: 600;
}
.diagram-error-detail {
  margin: 0;
  color: var(--dim);
  font-family: var(--mono);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
}
.diagram-error-actions {
  display: flex;
  gap: 8px;
}
.diagram-error-actions button {
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  cursor: pointer;
}
.diagram-source {
  flex: 1;
  min-height: 0;
  max-height: none;
  margin: 0;
  padding: 10px 12px;
  overflow: auto;
  border: 0;
  background: transparent;
  color: var(--text);
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  tab-size: 4;
}
```

注意：不写任何颜色字面量（只用 token），避免 `ColorSystem` 门禁与深浅主题不一致；文件无 BOM；按钮 class 不要复用全局 `.btn` 以免样式耦合。

### 3.11 `FileTab.tsx` 的最终接线

```tsx
import { memo } from 'react';
import { langOf } from '../../Highlight.ts';
import { renderMarkdown, emptyState } from '../../Format.ts';
import type { FileView } from '../../Shared.ts';
import { FileKindClassifier } from '../../models/FileKindClassifier.ts';
import { CodeSurface } from '../CodeSurface.tsx';
import { DiagramPane } from '../sketch/DiagramPane.tsx';
...

function renderBody(fileView: FileView): ReactElement | null {
  if (fileView.isBinary === true) {
    return (
      <pre className="file-content" spellCheck={false}>
        {fileView.content}
      </pre>
    );
  }
  const lang = fileView.lang || langOf(fileView.title);
  // 只用语言 id 判定：无扩展名文件恰好叫 mermaid/svg 时不能当语言 id。
  const kind = FileKindClassifier.previewKindOf(lang);
  if (kind === 'mermaid') {
    return (
      <DiagramPane
        key={fileView.title}
        source={fileView.content}
        title={fileView.title}
        truncated={fileView.truncated === true}
      />
    );
  }
  if (fileView.content === '') return null;
  const clipped = fileView.content.slice(0, MAX_PREVIEW);
  if (FileKindClassifier.isCode(lang)) return <CodeSurface content={clipped} lang={lang} />;
  if (FileKindClassifier.isMarkdown(lang)) {
    return (
      <div className="file-md-scroll" spellCheck="false">
        {renderMarkdown(clipped)}
      </div>
    );
  }
  return (
    <pre className="file-content" spellCheck={false}>
      {fileView.content}
    </pre>
  );
}
```

（组件加载决策见 §3.3：使用静态导入 `DiagramPane`。入口只多出组件/适配器代码与小组件 CSS，Mermaid 本体仍是动态 chunk。）

### 3.12 `TurnSummaryCard.tsx`（P0）

```ts
import { FileKindClassifier } from '../../models/FileKindClassifier.ts';
import { langOf } from '../../Highlight.ts';

/**
 * 产物行类型徽标。
 * @param file 产物行
 * @returns 本地化类型标签
 */
function kindLabelOf(file: TurnSummaryFile): string {
  const lang = langOf(file.path);
  if (FileKindClassifier.isMermaid(lang)) return t('Mermaid 草图');
  if (FileKindClassifier.isSvg(lang)) return t('SVG 草图');
  if (FileKindClassifier.isRasterImage(file.path)) return t('图片');
  if (file.kind === 'sketch') return t('文本草图');
  return file.kind === 'patch' ? t('补丁') : t('普通文件');
}

/**
 * 产物行图标。
 * @param file 产物行
 * @returns 图标名
 */
function fileIcon(file: TurnSummaryFile): IconName {
  const lang = langOf(file.path);
  if (FileKindClassifier.isRasterImage(file.path)) return 'image';
  if (FileKindClassifier.isMermaid(lang) || FileKindClassifier.isSvg(lang)) return 'ruler';
  return file.group === 'modified' ? 'pencil' : 'file';
}
```

`FileRow` 中删除旧的 `IMAGE_RE`/`kindLabel`/`fileIcon` 逻辑，改用这两个函数。`IMAGE_RE` 如无其他引用一并删除，避免第二份扩展名表。`TurnSummary.ts` 注释里“sketch_write 的图片”改为“草图/图片产物”，逻辑不改。非 Mermaid/SVG/位图的文本草图（如 `.txt`）显示“文本草图”。

### 3.13 配置：`app.json` 与两侧 RuntimeConfig（P0）

`packages/contracts/src/config/app.json` 的 `web` 段新增：

```json
"diagramMaxSourceChars": 50000,
"diagramCacheEntries": 8,
"diagramCacheChars": 2000000
```

- `diagramMaxSourceChars = 50000` 与 Mermaid 13 默认 `maxSourceLength` 对齐；由渲染器前置检查并透传给 `limits.maxSourceLength`。
- 缓存条数/总字符数为性能调优参数，放 B 类配置；两上限同时生效。
- `Web` 与 `Server` 两侧接口同步：

```ts
// web/src/config/RuntimeConfig.ts — UiTunables
readonly diagramMaxSourceChars: number;
readonly diagramCacheEntries: number;
readonly diagramCacheChars: number;

// src/apps/config/RuntimeConfig.ts — WebTunables
readonly diagramMaxSourceChars: number;
readonly diagramCacheEntries: number;
readonly diagramCacheChars: number;
```

- 不新增固定 `diagramRenderTimeoutMs`：最终实现把渲染放入专用 Web Worker；组件切换/卸载时以 `AbortSignal` 终止在途 Worker。体积/图规模由 `maxSourceLength`、Mermaid 默认 `maxEdges/maxNodes/maxDepth/maxOutputLength/maxLayoutWork` 与缓存限制控制；不提供无法真实中断任务的“假超时”。
- `tests/RuntimeConfig.test.ts` 自动校验 `UI_TUNABLES`、`RuntimeConfig.web` 与 `raw.web` 键值一致；`MagicValues.test.ts` 要求业务代码不写带 CACHE/LIMIT 等名字的数字常量，本设计全部读 `UI_TUNABLES`。

### 3.14 依赖与 Vite 配置（P0）

`web/package.json` `dependencies` 增加（版本以实施当日审计后锁定为准；下面的 13.0.0 是本次实测 npm 版本）：

```json
"@mermaid-js/mermaid-base": "13.0.0",
"@mermaid-js/diagram-flowchart": "13.0.0",
"@mermaid-js/diagram-sequence": "13.0.0",
"@mermaid-js/diagram-state": "13.0.0",
"@mermaid-js/diagram-class": "13.0.0",
"@mermaid-js/diagram-er": "13.0.0"
```

- 不使用 `mermaid` 整包：整包依赖全量图型包，不仅体积大，还会安装大量用户根本用不到的图型。
- 6 个包均为 MIT，Mermaid 13 无第三方 runtime 依赖（以安装后 `npm ls --all` 复核；若实际有新增第三方包，需重新核对 Vite 排除规则与依赖准入）。
- `package-lock.json` 由 `npm install` 更新并提交；不得只改 package.json。

两份 Vite 配置（`vite.config.ts` 与 `web/vite.config.ts`）同步修改 `advancedChunks.groups`：

```ts
groups: [
  {
    name: 'vendor-react',
    test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
    priority: 10,
  },
  {
    name: 'vendor-antd',
    // 新增：排除 @mermaid-js/*，让它们留在动态 import 产生的异步 chunk，而不是被吸进初始 vendor-antd。
    test: /[\\/]node_modules[\\/](?!(?:katex|markdown-it|highlight\.js|@mermaid-js)[\\/])/,
  },
]
```

要点：

- 不另外建立“把全部 @mermaid-js 合并成一个组”的 group，否则会把 base 与所有图型包合到一起，破坏按图型懒加载；交给自动 chunking 按动态 import 切分。
- 验证 `web/dist/.vite/manifest.json`：入口 `index.html` 的 `imports` 及传递初始闭包不包含任何 `@mermaid-js/*` 对应文件；`dynamicImports` 或多级动态入口里能看到 base 和各图型 chunk；`web/dist/assets/*.js` 入口文本不含 Mermaid 实现。
- 若安装审计发现 Mermaid 传递依赖出现其它 `node_modules` 包，需把对应包名加入排除正则（或确认它们只出现在异步 chunk），不能假设只有 `@mermaid-js/*`。
- 现有 `VendorFreePipeline.test.ts` / `W9BundleBudget` 机制继续生效；新增静态判据与预算记录见 §6。

### 3.15 i18n 词条（P0）

在 `web/src/ui/i18n/en/Files.ts`（键为中文原文）新增以下条目的英文翻译（最终以 `I18nCoverage`/`WebHardcodedText`/`WebTableI18n` 门禁为准）：

| 中文键 | 英文建议 |
|---|---|
| `Mermaid 草图` | `Mermaid sketch` |
| `SVG 草图` | `SVG sketch` |
| `草图` | `Sketch` |
| `预览` | `Preview` |
| `源码` | `Source` |
| `正在加载草图预览…` | `Loading sketch preview…` |
| `正在渲染草图…` | `Rendering sketch…` |
| `草图渲染失败` | `Sketch rendering failed` |
| `草图为空` | `The sketch is empty` |
| `草图源码超过渲染上限，请查看源码` | `Sketch source exceeds the render limit. View source.` |
| `草图渲染组件加载失败，请重试或查看源码` | `Failed to load the sketch renderer. Retry or view source.` |
| `暂不支持该草图类型，请查看源码` | `This sketch type is not supported yet. View source.` |
| `查看源码` | `View source` |
| `重试` | `Retry` |
| `草图预览：{title}` | `Sketch preview: {title}` |

注意 `Files.ts` 可能已有 `预览`/`重试` 等键：先检索，复用已有词条，避免重复键（`I18nCoverage` 会检查 en 分片重复键）。`WebHardcodedText` 要求 JSX 属性/`title` 等不裸写中文；示例代码中的 `title={t(...)}` 已遵守。

---

## 4. 关键流程与状态推演

### 4.1 打开 `.mmd` 的完整调用链（最终代码）

```text
用户点击结果卡/文件树中的 .mmd
  → FileController.openFile(path)                         （不改）
  → api.workspace.readFs(path)                            （不改）
  → WorkspaceTree.readFile(): isBinary=false, truncated, content
  → FileView{title, content, lang:'mermaid', isBinary, truncated}
  → FileTab.renderBody(fileView)
      → FileKindClassifier.previewKindOf('mermaid') === 'mermaid'
      → <DiagramPane key={title} source={content} title={title} truncated={...} />
  → DiagramPane mount
      → 若 truncated=true：state={kind:'error', reason:'truncated'}，不启动渲染
      → 否则 state={kind:'loading'}
      → renderer = props.renderer ?? DiagramRuntime.defaultRenderer()
      → effect: renderer.render({source, signal})
  → MermaidRenderer.render()
      → 空/超长检查
      → theme = DiagramThemeResolver.resolve()              （CSS token + mode）
      → cache key = theme.key + '\0' + source
      → 未命中 → enqueue
      → MermaidWorkerLibrary.load()
          → api.render(id, source, {config: buildConfig(theme)}, signal)
          → 首次 render 创建 ES module Worker
          → Worker 内 MermaidBundleLoader 动态加载 base 并按需登记五图型
          → Worker 返回 {svg} 或错误；LOAD_FAILED / 取消会回收 Worker
      → 写入有界缓存
      → {ok:true, svg, theme}
  → DiagramPane state={kind:'ready', svg, theme}
  → DiagramDocument.forSvg(svg, theme)
  → <iframe sandbox="" srcDoc=...>
  → 用户看到渲染后的草图
```

### 4.2 错误码映射表

| 场景 | 来源 | `DiagramRenderResult` | UI 处理 |
|---|---|---|---|
| 源文本空白 | `render()` 前置检查 | `reason:'empty'`, `detail:''` | “草图为空” + 查看源码/重试（源码可显示空文件） |
| 源文本超过 `diagramMaxSourceChars` | `render()` 前置检查 | `reason:'too_large'`, `detail:''` | “草图源码超过渲染上限，请查看源码” |
| `fs.read` 截断 | `FileView.truncated` 传入 `DiagramPane` | `reason:'truncated'`，不调用渲染器 | “文件已截断，无法完整渲染草图，请查看源码”；仅提供查看源码 |
| Mermaid `LIMIT`（maxEdges/maxNodes/maxDepth/maxOutputLength/maxLayoutWork） | `MermaidError.code === 'LIMIT'` | `reason:'too_large'`, `detail: shortMessage` | 上限文案 + 技术详情 |
| Mermaid `UNSUPPORTED_DIAGRAM`（如未安装的 pie/mindmap） | `MermaidError.code` | `reason:'unsupported_diagram'` | “暂不支持该草图类型，请查看源码” |
| `SYNTAX` / `SEMANTIC` / 其他 `INTERNAL` | `MermaidError.code` | `reason:'render_failed'`, `detail: shortMessage` | “草图渲染失败” + 详情 |
| Worker 脚本 / base 动态 import / registerPlugins 失败 | Worker 回传 `LOAD_FAILED` | `reason:'load_failed'`, `detail: message` | “草图渲染组件加载失败”；主线程终止旧 Worker，重试时重建并重新请求模块 |
| 图型包动态 import 失败 | `MermaidBundleLoader` 标记后经 `MermaidError.cause` 传到 Worker | `reason:'load_failed'` | 错误卡；主线程回收被模块缓存污染的 Worker，重试真正重新请求 chunk |
| Worker `onerror` / `onmessageerror` / `postMessage` 抛错 | `MermaidWorkerLibrary` reject `LOAD_FAILED` | `reason:'load_failed'` | 错误卡；旧 Worker 被终止，下一次渲染重建 |
| 已派发渲染被取消 | `AbortSignal` → Worker 客户端终止在途 Worker | `reason:'cancelled'` | 组件已卸载/切换故不回写；串行队列立即继续 |
| 用户点击源码 | UI 状态 | 不调用渲染器 | 显示原始 source，`aria-pressed` 切换 |

### 4.3 主题变化/切换

- `LayoutController.setThemePref` / `ThemePreference.apply` 写 `<html data-theme>`，主题色方案写 `<html data-scheme>`。
- `DiagramPane` 的 `MutationObserver` 收到属性变化 → `themeRevision + 1` → 渲染 effect 重新执行。
- `DiagramThemeResolver.resolve()` 读的是 `getComputedStyle(document.documentElement)` 的**计算后**变量并记录 `mode`；`theme.key`（含 mode、颜色、字体）改变 → 缓存不命中 → 重新渲染新主题 SVG；`buildConfig` 将 `darkMode` 传给 Mermaid base，避免深色主题下 ER 行底仍用浅色派生。
- 旧主题的缓存条目仍保留到 LRU 淘汰；不主动清空（同一页面主题来回切可命中）。

### 4.4 并发、切换文件与 StrictMode

- `FileTab` 每个文件内容通过 `key={title}` 重建 `DiagramPane`；旧实例卸载时 effect cleanup 置 `cancelled=true` 并 abort `AbortController`；已派发到 Worker 的任务会终止在途 Worker 并使队列立即继续，晚到结果不会 `setState`。
- 同一 `DiagramPane` 的 `source`/`themeRevision` 变化会产生多个 `render()` 调用；排队中已取消的任务在开始前被跳过；渲染器内部串行队列保证 Mermaid 不会并发渲染；组件只采纳最后一次 effect 的结果。
- `React.StrictMode` 下开发态 effect 双跑：第一次 effect 可能在 Worker 创建前或渲染中被 abort；第二次调用继续并最终展示；无未捕获 rejection。
- 渲染器队列的 `tail` 永远收敛为 resolved（`run.then(()=>undefined, ()=>undefined)`），失败任务不会毒死后续任务。

### 4.5 安全边界验证点

- Mermaid 调用参数必须在单测中断言：`securityLevel:'stricter'`、`imageLabels:false`、`startOnLoad:false`、`suppressErrorRendering:true`、`limits.maxSourceLength === options.maxSourceChars`。
- `DiagramDocument.forSvg` 单测断言：开头 `<!doctype html>`；`Content-Security-Policy` meta 精确等于 `default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:`（不得额外放开）；包含传入的 svg；不包含外部 `http` 资源注入路径（由 CSP + sandbox 双保险）。
- 浏览器用例断言 `iframe.getAttribute('sandbox') === ''`（不能有 `allow-scripts`/`allow-same-origin`）；`iframe.getAttribute('referrerpolicy') === 'no-referrer'`；`iframe.srcdoc` 含 CSP 与 `<svg`；默认视图不显示 `.diagram-source`；iframe 的布局宽高大于 0；延迟分块时可见加载态。
- 不把 Mermaid SVG 写入主文档 DOM；不通过 `dangerouslySetInnerHTML` 注入草图；错误详情只作为 `<pre>` 文本。

---

## 5. 测试代码设计

### 5.1 `web/test/MermaidRenderer.test.ts`（新，node 单测）

测试用的 fake 只实现接口，不依赖真实 Mermaid/DOM：

```ts
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { MermaidRenderer, type MermaidRendererOptions } from '../src/ui/diagram/MermaidRenderer.ts';
import type { MermaidLibrary, MermaidRenderApi } from '../src/ui/diagram/MermaidBundleLoader.ts';
import { DiagramThemeResolver, type DiagramTokenReader } from '../src/ui/diagram/DiagramThemeResolver.ts';

const fakeTokens: DiagramTokenReader = {
  read: (name) => (name === '--font-sans' ? 'sans-serif' : 'token-value'),
};

function fakeLibrary(render: MermaidRenderApi['render']): MermaidLibrary {
  return { load: () => Promise.resolve({ render }) };
}

test('MermaidRenderer：空源码不加载库并返回 empty', async () => {
  let loaded = 0;
  const library: MermaidLibrary = {
    load: () => {
      loaded += 1;
      return Promise.resolve({ render: () => Promise.resolve({ svg: '<svg></svg>' }) });
    },
  };
  const options: MermaidRendererOptions = { maxSourceChars: 100, cacheEntries: 2, cacheChars: 1000 };
  const renderer = new MermaidRenderer(library, new DiagramThemeResolver(fakeTokens), options);
  const result = await renderer.render({ source: '   ' });
  assert.deepEqual(result, { ok: false, reason: 'empty', detail: '' });
  assert.equal(loaded, 0);
});
```

建议测试用例：

1. **成功路径**：fake library `render()` 返回 `{svg:'<svg>ok</svg>'}`；断言 `ok:true`、`svg` 原样、`theme.key` 非空、fake render 收到 options.config 的上述安全字段。
2. **空/超长**：空白源码 → `empty`；`maxSourceChars+1` → `too_large`，且 fake library 的 `load` 未被调用。
3. **Mermaid 错误映射**：抛出对象 `{ code: 'SYNTAX', shortMessage: 'bad syntax' }` → `render_failed` + `detail:'bad syntax'`；`{code:'UNSUPPORTED_DIAGRAM'}` → `unsupported_diagram`；`{code:'LIMIT', shortMessage:'too many edges'}` → `too_large`；`new Error('network down')` → `render_failed`/`load_failed` 按阶段区分。
4. **加载失败可重试**：first `load()` reject，second resolve；第一次 `load_failed`，第二次成功。
5. **缓存**：相同 source+theme 第二次 render 命中缓存，fake render 调用次数保持 1；改主题 token（accent 变化）后重新调用并调用次数 +1；不同 source 不命中。
6. **串行队列**：fake `render` 用外部 deferred 控制；同时发起两次 `renderer.render()`；断言进入 fake render 的最大并发数为 1，第一个完成后第二个才开始。
7. **清理/失败隔离**：第一个任务 reject 后第二个任务仍能执行；缓存不写入失败结果。
8. **配置来源**：options 从 `UI_TUNABLES` 构造，测试里显式传小上限避免大字符串。

### 5.2 `web/test/UiModels.test.ts`（扩展）

追加（或新建 `FileKindClassifier.test.ts`）：

```ts
test('FileKindClassifier：Mermaid/SVG/位图预览类型', () => {
  assert.strictEqual(FileKindClassifier.isMermaid('mermaid'), true);
  assert.strictEqual(FileKindClassifier.isMermaid('.attestkern/sketches/a.MMD'), true);
  assert.strictEqual(FileKindClassifier.isMermaid('a.mmd.bak'), false);
  assert.strictEqual(FileKindClassifier.previewKindOf('mermaid'), 'mermaid');
  assert.strictEqual(FileKindClassifier.previewKindOf('x.svg'), 'svg');
  assert.strictEqual(FileKindClassifier.previewKindOf('x.png'), 'image');
  assert.strictEqual(FileKindClassifier.previewKindOf('x.ts'), 'code');
  assert.strictEqual(FileKindClassifier.previewKindOf('x.md'), 'markdown');
  assert.strictEqual(FileKindClassifier.previewKindOf('x.unknown'), 'plain');
  assert.strictEqual(FileKindClassifier.previewKindOf(undefined), 'plain');
});
```

补 `Highlight.langOf('a.mmd') === 'mermaid'`、`langOf('a.svg') === 'svg'`（如已有 Highlight 测试文件则加在那里）。

### 5.3 `web/test/SketchPreview.test.ts`（新，真 Chrome/CDP）

复用 `web/test/BrowserHarness.ts` 的 `openStubSession`/`stubHtmlCdp`（可参考 `PlainTextFill.test.ts` 注入 `window.__RPC_OVERRIDES__`）：

桩页：

```ts
const MERMAID = 'flowchart TD\n  A["数据接入"] --> B["信号生成"]\n  B --> C["风控"]\n';

const overrides = {
  'fs.list': {
    tree: [{
      name: '.attestkern', path: '.attestkern', type: 'dir', children: [{
        name: 'sketches', path: '.attestkern/sketches', type: 'dir', children: [{
          name: 'demo.mmd', path: '.attestkern/sketches/demo.mmd', type: 'file',
        }],
      }],
    }],
  },
  'fs.read': {
    path: '.attestkern/sketches/demo.mmd',
    content: MERMAID,
    size: MERMAID.length,
    isBinary: false,
    truncated: false,
  },
};
```

（文件树打开路径按 `PlainTextFill.test.ts` 的树节点点击方式；注意 `.attestkern` 目录可能被文件树组件作为隐藏目录过滤——若被过滤，使用 `sketch_write` 工具事件触发结果卡路径，或把夹具文件名放非点目录；实现前先验证树过滤规则。结果卡路径也可直接用 `thread.event` 推入 `sketch_write` 成功回执，再由 `TurnSummaryCard` 打开。两种入口都要覆盖：文件树一次、结果卡一次。）

断言：

- 等待 `.diagram-frame` 出现（首次要等动态 import，给 8–15s 超时）；
- `iframe.getAttribute('sandbox') === ''`；
- `iframe.getAttribute('srcdoc')` 含 `<svg`、含节点文本（如 `数据接入`）、含 `Content-Security-Policy` 和 `default-src 'none'`；
- 默认页面中没有 `.diagram-source`（源码不可见）；
- 点击“源码”按钮后 `.diagram-source` 文本包含原始 `flowchart TD`，点击“预览”后 iframe 回来；
- 无效语法夹具（如 `flowchart TD\n  A -->`）→ `.diagram-error[role="alert"]` 出现且 `.diagram-error-title` 文案正确；点“查看源码”可见源码；工作台根节点未卸载；
- 超长夹具（`'a'.repeat(diagramMaxSourceChars + 1)`）→ “超过渲染上限”错误卡；空夹具 → “草图为空”；
- 主题切换：`document.documentElement.setAttribute('data-theme', 'light')`（或设置按钮）后等待 iframe `srcdoc` 变化（含新 background）或至少重新触发 render（可用 fake `renderer` 计数/直接断言 srcdoc 背景值改变）；`data-scheme` 切换同理；
- 窄视口/窄右栏：`.diagram-pane` 不横向溢出（可用 `RightPanelClip.test.ts` 的几何断言方式）；
- 页面 `DIAG`（BrowserHarness 暴露的错误收集）无 unhandled rejection/console error。

### 5.4 `TurnSummaryCard.test.ts`（更新夹具）

将 `sketch_write` 事件夹具改为真实内核形态：

```ts
ev('tool_call', { callId: 'c3', name: 'sketch_write', args: { name: 'turn-summary', content: 'flowchart TD\n  A --> B', format: 'mermaid' } });
ev('tool_result', { callId: 'c3', ok: true, output: '草图已保存: web/archive/turn-summary.mmd（42 字符，格式 mermaid）' });
```

预期：

- `created` 名称为 `turn-summary.mmd`；
- `kinds` 为 `['Mermaid 草图']`；
- 下载 href 为 `/files?path=web%2Farchive%2Fturn-summary.mmd`；
- 另保留一个位图 `sketch_write`/`write_file` 产物用例，断言仍显示“图片”，防止回归。

### 5.5 构建/分块判据（新静态测试或扩展现有测试）

新增 `web/test/DiagramBundle.test.ts`（需要先 `npm run web:build`，与 `MathLazy.test.ts` 相同运行前提；若 `web/dist` 不存在则显式 skip/失败按现有测试约定，不伪装 PASS）：

- 读取 `web/dist/.vite/manifest.json`：
  - 找到 entry（`index.html`），沿 `imports` 做传递闭包，断言初始闭包中没有任何 manifest key 以 `../node_modules/@mermaid-js/` 开头、也没有 file 名包含 `mermaid`/`diagram-` 的 JS；
  - 断言 manifest 中存在 `../node_modules/@mermaid-js/mermaid-base/...` 动态入口（或构建产物 chunk 名含 `mermaid-base`/图型名），且它是 `isDynamicEntry` 或只被动态依赖引用；
  - 找入口 JS 文本，断言不含 `registerPlugins`/`@mermaid-js` 的实现标记（具体指纹以实际构建为准，不要写不稳定变量名）；
- `VendorFreePipeline.test.ts` 现有入口体积/KaTeX 动态断言继续通过；
- 预算报告由 `node scripts/CheckWebBundleBudget.ts` 在构建层运行；把“本次新增的 Mermaid chunk 文件与 gzip 大小”写入实施收据（可用 `--json` 输出或读报告）。

### 5.6 依赖/安全审计（实现阶段）

- `npm ls @mermaid-js/mermaid-base @mermaid-js/diagram-*`：版本均一致、无重复实例。
- `npm audit --omit=dev`（或仓库约定命令）：新增依赖无未处置高危漏洞；结果写入实施记录。
- `web/test/VendorAndTypeSource.test.ts` 风格：可加静态断言“@mermaid-js/* 只能出现在 `MermaidBundleLoader.ts` 的 `import()`/`import type` 中”，防未来有人把 Mermaid 静态引入入口。

---

## 6. 实现顺序与精确改动点

| 顺序 | 改动 | 精确位置 | 完成后验证 |
|---|---|---|---|
| 1 | 记录既有预算失败基线（`entryRawBytes` 454356/440000）并确定处理归属 | 构建报告/实施记录 | 不把既有红混入本次增量 |
| 2 | 分类器 + `langOf` + 单测 | `web/src/ui/models/FileKindClassifier.ts`、`web/src/ui/Highlight.ts`、`web/test/UiModels.test.ts` | `npx vitest run web/test/UiModels.test.ts` |
| 3 | 配置三键 + 两侧 RuntimeConfig | `packages/contracts/src/config/app.json`、`web/src/config/RuntimeConfig.ts`、`src/apps/config/RuntimeConfig.ts` | `npm run typecheck`、`tests/RuntimeConfig.test.ts` |
| 4 | 新依赖安装/锁版/审计；Vite 两份配置排除 `@mermaid-js` | `web/package.json`、`package-lock.json`、`vite.config.ts`、`web/vite.config.ts` | `npm install`、`npm run web:build`、`CheckWebBundleBudget`、manifest 核对；暂不接线前应看不到 Mermaid 在初始闭包 |
| 5 | 新增 `diagram/*`（Theme、Document、Loader、Renderer、Runtime）与单测 | `web/src/ui/diagram/`、`web/test/MermaidRenderer.test.ts` | 假 loader 全用例、`typecheck:web` |
| 6 | 新增 `DiagramPane.tsx` + `diagram.css` + i18n 词条 | `web/src/ui/components/sketch/`、`web/src/ui/i18n/en/Files.ts` | `I18nCoverage`/`WebHardcodedText`、组件测试 |
| 7 | `FileTab` 接 `previewKindOf` 和 `DiagramPane`；`TurnSummaryCard` 标签/图标修正 | `web/src/ui/components/tabs/FileTab.tsx`、`web/src/ui/components/stream/TurnSummaryCard.tsx`、`web/src/ui/models/TurnSummary.ts` | 浏览器 `SketchPreview.test.ts`、更新 `TurnSummaryCard.test.ts` |
| 8 | 补充构建判据、清点预算增量、更新设计/实施收据 | `web/test/DiagramBundle.test.ts`（或现有测试）、`scripts/web-bundle-budget.json`（如放宽） | `web:test`、`CheckWebBundleBudget`、`verify` |

建议实现顺序严格按上表；WP-01 先落“应红”用例（`.mmd` 打开应出现 `.diagram-frame`、结果卡应标“Mermaid 草图”），确认当前红是因为缺少预览分支。

---

## 7. 代码评审清单（实现时必须逐条自检）

- [ ] 新类成员全部显式 `public/private/static/readonly`；公开类/方法/关键字段有 JSDoc `@param/@returns`；无 `any`/`var`。
- [ ] 所有依赖构造注入；`DiagramRuntime` 是唯一组合根；组件/方法内不 `new` 具体 Mermaid/theme 实现。
- [ ] 英文词条齐全；无裸中文 JSX 属性/`new Error`；错误详情不拼 HTML。
- [ ] 无颜色字面量散落；`diagram.css` 只用 token；`web/styles` 未新增孤儿/未 import 文件。
- [ ] 无新增可调数字硬编码；`UI_TUNABLES` 配置键在 `app.json`、两侧 `RuntimeConfig` 接口同步；`RuntimeConfig.test` 通过。
- [ ] 入口不出现 Mermaid 静态 import；`@mermaid-js/*` 只在 `MermaidBundleLoader.ts` 出现；初始闭包不含 Mermaid。
- [ ] `DiagramPane` 的 `iframe sandbox=""`、`CSP default-src 'none'`、`securityLevel:'stricter'`、`imageLabels:false`、`limits.maxSourceLength` 有单测/浏览器断言。
- [ ] 空/超长/语法错/不支持图型/加载失败/重试/主题切换/切换文件/StrictMode 双跑的路径均覆盖。
- [ ] 旧 code/markdown/plain 预览、结果卡下载、i18n、右栏布局判据无回归。
- [ ] 记录既有 `entryRawBytes` 失败与本需求新增 chunk 的真实数字，不以未实测估算替代。
- [ ] 依赖准入记录（必要性、许可证、传递依赖、退出计划、`npm audit`）随 PR 提交。

---

## 8. P1 代码接入钩子（概要，不在本次 P0 实现）

### 8.1 SVG 草图

- `FileKindClassifier.previewKindOf` 已返回 `svg`；`FileTab.renderBody` 加分支：
  ```tsx
  if (kind === 'svg') {
    return <SvgSketchPane key={fileView.title} source={fileView.content} title={fileView.title} />;
  }
  ```
- 新组件 `SvgSketchPane.tsx`：默认把原始 SVG 文本交给 `DiagramDocument.forSvg(source, theme)` 包进同款 `iframe sandbox=""`；提供“预览/源码”切换与错误态；SVG 本身无需 Mermaid 依赖。复用 `DiagramThemeResolver`/`DiagramPane` 的工具栏与状态机模式，可抽出共享 `SketchSurface` 组件避免复制（实现时先评估复用，避免第二份 iframe/CSP 逻辑）。
- SVG 文本解析失败（如空/畸形）显示错误卡；不把 SVG 注入主文档。

### 8.2 位图预览

- `FileView` 增加显式字段（不把二进制塞进 `content`）：
  ```ts
  export interface FileAssetView {
    readonly mime: string;
    readonly objectUrl: string;
  }
  export interface FileView {
    title: string;
    meta: string;
    content: string;
    lang?: string;
    asset?: FileAssetView;
  }
  ```
- `FileController.openFile` 对 `FileKindClassifier.isRasterImage(path)` 分支：经由 `ApiClient` 的带鉴权二进制读取（`RequestManager` 增加 `parse:'blob'` 或专用资产读取方法）取 Blob；`URL.createObjectURL` 生成 URL 写入 `asset`；关闭/刷新/切换时 `URL.revokeObjectURL`。组件层不直接 `fetch`，不把 Bearer 暴露到 URL。
- 服务端：`StaticFiles.serveWorkspaceFile` 增加仅位图白名单的 inline 模式（如 `inline=1`），`X-Content-Type-Options: nosniff`，大小上限配置化；**SVG/HTML/JS 永不 inline**。`tests` 加路径越界、MIME、大小上限、SVG 仍 attachment 的用例。
- `ImageSketchPane.tsx`：`<img src={asset.objectUrl} alt={title}>` + loading/error；超限/加载失败回退原下载链接。

### 8.3 对话内 ```` ```mermaid ````（后续）

- 在 `Markdown.ts` 的 fence 规则中识别 `langName === 'mermaid'`，输出经过转义的占位容器（`data-mermaid-source` 或等效方式），挂载后的升级器用同一个 `DiagramRuntime.defaultRenderer()` 渲染为 `iframe sandbox=""`；
- 流式阶段仅闭合围栏升级；失败保留代码块；主题切换复用 `DiagramPane` 的观察逻辑（或把升级托管到组件）；需要单独的浏览器判据覆盖流式/重挂/安全；
- 不要在 `highlight` 同步回调里渲染 Mermaid（异步 + 体积/安全原因），也不要破坏现有 KaTeX/Markdown HTML 缓存语义。

---

## 9. 与旧版设计的差异说明（给评审）

| 项 | DESIGN.md 初版草案 | 本实现级设计（以本文为准） |
|---|---|---|
| Mermaid 依赖 | `mermaid` 单包，动态 import | `@mermaid-js/mermaid-base` + 5 个按需图型包，逐图型懒加载，显著缩小安装/打包面 |
| 渲染 API | v11 风格 `initialize` + 临时 DOM 清理 | v13 DOM-less `render(id, text, {config})`；按次 config，无需临时 DOM 清理 |
| 安全等级 | `securityLevel:'strict'` | v13 `securityLevel:'stricter'` + `imageLabels:false` + Mermaid 内置 `limits` |
| 文件大小保护 | 仅应用层 `diagramMaxSourceChars` | 应用层前置检查 + `limits.maxSourceLength` 双保险；其余 Mermaid 默认上限保留 |
| 组件加载 | 未明确 | `DiagramPane` 静态导入（避免 React.lazy 失败打穿面板错误边界）；Mermaid 本体动态；如果未来要压入口，另设计局部错误边界后再懒加载组件 |
| 样式位置 | `web/styles/shell.css` 追加 | 新增组件级 `web/src/ui/components/sketch/diagram.css`，随组件进入初始 CSS；避免 `web/styles` 孤儿门禁与全局样式表扩张，预算按实测计 |
| 预算现状 | 按 12-24 基线估算余量 | 实测当前入口已 FAIL（454356 / 440000），需单列既有负债与本次增量 |
| 错误码 | 4 种 | 增加 `unsupported_diagram`；底层 `MermaidError.code` 映射，详情用 `shortMessage` |

以上差异不影响 DESIGN.md 的需求条目、调用边界、测试范围与 P1 规划；实现评审请以本文的代码契约与安全/构建细节为最终依据。

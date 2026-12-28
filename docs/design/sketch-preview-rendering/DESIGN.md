# 草图渲染（出图）需求与详细设计

> 日期：2026-12-28（Asia/Shanghai） · 状态：**已实现（P0）；验证记录见 [IMPLEMENTATION.md](IMPLEMENTATION.md)**
> 关联问题：当前任务调用 `sketch_write` 后“不能出图”
> 范围：Web 工作台右栏文件预览；P0 解决 `.mmd` Mermaid 草图出图，P1 扩展 SVG/位图与对话内 Mermaid 代码块渲染
> 结论：**直接根因在前端（缺少草图渲染链路），内核 `sketch_write` 与模型调用均正常。**
> 实现级代码细节已单独细化：[CODE-DESIGN.md](CODE-DESIGN.md)。以下内容覆盖本文件旧表述并以该文为准：Mermaid 采用 13.x 的 `@mermaid-js/mermaid-base` + 按需图型包（不是整包 `mermaid`）、DOM-less `render` + per-call config、`securityLevel:'stricter'`、Mermaid 内置 `limits`、`DiagramPane` 静态导入（不用 `React.lazy`）、组件级 `diagram.css`。实施前工作树已有入口预算负债，最终基线/上限已按实测更新到 `scripts/web-bundle-budget.json`，当前实测与门禁结果见 [IMPLEMENTATION.md](IMPLEMENTATION.md)。最终实现把 Mermaid 解析/布局/SVG 生成放入专用 Web Worker（`MermaidWorker.ts`），主线程只保留主题、缓存、队列与 iframe 展示；`sandbox=""` + CSP 仍守住最终 SVG 展示，Worker 隔离线程与主窗口 DOM。读取层已截断的文件不会按完整草图渲染。

---

## 0. 结论摘要

本次任务“不能出图”不是单点 bug，而是三条已存在链路的**最后一公里缺失**：

1. 模型已经按内核工具契约调用 `sketch_write`，3 次全部成功，落盘为 `.mmd`（Mermaid 文本）。
2. 后端 `workspace.readFs` 已能把 `.mmd` 作为 UTF-8 文本读回，`FileController.openFile` 也正常创建 `FileView` 并推入右栏标签。
3. 前端 `FileTab.renderBody` 只有 **代码高亮 / Markdown / 纯文本** 三个分支；`FileKindClassifier` 不认识 Mermaid/SVG/图片，`Highlight.langOf` 也不认识 `.mmd`，所以最终落入 `<pre>` 原样展示 Mermaid 源码。前端依赖里没有 Mermaid，构建产物中 `mermaid` 出现次数为 0。

因此解决方案的主战场是 **前端预览层**：

- 新增纯模型层的“预览类型”判定；
- 新增按需加载、串行执行、有缓存/长度上限的 Mermaid 渲染适配器；
- 新增以沙箱 iframe + CSP 为边界的草图预览组件；
- 修正产物卡片的“图片”错误标签；
- 补上构建分块、预算、依赖、i18n 与判据；
- P0 **不改内核、不改后端 RPC、不改模型提示词**。

---

## 1. 背景与现场证据

### 1.1 现场还原

当前会话 `请你检查下当前项目`（工作区 `D:\work\new_work_0000001`）中：

| 时间（本地） | 事件 | 证据 |
|---|---|---|
| 19:12:36 | 用户要求“显出优化重构设计文档和草图” | 会话事件 `user` |
| 19:13:54 | 第 1 次 `sketch_write`：`name=量化重构-目标分层架构`，`format=mermaid` | 会话日志第 545–546 行，`ok: true` |
| 19:13:57 | 第 2 次 `sketch_write`：`name=量化重构-数据流管线`，`format=mermaid` | 会话日志第 549–550 行，`ok: true` |
| 19:14:00 | 第 3 次 `sketch_write`：`name=量化重构-迁移路线`，`format=mermaid` | 会话日志第 553–554 行，`ok: true` |
| 19:14:00 后 | 3 个文件落到 `D:\work\new_work_0000001\.attestkern\sketches\*.mmd` | 文件大小 1442 / 1016 / 1136 字节 |

3 次工具回执均为成功，文件内容完整。内核 `SketchWriteTool` 的格式白名单就是 `mermaid → .mmd`、`svg → .svg`、`text → .txt`，写入的是原始文本，**不负责渲染**。

### 1.2 当前实现的逐段代码逻辑

#### （1）内核：`sketch_write` 只保存源文件

路径：`node_modules/@attestkern/kernel/dist/kernel/adapters/tool/meta/sketchWriteTool.js`

- `FORMAT_EXTENSIONS`（第 11–15 行）：`mermaid: 'mmd'`、`svg: 'svg'`、`text: 'txt'`。
- `handle()`（第 62–101 行）：
  - 取 `name` / `content` / `format`（缺省 `mermaid`）；
  - 校验格式白名单、名称非空、内容非空；
  - 用 `时间戳-slug.扩展名` 在 `.attestkern/sketches/` 下落盘；
  - 成功回执为 `草图已保存: <相对路径>（<字符数> 字符，格式 <format>）`。
- 它**没有** Mermaid 解析、SVG 渲染、PNG 生成，也没有语法校验；这是当前工具契约的设计，不是故障。

#### （2）模型：按工具提示选择 Mermaid，调用成功

- 会话中实际工具集为 `list_dir / shell / read_file / todo_write / shell_job / grep / run_code / ask_user / tool_search / sketch_write / write_file / edit`，没有独立的“图片生成”工具。
- 内核工具描述建议“先用 mermaid 画结构/流程/时序，或用 svg 画界面草图，再调用 `sketch_write` 保存”；模型选择了默认且推荐的 `mermaid`，3/3 成功。
- 因此不存在“模型没调用工具”“模型参数非法”“模型输出被截断”等失败证据。

#### （3）事件与产物解析：`.mmd` 能被正确识别为产物

- `web/src/ui/models/ArtifactResolver.ts`：
  - `SPECS.sketch_write = { kind: 'sketch', pathFields: [] }`（第 39–47 行）；
  - `sketch_write` 的路径从工具结果回执正则 `已保存[:：]\s*([^\s（(]+)` 回读（第 49–53、68–79、109–113 行）；
  - 路径归一化后得到 `.attestkern/sketches/20261228-191354-量化重构-目标分层架构.mmd`，`kind='sketch'`。
- `web/src/ui/models/TurnSummary.ts`（第 133–155 行）把成功的 `sketch_write` 回执作为 artifact-only 行补入“本轮结果”，因此卡片能列出草图文件。

结论：**从内核落盘 → 工具回执 → 产物解析 → 结果卡片，这条链是通的。**

#### （4）打开文件：文本读取成功，但语言识别为未知

- `web/src/ui/controllers/FileController.ts` `openFile()`（第 47–78 行）：
  1. 调 `api.workspace.readFs(path)`；
  2. 后端 `WorkspaceTree.readFile()`（`src/apps/server/services/WorkspaceTree.ts` 第 118–137 行）用 `SafeFs.safeReadFile()` 做工作区越界校验后读入，默认最多 200000 字节；
  3. 以 `buf.includes(0)` 判定二进制；`.mmd` 是文本，返回 `isBinary:false` 与完整 UTF-8 `content`；
  4. 前端构造 `FileView { title, meta, content, lang }`，其中 `lang = langOf(r.path)`。
- `web/src/ui/Highlight.ts` 的 `LANG_CLASS`（第 19–25 行）没有 `.mmd` / `.svg`；`langOf(path)`（第 28–36 行）返回 `''`。
- `web/src/ui/Shared.ts` 的 `FileView`（第 40–46 行）只有 `title/meta/content/lang`，不包含文件种类或二进制资源引用。

结论：**后端与打开逻辑正常；问题只在于 `FileView.lang` 变成空串后，前端把它当纯文本。**

#### （5）右栏渲染：只有三个分支，`.mmd` 落入 `<pre>`

- `web/src/ui/components/RightPanel.tsx` 只负责文件/网页标签容器，`FilePane` 把 `children`（即 `FileTab`）放进右栏（第 404–409 行）；“预览”按钮只对 HTML 文件显示（`isPreviewable()`，第 208–217 行）。
- `web/src/ui/App.ts` 第 566 行把 `FileTab` 作为 `RightPanel` 的 children 注入，当前文件内容只依赖 `s.fileView`。
- `web/src/ui/components/tabs/FileTab.tsx` 的 `renderBody()`（第 34–53 行）：
  ```ts
  if (FileKindClassifier.isCode(lang)) return <CodeSurface ... />;
  if (FileKindClassifier.isMarkdown(lang)) return <div className="file-md-scroll">{renderMarkdown(...)}</div>;
  return <pre className="file-content">{fileView.content}</pre>;
  ```
- `web/src/ui/models/FileKindClassifier.ts`（第 4–55 行）：
  - `CODE_LANGS` 含 js/ts/html/json 等；
  - `MD_LANGS` 只有 `md/markdown`；
  - `classify()` 只返回 `'code' | 'markdown' | 'plain'`，没有 Mermaid/SVG/图片概念。
- 所以打开 `.mmd` 时：`isCode('') = false`、`isMarkdown('') = false` → 返回 `<pre>` 原样展示。

**这就是“不能出图”的直接根因。**

#### （6）其他入口同样没有渲染

- `web/package.json` 第 12–20 行依赖只有 `antd / highlight.js / katex / markdown-it / react / react-dom`，没有 Mermaid；源码和构建产物中均无 Mermaid 引用。当前 `web/dist/assets` 的 58 个 JS 文件里搜索 `mermaid` 命中 0 次。
- `web/src/ui/Markdown.ts` 的代码块规则（第 579–609 行）把所有围栏代码块都交给 highlight.js + `<pre><code>`；模型若在回复中直接写 ```` ```mermaid ````，也只会显示源码，不会渲染。
- `web/src/ui/components/stream/TurnSummaryCard.tsx` 第 126–131 行把所有 `kind === 'sketch'` 的产物都标成“图片”，但 `.mmd` 实际是文本草图；第 42–53 行的图标选择也没有给草图独立图标。这会让用户以为“图片坏了”。

#### （7）已有测试掩住了该缺口

- `web/test/TurnSummaryCard.test.ts` 第 53–54 行仍用 `sketch_write` 输出 `web/archive/turn-summary.png（1280×900）` 作为夹具，第 89 行断言类型徽标为“图片”。这是旧形态夹具，与当前内核默认产出 `.mmd` 不一致。
- `web/test/ArtifactResolver.test.ts` 第 29–40 行已正确覆盖 `.mmd` 路径解析，但只测路径/kind，不测渲染。
- `web/test/UiModels.test.ts` 第 17–25 行只测 code/markdown/plain 分类，没有 Mermaid/SVG/图片用例。

### 1.3 当前实现缺口清单

| 编号 | 缺口 | 现状证据 | 影响 | 优先级 |
|---|---|---|---|---|
| G1 | 无 Mermaid 渲染能力 | `web/package.json`、`Markdown.ts`、`FileTab.tsx` 均无 mermaid | `.mmd` 永远显示源码 | P0 |
| G2 | 无预览类型模型 | `FileKindClassifier.ts` 只有 code/markdown/plain | 后续 SVG/图片也无处挂载 | P0 |
| G3 | 无渲染失败/超长/空内容降级 | `FileTab` 只做空内容早返回；没有错误状态 | 坏图可能白屏或抛错 | P0 |
| G4 | 产物卡片标签错误 | `TurnSummaryCard.tsx:126-131` 把 sketch 标为“图片” | 用户误判产物形态 | P0 |
| G5 | 测试夹具滞后于内核 | `TurnSummaryCard.test.ts:53-54,89` | 门禁绿灯但真实链路未覆盖 | P0 |
| G6 | 无构建分块/预算方案 | `vite.config.ts:62-76` 的 `vendor-antd` 会把新第三方包吸进首屏组；总 gzip 余量仅约 125 KB | 直接加 Mermaid 会导致首屏/总预算超限 | P0 |
| G7 | 无主题与无障碍约定 | 文件区只服务文本/代码 | 深色主题下 Mermaid 默认配色可能不匹配；键盘/朗读体验缺失 | P0/P1 |
| G8 | 无 SVG/位图预览通路 | `FileController` 对二进制把 `content` 置为“无法预览”字符串；`/files` 默认 `Content-Disposition: attachment` | `.svg`/`.png` 仍不能出图 | P1 |
| G9 | 对话内 ```` ```mermaid ```` 不渲染 | `Markdown.ts` fence 规则只做代码高亮 | 模型在回复里直接画图仍只能看源码 | P1/P2 |

---

## 2. 需求方案

### 2.1 目标

1. **P0 必须完成**：用户在本轮结果卡（默认入口）或文件树中可见的 `.mmd` 草图点击后，右栏默认显示渲染后的 Mermaid 图；同时可切换查看源码。`sketch_write` 默认落入隐藏目录 `.attestkern/sketches`，文件树按既有规则跳过隐藏目录；因此默认产物由结果卡打开，文件树入口覆盖可见工作区里的 `.mmd`。
2. **P0 必须完成**：任何渲染失败（库加载失败、Mermaid 语法错误、空内容、超长/截断）都必须显示明确错误态并可一键回到源码，不得白屏、卡死、抛出未处理异常。
3. **P0 必须完成**：Mermaid 内容只在隔离环境渲染，不进入主文档上下文，不执行脚本、不访问外部网络。
4. **P0 必须完成**：产物卡片不再把 `.mmd` 标成“图片”；测试与真实内核回执一致。
5. **P1 增强**：`.svg` 草图安全预览、常见位图（png/jpg/jpeg/gif/webp/bmp/avif/ico）预览、对话内 ```` ```mermaid ```` 代码块渲染。
6. **P2 增强**（不在本期必需范围）：缩放/平移/全屏、导出 PNG/SVG、对话内联缩略图。

### 2.2 非目标

- 不要求大模型“直接生成 PNG/JPG”；当前工具面没有图像生成工具，这属于另一个能力，不是本次故障。
- 不修改内核 `sketch_write` 契约、不升级内核包、不改模型提示词。
- P0 不改后端 RPC / 数据库 / 鉴权协议；`fs.read` 已能读回 `.mmd` 与 `.svg` 文本。
- 不引入 CDN、远程字体、远程脚本；继续遵守“离线可用”铁律。
- 不把 Mermaid SVG 直接注入主应用的 DOM/HTML（避免绕过现有 `html:false` 安全姿态）。

### 2.3 需求清单与验收口径

| 需求 ID | 优先级 | 需求 | 验收口径 |
|---|---|---|---|
| SR-01 | P0 | 识别 `.mmd` 为 Mermaid 草图 | `langOf('x.mmd') === 'mermaid'`；分类器返回 `mermaid`；大小写与路径分隔符兼容 |
| SR-02 | P0 | 右栏默认渲染 Mermaid | 打开有效 `.mmd` 后出现渲染后的图（iframe 内含 `<svg>`），默认不显示 `<pre>` 源码 |
| SR-03 | P0 | 源码切换 | 工具栏或错误卡可进入源码视图，完整显示原始 Mermaid 文本；可切回预览 |
| SR-04 | P0 | 加载态 | 首次加载 Mermaid 异步块或渲染期间显示“正在渲染草图…”占位，不空白 |
| SR-05 | P0 | 错误降级 | 语法错误/加载失败/超限/空内容显示 `role="alert"` 错误卡 + 查看源码 + 重试；被截断的文件显示专用截断错误且只提供查看源码；不卸载整个工作台 |
| SR-06 | P0 | 安全隔离 | iframe `sandbox=""`、CSP `default-src 'none'`、Mermaid `securityLevel:'stricter'`；无脚本/网络请求 |
| SR-07 | P0 | 主题适配 | 跟随 `data-theme` / `data-scheme`，明暗切换后自动重渲染并保持可读对比 |
| SR-08 | P0 | 大输入保护 | 超过 `diagramMaxSourceChars` 拒绝渲染并提示；`fs.read` 截断的文件不得当完整草图渲染 |
| SR-09 | P0 | 产物标签 | `.mmd` 显示“Mermaid 草图”，`.svg` 显示“SVG 草图”，`.txt` 草图显示“文本草图”，位图才显示“图片” |
| SR-10 | P0 | 离线与预算 | Mermaid 动态 chunk 随构建产物本地提供；入口/首屏不含 Mermaid；预算门禁通过且更新有记录 |
| SR-11 | P0 | 测试 | 先写能红的用例；覆盖成功/失败/超限/安全/标签；`web:test`、`typecheck:web`、`web:build`、`verify` 全绿 |
| SR-12 | P1 | SVG 预览 | `.svg` 以沙箱 iframe 安全渲染，同样支持源码切换与错误态 |
| SR-13 | P1 | 位图预览 | `.png/.jpg/...` 通过带鉴权的二进制通路显示 `<img>`，对象 URL 释放，超限回退下载 |
| SR-14 | P1 | 对话内 Mermaid | 助手消息中 ```` ```mermaid ```` 渲染为图，失败回退代码块 |

### 2.4 关键约束（实现时必须遵守）

1. **离线可用**：Mermaid 及全部依赖必须由 Vite 打进本地产物，懒加载 chunk 由主服务/桌面端同源托管。
2. **复用优先**：扩展 `FileKindClassifier` / `FileTab` / `TurnSummaryCard`，不另造平行文件分类器；沿用 `FileView`、`FileTabs`、`RightPanel`、`ApiClient` 现有架构。
3. **依赖治理**：新增 Mermaid 需在实现 PR 说明为何现有依赖不够、许可证（Mermaid 为 MIT）、传递依赖与退出计划，并过 `npm audit`。若整体体积不可接受，在相同 `MermaidRenderer` 接口后替换更轻的渲染器，不改组件与调用点。
4. **安全 fail-closed**：解析不出、加载失败、超限、渲染异常一律降级源码；不把未受信任 SVG 注入主文档。
5. **配置不硬编码**：长度/缓存条数/字符预算等放入 `packages/contracts/src/config/app.json`，同步 Web/Server 两侧 `UiTunables/WebTunables` 与 `tests/RuntimeConfig.test.ts`，不新增魔法常量。
6. **文案进词条**：所有新增中文 UI 文案走 `t()` 并补 `web/src/ui/i18n/en/Files.ts`（或对应分片），过 `I18nCoverage` / `WebHardcodedText` / `WebTableI18n`。
7. **不破坏现有文件视图**：代码/Markdown/纯文本的渲染、下载、标签切换、右栏宽度与滚动行为不回归。

---

## 3. 总体设计

### 3.1 设计原则

- **渲染是视图层职责**：内核/模型只负责产出草图源文本，前端负责把源文本转为可看的图。这样对历史 `.mmd`、用户手工创建的 `.mmd`、插件写出的 `.mmd` 都一致生效。
- **先分类、再渲染**：`FileKindClassifier.previewKindOf()` 是唯一判定入口，`FileTab` 不再自己堆 if/else 猜扩展名。
- **渲染器可替换、可注入**：`DiagramPane` 依赖接口，不直接 new Mermaid；真实实现在组合层装配，测试注入假渲染器。
- **隔离优先**：渲染结果不进入主 DOM；沙箱 iframe + CSP 是硬边界，Mermaid `strict` 是应用层配置，二者叠加。
- **可观测的降级**：错误有明确原因码（`empty / too_large / load_failed / render_failed`）与可读文案；源码始终可看。

### 3.2 目标架构图

```mermaid
flowchart LR
  subgraph 现状_已通
    K[sketch_write 成功<br/>.attestkern/sketches/*.mmd] --> AR[ArtifactResolver<br/>从回执解析路径]
    AR --> TS[TurnSummary / 结果卡]
    AR --> FC[FileController.openFile]
    FC --> FS[workspace.readFs<br/>SafeFs 文本读取]
    FS --> FV[FileView{content, lang}]
  end

  subgraph 目标_新增前端渲染层
    FV --> FK[FileKindClassifier<br/>previewKindOf]
    FK -->|mermaid| DP[DiagramPane]
    FK -->|svg P1| SP[SvgSketchPane]
    FK -->|image P1| IP[ImageSketchPane]
    DP --> MR[MermaidRenderer<br/>串行队列/缓存/长度上限/错误码]
    MR -->|动态 import 懒块| MM[mermaid + 依赖]
    MR -->|SVG + theme| DD[DiagramDocument<br/>CSP/srcdoc 组装]
    DD --> IF[iframe sandbox="" srcdoc]
    DP --> SRC[源码视图 pre]
    DP --> ERR[错误卡 + 查看源码/重试]
  end

  TS -->|点击文件行| FC
```

### 3.3 目标调用时序

```mermaid
sequenceDiagram
  actor U as 用户
  participant TS as 结果卡/文件树
  participant FC as FileController
  participant API as workspace.readFs
  participant FT as FileTab
  participant DP as DiagramPane
  participant MR as MermaidRenderer
  participant MM as Mermaid 懒加载块

  U->>TS: 点击 .mmd 草图行
  TS->>FC: openFile(path)
  FC->>API: rpc fs.read {path}
  API-->>FC: {content, isBinary:false, ...}
  FC-->>FT: FileView{title, content, lang:'mermaid'}
  FT->>DP: previewKindOf = mermaid
  DP->>MR: render({source, title})
  MR->>MR: 空/超长检查 + 缓存命中检查+入队
  MR->>MM: 动态 import（首次）
  MR->>MM: render(id, source, {config: stricter + theme + limits})
  MM-->>MR: svg 或异常
  alt 成功
    MR-->>DP: {ok:true, svg, theme}
    DP->>DP: DiagramDocument.forSvg + sandbox iframe
    DP-->>U: 渲染后的图
  else 失败
    MR-->>DP: {ok:false, reason, message}
    DP-->>U: 错误卡 + 查看源码 / 重试
  end
```

### 3.4 方案对比与取舍

| 方案 | 做法 | 优点 | 缺点/结论 |
|---|---|---|---|
| **A. 前端懒加载官方 Mermaid（选定）** | 动态 `import('@mermaid-js/mermaid-base')` + 按需图型包，渲染为 SVG + 沙箱 iframe | 成熟解析器、离线、与现有 KaTeX 懒加载模式一致、覆盖已登记图型且按图型懒加载 | 体积/传递依赖仍可观；靠 slim 分包、懒加载与预算评审控制，接口可替换 |
| B. 内核渲染成 SVG/PNG 再落盘 | 改 `SketchWriteTool` 调 mermaid-cli/浏览器 | 产物直接是图 | 内核新增重依赖、已有 `.mmd` 文件与手工 `.mmd` 仍无法显示；渲染属视图职责；否决 |
| C. 前端静态 import Mermaid | 直接进入口 bundle | 实现最省事 | 入口/首屏预算必炸；否决（按 KaTeX 先例必须懒加载） |
| D. 前端走 CDN 加载 Mermaid | `<script src=...>` 或 import URL | 不加包体积 | 违反离线铁律、供应链风险、CSP 失败；否决 |
| E. 服务端无头浏览器渲染 | Playwright/headless 截图/转 SVG | 前端零体积 | 需浏览器运行时、CPU/内存 DoS 面，纯 serve 环境没有；否决 |
| F. 直接拿 `/files` 或 PreviewServer 显示 | `<img src="/files?...">` 或预览源 URL | 复用已有服务 | `/files` 为附件下载语义（`Content-Disposition: attachment`），且 `.attestkern` 是点目录被预览源拒绝；无法承载 Mermaid 源文本；否决为 P0 主方案 |
| G. 自己写 Mermaid 子集渲染器 | 手写 flowchart 布局 | 体积小 | 不兼容真实 Mermaid 语法（当前 3 张草图含 subgraph/classDef/HTML 标签等），维护无底洞；否决 |
| H. 让模型直接输出 SVG 替代 Mermaid | 改提示词 | 看似简单 | 不可靠、SVG 安全渲染仍需前端实现，且历史 `.mmd` 仍坏；只能作为补充，不能解决根因 |

---

## 4. 详细设计

### 4.1 预览类型模型与文件分类

#### 4.1.1 扩展 `FileKindClassifier`（复用，不新建平行类）

在 `web/src/ui/models/FileKindClassifier.ts` 增加：

```ts
/** 文件预览类型（视图层唯一判定口径）。 */
export type FilePreviewKind = 'code' | 'markdown' | 'mermaid' | 'svg' | 'image' | 'plain';

/** Mermaid 语言标识（lang 或扩展名）。 */
const MERMAID_LANGS: ReadonlySet<string> = new Set(['mermaid', 'mmd']);
/** SVG 语言标识。 */
const SVG_LANGS: ReadonlySet<string> = new Set(['svg']);
/** 位图扩展名（不含 SVG：SVG 走文本 + 沙箱渲染）。 */
const IMAGE_EXTENSIONS: readonly string[] = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif', '.ico'];

export class FileKindClassifier {
  /**
   * 是否为 Mermaid 草图（接受语言 id 或路径）。
   * @param langOrPath 语言 id / 文件路径
   * @returns 命中返回 true
   */
  public static isMermaid(langOrPath: string | undefined): boolean { /* ... */ }

  /**
   * 是否为 SVG 草图（接受语言 id 或路径）。
   * @param langOrPath 语言 id / 文件路径
   * @returns 命中返回 true
   */
  public static isSvg(langOrPath: string | undefined): boolean { /* ... */ }

  /**
   * 是否为可直接展示的位图（不含 SVG）。
   * @param langOrPath 语言 id / 文件路径
   * @returns 命中返回 true
   */
  public static isRasterImage(langOrPath: string | undefined): boolean { /* ... */ }

  /**
   * 预览类型唯一判定：先识别专用渲染类型，再回退原有代码/Markdown/纯文本分类。
   * @param langOrPath 语言 id / 文件路径
   * @returns 预览类型
   */
  public static previewKindOf(langOrPath: string | undefined): FilePreviewKind {
    if (FileKindClassifier.isMermaid(langOrPath)) return 'mermaid';
    if (FileKindClassifier.isSvg(langOrPath)) return 'svg';
    if (FileKindClassifier.isRasterImage(langOrPath)) return 'image';
    if (FileKindClassifier.isCode(langOrPath)) return 'code';
    if (FileKindClassifier.isMarkdown(langOrPath)) return 'markdown';
    return 'plain';
  }

  // 保留现有 isCode / isMarkdown / isWebPage / classify 不变，避免破坏调用方与既有判据
}
```

判定细节：

- 输入既可能是 `lang`（如 `'mermaid'`），也可能是路径（如 `'.attestkern/sketches/a.mmd'`）；统一小写、去查询串、同时匹配语言标识与扩展名（复用 `isWebPage` 的双形态做法）。
- 优先级：`mermaid > svg > image > code > markdown > plain`，避免 `.mmd` 被误判为其他类型。
- `isRasterImage` 只认扩展名（`FileView.lang` 对二进制为空串，必须靠 `title` 路径判断）。
- 不使用 `any`；未知输入 fail-closed 到 `plain`，保持现有“未知语言按纯文本展示”的安全回退。

#### 4.1.2 扩展 `Highlight.langOf`

在 `web/src/ui/Highlight.ts` 的 `LANG_CLASS` 中补：

```ts
'.mmd': 'mermaid',
'.svg': 'svg',
```

这样 `FileController` 构造 `FileView` 时 `lang` 分别变为 `'mermaid'` / `'svg'`，路径栏也能显示语言标签；但 `CodeSurface` 不会接管它们（`CODE_LANGS` 不含 `mermaid`/`svg`），仍由预览分类决定分支。`MermaidRenderer` 不依赖 `langOf` 做最终判定，避免重复口径。

### 4.2 文件打开链路

#### 4.2.1 文件读取与 `FileController`（实现后修订）

`.mmd` 与 `.svg` 都是文本，`api.workspace.readFs(path)` 返回 `content`、`isBinary`、`truncated`。`FileController.openFile()` 仍只做读取与写回视图，但需要把 `langOf` 得到的 `'mermaid'/'svg'`、`isBinary` 与 `truncated` 一并写入 `FileView`；`FileTabs` 的合并逻辑与 `RightPanel` 标签容器保持不变。

#### 4.2.2 `FileView` 的边界

- 最终 `FileView` 为 `{ title, meta, content, lang?, isBinary?, truncated? }`：`isBinary` 让二进制占位文本不进入草图渲染，`truncated` 让被读取层截断的文件不按完整草图渲染；不向 `FileView` 塞二进制或 SVG 字符串内容。
- P1 位图预览必须新增显式资源字段，例如 `media?: { readonly mime: string; readonly url: string }` 或由 `FileController` 写入独立状态；禁止把二进制伪装成 `content` 字符串。

### 4.3 渲染服务：`MermaidRenderer`

> 实现级修订：本节伪代码为初版 v11 风格；实际采用 Mermaid 13 DOM-less API、`mermaid-base` + 按需图型包、per-call `config`、`limits`、`securityLevel:'stricter'`，详见 [CODE-DESIGN.md](CODE-DESIGN.md) §3.6–§3.7。

建议放在 `web/src/ui/diagram/`，与页面组件解耦。职责一句话：**把 Mermaid 源文本串行渲染为受隔离的 SVG，并给出可判定的成功/失败结果。**

#### 4.3.1 接口与依赖注入

```ts
/** Mermaid 渲染失败原因（机读码）。 */
export type DiagramFailureReason = 'empty' | 'too_large' | 'load_failed' | 'render_failed';

/** 渲染输入（一个参数对象，便于扩展）。 */
export interface DiagramRenderInput {
  /** 草图源文本（Mermaid）。 */
  readonly source: string;
  /** 文件标题，仅用于错误信息/可访问性，不参与解析。 */
  readonly title: string;
}

/** 渲染结果（判别联合，调用方必须处理失败分支）。 */
export type DiagramRenderResult =
  | { readonly ok: true; readonly svg: string; readonly theme: DiagramTheme }
  | { readonly ok: false; readonly reason: DiagramFailureReason; readonly message: string };

/** 最小 Mermaid API 面（只声明本仓消费的方法，避免把整个第三方类型扩散到业务层）。 */
interface MermaidApi {
  initialize(config: Readonly<Record<string, unknown>>): void;
  render(id: string, text: string): Promise<{ readonly svg: string }>;
}

/** Mermaid 异步包加载器：幂等、失败可重试、测试可替换。 */
export class MermaidBundleLoader {
  private pending: Promise<MermaidApi> | undefined;

  /**
   * 动态加载 Mermaid（首次才下载独立 chunk）。
   * @returns 可用的最小 API 面
   */
  public async load(): Promise<MermaidApi> {
    if (this.pending === undefined) {
      this.pending = import('mermaid').then((mod) => normalizeMermaidModule(mod), () => {
        this.pending = undefined;
        throw new Error('mermaid bundle load failed');
      });
    }
    return this.pending;
  }
}

/** 渲染器：空/超长检查 → 缓存 → 串行队列 → Mermaid 渲染。 */
export class MermaidRenderer {
  /**
   * @param loader Mermaid 包加载器（构造注入）
   * @param themes 主题解析器（构造注入，读取当前 CSS token）
   * @param options 长度/缓存配置（唯一来源 UI_TUNABLES）
   */
  public constructor(
    private readonly loader: MermaidBundleLoader,
    private readonly themes: DiagramThemeResolver,
    private readonly options: MermaidRendererOptions,
  ) {}

  /**
   * 渲染一张 Mermaid 草图。
   * @param input 源文本与标题
   * @returns 成功 SVG 或失败原因/文案；不向调用方抛解析异常
   */
  public async render(input: DiagramRenderInput): Promise<DiagramRenderResult> { /* 见 4.3.3 */ }
}
```

`MermaidRendererOptions` 只由 `UI_TUNABLES` 构造（见 4.7），不在类内写死数字。组件层可通过 props 注入 `DiagramRenderer` 接口（或传 `MermaidRenderer` 实例），测试用假渲染器；生产组合根创建单例。

#### 4.3.2 Mermaid 配置

每次串行渲染前（或主题变化后）调用 `initialize`，配置至少包含：

```ts
{
  startOnLoad: false,
  securityLevel: 'stricter',
  suppressErrorRendering: true,
  theme: 'base',
  fontFamily: theme.fontFamily,
  themeVariables: {
    background: theme.background,
    primaryColor: theme.surface,
    primaryTextColor: theme.text,
    primaryBorderColor: theme.line,
    lineColor: theme.line,
    textColor: theme.text,
    secondaryColor: theme.surface,
    tertiaryColor: theme.surface,
    edgeLabelBackground: theme.background,
    clusterBkg: theme.surface,
    clusterBorder: theme.line,
  },
}
```

要点：

- `securityLevel: 'stricter'`：禁止点击事件/脚本化交互与未净化标签。
- `suppressErrorRendering: true`：让非法语法走 rejection，便于我们显示错误卡，而不是 Mermaid 自己往页面注入错误 SVG。
- 保持 Mermaid 默认 HTML labels（`flowchart.htmlLabels` 不显式关闭）：当前模型草图大量使用 `<br/>`，关闭 HTML labels 可能导致换行/中文排版变差。HTML labels 只在沙箱 iframe 中出现，不进入主文档。
- `initialize` 是 Mermaid 的全局配置，因此在串行队列内执行，防止多图并发时主题/配置互相覆盖。

#### 4.3.3 渲染流程（伪代码）

```ts
public async render(input: DiagramRenderInput): Promise<DiagramRenderResult> {
  if (input.source.trim() === '') {
    return failure('empty', '草图为空');
  }
  if (input.source.length > this.options.maxSourceChars) {
    return failure('too_large', '草图源码超过渲染上限，请查看源码');
  }
  const theme = this.themes.resolve();
  const cacheKey = `${theme.key}\u0000${input.source}`;
  const cached = this.readCache(cacheKey);
  if (cached !== undefined) return { ok: true, svg: cached, theme };

  return this.enqueue(async () => {
    const recheck = this.readCache(cacheKey);
    if (recheck !== undefined) return { ok: true, svg: recheck, theme };
    let api: MermaidApi;
    try {
      api = await this.loader.load();
    } catch {
      return failure('load_failed', '草图渲染组件加载失败，请重试或查看源码');
    }
    const renderId = `attestkern-diagram-${++this.sequence}`;
    try {
      api.initialize(this.buildConfig(theme));
      const { svg } = await api.render(renderId, input.source);
      this.writeCache(cacheKey, svg);
      return { ok: true, svg, theme };
    } catch (error) {
      return failure('render_failed', `草图渲染失败：${describeError(error)}`);
    } finally {
      removeTemporaryNode(renderId);
    }
  });
}
```

实现细节与边界：

- **串行队列**：内部维护 `tail: Promise<void>`（或单 worker 队列），所有 `render` 任务按调用顺序执行；Mermaid 渲染失败不能把队列毒死（队尾必须接受 `catch` 后继续）。
- **重复渲染去重/缓存**：缓存只存成功 SVG；key 包含 `theme.key` 与源码，主题变化自动重渲染。缓存按条数与总字符数双上限淘汰（使用注入配置，参照 `Markdown.ts` 的 `htmlCache` 有界 LRU 思路）。
- **缓存写入时机**：成功返回后写；缓存满时清空或按 LRU 淘汰（具体策略与 Markdown 一致，避免无界增长）。
- **唯一 ID**：`renderId` 单调递增；`finally` 中按 id 清理临时 DOM，避免残留节点。
- **异常隔离**：`loader.load()` 失败与 `render()` 失败分别归类；错误消息不直出 HTML，由 React 文本节点渲染。
- **加载失败重试**：`MermaidBundleLoader` 在 promise reject 后清空 `pending`，下次调用可重新 `import`；组件“重试”按钮触发新的 render。
- **上限**：`maxSourceChars` 来自 `UI_TUNABLES.diagramMaxSourceChars`；`fs.read` 默认 200000 字节上限若是截断内容，其长度通常大于该渲染上限，会被拒绝渲染并提示源码，避免把半截源码当完整图。

### 4.4 预览组件：`DiagramPane`

建议新文件：`web/src/ui/components/sketch/DiagramPane.tsx`。

#### 4.4.1 组件职责

一句话：**把一份 Mermaid 源文本呈现为可预览、可切源码、带加载/错误态的右栏面板。** 只负责视图状态与交互，不解析 Mermaid（交给 `MermaidRenderer`）。

入参：

```ts
export interface DiagramPaneProps {
  /** 草图源文本。 */
  readonly source: string;
  /** 文件标题/路径（用于 iframe title、错误提示与 key 重置）。 */
  readonly title: string;
  /** 测试/嵌入可注入；缺省使用组合根单例。 */
  readonly renderer?: DiagramRenderer;
}
```

#### 4.4.2 状态机

```mermaid
stateDiagram-v2
  [*] --> Loading
  Loading --> Ready: 渲染成功
  Loading --> Error: empty/too_large/load_failed/render_failed
  Ready --> SourceView: 点击“源码”
  SourceView --> PreviewView: 点击“预览”
  PreviewView --> Ready: 已有结果直接显示
  Error --> SourceView: 查看源码
  Error --> Loading: 重试 / 主题变化 / 源码变化
  Ready --> Loading: 主题变化
```

实现上分开两个独立状态：

- `viewMode: 'preview' | 'source'`（默认 `'preview'`）；
- `renderState: { kind: 'loading' } | { kind: 'ready'; svg: string; theme: DiagramTheme } | { kind: 'error'; reason; message }`。

关键行为：

- 挂载及 `source` / `title` / `themeRevision` 变化时发起渲染；用 `cancelled` 标志和单调递增 run token 丢弃过期结果，防止切换文件后旧结果覆盖新视图。
- 主题变化：`MutationObserver` 监听 `document.documentElement` 的 `data-theme`、`data-scheme` 属性；变化时递增 `themeRevision` 触发重渲染（`FileTab` 是 `memo`，不能依赖父组件重渲染）。卸载时 `disconnect()`。
- React StrictMode 下 effect 会双跑：渲染器队列保证串行，组件用取消标记保证只采用最后一次结果；临时 DOM 节点按 id 清理。
- 加载中显示 `正在渲染草图…`（带 `aria-busy`），不遮挡源码切换。
- 错误态显示 `role="alert"` 的错误卡（复用 `icon('alert')`），提供“查看源码”“重试”按钮；错误消息截断到合理长度（由展示常量控制）。
- 成功后显示 `iframe`：
  ```tsx
  <iframe
    className="diagram-frame"
    title={t('草图预览：{title}', { title })}
    sandbox=""
    referrerPolicy="no-referrer"
    srcDoc={DiagramDocument.forSvg(renderState.svg, renderState.theme)}
  />
  ```
- 工具栏：`预览 / 源码` 两个按钮用 `aria-pressed` 表示选中；P0 不做缩放/导出。
- 源码视图：`<pre className="file-content diagram-source" spellCheck={false}>{source}</pre>`，沿用现有纯文本样式与滚动链（`FileTab` 已确保 `.file-pane` 撑满高度）。
- 外层结构：

```text
.file-pane
  └─ .diagram-pane
       ├─ .diagram-toolbar（预览 / 源码）
       └─ .diagram-surface（加载态 | 错误卡 | 源码 pre | iframe）
```

#### 4.4.3 与 `FileTab` 的接线

`FileTab.renderBody()` 改为先走分类器：

```ts
function renderBody(fileView: FileView): ReactElement | null {
  if (fileView.content === '') return null;
  const lang = fileView.lang || langOf(fileView.title);
  const kind = FileKindClassifier.previewKindOf(lang || fileView.title);
  if (kind === 'mermaid') {
    return <DiagramPane key={fileView.title} source={fileView.content} title={fileView.title} />;
  }
  if (FileKindClassifier.isCode(lang)) return <CodeSurface content={clipped} lang={lang} />;
  if (FileKindClassifier.isMarkdown(lang)) {
    return <div className="file-md-scroll" spellCheck="false">{renderMarkdown(clipped)}</div>;
  }
  return <pre className="file-content" spellCheck={false}>{fileView.content}</pre>;
}
```

注意：

- 对 Mermaid 源文本建议先按 `UI_TUNABLES.diagramMaxSourceChars` 做上限判断（可交给渲染器），大文件不应先交给 `CodeSurface` 的 40000 字符截断逻辑后仍当完整图渲染。
- `key={fileView.title}` 让切文件时重置 `viewMode/渲染状态`；同一文件重新打开内容更新时由 `source` 变化触发重渲染。
- `FileTab` 继续 `memo`；组件 props 不变，父组件流式渲染不会造成无意义重渲染。
- SVG 分支可在 P1 加 `SvgSketchPane`，位图分支在 P1 加 `ImageSketchPane`，均为同一 `previewKindOf` 分支。

### 4.5 文档与安全隔离：`DiagramDocument`

建议新文件：`web/src/ui/diagram/DiagramDocument.ts`（无状态纯静态类，集中维护 CSP/样式模板，避免安全字符串散落）。

```ts
/** 把 Mermaid 生成的 SVG 组装成沙箱 iframe 的完整文档。 */
export class DiagramDocument {
  private constructor() {}

  /**
   * 生成带 CSP 与主题底色的 srcdoc。
   * @param svg Mermaid 渲染出的 SVG 字符串
   * @param theme 当前主题 token
   * @returns 可赋给 iframe srcDoc 的 HTML 文本
   */
  public static forSvg(svg: string, theme: DiagramTheme): string {
    return [
      '<!doctype html><html><head><meta charset="utf-8">',
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:">',
      `<style>html,body{margin:0;height:100%;background:${theme.background};}body{display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:12px;box-sizing:border-box;}svg{max-width:100%;height:auto;display:block;}</style>`,
      '</head><body>',
      svg,
      '</body></html>',
    ].join('');
  }
}
```

安全边界（按层）：

| 层 | 措施 | 作用 |
|---|---|---|
| Mermaid 输入 | `securityLevel:'stricter'` + 不使用 `htmlLabels:false` 之外的绕过 | 拒绝脚本/点击交互，净化标签 |
| 最终展示 | `<iframe sandbox="">`（无 `allow-scripts`、无 `allow-same-origin`） | 即使 SVG 含事件/脚本也不能执行，不能读工作台 DOM/Cookie |
| 文档内容 | `srcdoc` 内 CSP：`default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:` | 阻断网络外联与远程资源，避免数据泄露/追踪 |
| 主文档 | 不将 SVG 直接 `dangerouslySetInnerHTML` 注入页面 | 保持现有 Markdown `html:false` 的安全姿态 |
| 错误信息 | React 文本节点输出，不拼 HTML | 防止错误消息注入 |
| 外部链接 | `referrerPolicy="no-referrer"` | 不向外部泄漏地址 |

为什么不用 `<img src="data:image/svg+xml,...">`：虽然也能隔离脚本/网络，但 Mermaid 的 HTML labels（`<foreignObject>`）在部分浏览器/严格模式下渲染不一致；当前草图标签大量使用 `<br/>`，iframe 内联 SVG 更可靠。为什么不把 SVG 直接内联在主文档：会引入 XSS/样式污染风险，且与现有安全模型不一致。

### 4.6 产物语义修正

修改 `web/src/ui/components/stream/TurnSummaryCard.tsx`：

- 抽出 `kindLabelOf(file)`（或复用分类器）：
  - `FileKindClassifier.isMermaid(langOf(file.path))` → `t('Mermaid 草图')`；
  - `FileKindClassifier.isSvg(langOf(file.path))` → `t('SVG 草图')`；
  - `FileKindClassifier.isRasterImage(file.path)` → `t('图片')`；
  - `file.kind === 'sketch'`（例如 `.txt`）→ `t('文本草图')`；
  - 其余保持 `补丁` / `普通文件`。
- `fileIcon()`：`.mmd/.svg` 草图使用 `ruler`（已有绘制图标语义）或 `file`；位图使用 `image`；不再把 `.mmd` 当图片图标。
- 下载链接 `/files?path=` 保持原样（对 `.mmd` 是下载源文件，合理）；如需“下载渲染后 SVG/PNG”，属于 P2。
- `web/src/ui/models/TurnSummary.ts` 注释里“sketch_write 的图片”改为“sketch_write 的草图/图片产物”，避免语义漂移。
- `ArtifactResolver` 的 `kind: 'sketch'` 保持不变；路径解析不需要改（现有单测已覆盖 `.mmd`）。

### 4.7 配置、依赖与构建治理

#### 4.7.1 配置项（单一来源）

在 `packages/contracts/src/config/app.json` 的 `web` 段新增（初始建议值，实施时按性能实测确认）：

| 配置键 | 建议默认 | 用途 |
|---|---|---|
| `diagramMaxSourceChars` | `65536` | 渲染前源码长度上限（配合 `fs.read` 截断保护） |
| `diagramCacheEntries` | `8` | 成功 SVG 缓存的条数上限 |
| `diagramCacheChars` | `2000000` | 成功 SVG 缓存的字符总量上限 |

同步修改：

- `web/src/config/RuntimeConfig.ts` 的 `UiTunables` 接口；
- `src/apps/config/RuntimeConfig.ts` 的 `WebTunables` 接口（`tests/RuntimeConfig.test.ts` 要求 web/server 两侧与 `app.json` 键全集一致）；
- 消费点只读 `UI_TUNABLES.diagram*`，不在业务代码写数字；C 类安全常量（如 CSP 字符串）可命名常量并注释。
- 不新增固定 `diagramRenderTimeoutMs`：渲染已迁入专用 Worker；组件切换/卸载时以 `AbortSignal` 终止在途 Worker，源码长度上限、Mermaid 默认图规模上限与缓存共同控制风险，避免留下无法真正回收任务的“假超时”。

#### 4.7.2 依赖

> 实现级修订：不要安装整包 `mermaid`（会带入约 30 个图型包，unpacked 约 16.7 MB）。按 [CODE-DESIGN.md](CODE-DESIGN.md) §3.14 安装 `@mermaid-js/mermaid-base` + 按需图型包，并锁定相同精确版本；下方“mermaid 整包”表述以该节为准。

- 在 `web/package.json` 增加 Mermaid 运行时依赖（MIT）到 `dependencies`，由 `package-lock.json` 锁定版本。
- 不把 Mermaid 加到根 `dependencies`；它只属于 Web 前端构建。
- 实现 PR 需记录依赖准入说明：为何需要（成熟 Mermaid 解析/布局不可自造）、传递依赖规模、许可证、退出计划（同类渲染器替换 `MermaidBundleLoader`/`MermaidRenderer` 实现即可，组件与测试不受影响）。
- 运行 `npm audit`，若 Mermaid 传递依赖存在未修复高危项，必须评估并记录处置；不可带已知高危上线。

#### 4.7.3 动态加载与 Vite 分块（关键）

- `MermaidBundleLoader` 只允许 `import('@mermaid-js/mermaid-base')` 与各 `@mermaid-js/diagram-*` 的动态形式；禁止任何文件静态 `import` Mermaid（由静态判据把守，照 `Markdown.ts` 的 KaTeX 懒加载先例）。
- **必须同时改两份配置**：根 `vite.config.ts` 与 `web/vite.config.ts` 的 `build.rolldownOptions.output.advancedChunks.groups`。当前：
  ```ts
  { name: 'vendor-antd', test: /[\\/]node_modules[\\/](?!(?:katex|markdown-it|highlight\.js)[\\/])/ }
  ```
  该兜底组会把所有其他 `node_modules` 收进 `vendor-antd`，而 `vendor-antd` 是入口静态依赖，会把 Mermaid 拖进首屏。必须把 `@mermaid-js/*`（及安装审计确认的其它 Mermaid 传递依赖）从该组排除，让自动分块按动态 import 拆成 base 与各图型异步 chunk；不要把所有 `@mermaid-js/*` 合并成一个组，否则会破坏按图型懒加载。用 `web/dist/.vite/manifest.json` 验证：
  - 入口 chunk 与初始闭包不含 Mermaid 相关代码；
  - 首次打开草图时才请求 Mermaid 异步 chunk；
  - 无跨块循环依赖导致的初始化错误（参考 `vite.config.ts` 中历史循环块问题的注释）。

#### 4.7.4 预算门禁

实施前历史快照（2026-12-24 基线，尚未加入 Mermaid）：

> 2026-12-28 实施前实测 `web/dist` 已 FAIL：`entryRawBytes 454356 / 440000`（443.7 KB / 429.7 KB）；其余指标 PASS。这是既有负债，最终已按仓库流程将合并实测基线写入预算文件；当前数值以 `scripts/web-bundle-budget.json` 与 [IMPLEMENTATION.md](IMPLEMENTATION.md) 为准。

| 指标 | 基线 | 上限 | 余量 |
|---|---:|---:|---:|
| entry raw / gzip | 424056 / 128105 | 440000 / 140000 | 约 4% / 9% |
| initial raw / gzip | 2256491 / 667641 | 2350000 / 720000 | 约 4% / 8% |
| total raw / gzip | 3070297 / 925050 | 3400000 / 1050000 | 约 10% / 13.5% |
| largest gzip | 326749 | 380000 | 约 16% |

Mermaid 体积较大，**不能假设只需懒加载就不超预算**：实施前 `total gzip` 余量约 125 KB、`largest gzip` 余量约 53 KB，实际构建后可能触发 `totalRawBytes/totalGzipBytes/largestGzipBytes` 失败。必须：

1. 先按 4.7.3 做懒加载分块并实测 `node scripts/CheckWebBundleBudget.ts`；
2. 若确需放宽，按仓库既有做法更新 `scripts/web-bundle-budget.json` 的基线/上限并在 `$comment` 中记录实测数字与理由（这是依赖准入的显式覆写，不得静默超限）；
3. 新增静态判据：入口/初始闭包不含 Mermaid；相关 chunk 只能通过动态 import 加载；
4. 该检查在 `config/verification-layers.json` 的 process 层（`web-bundle-budget`）执行：`verify:process`/`verify:layers` 会跑；`verify:web` 只跑 web 套件。根 `verify` 已改为先执行 `verify:web`（自动构建并强制真实浏览器），再执行预算检查。

### 4.8 阶段二（P1）：SVG、位图、对话内 Mermaid

#### 4.8.1 `.svg` 草图

- 分类器返回 `svg`，`FileTab` 选 `SvgSketchPane`。
- SVG 也是文本，`fs.read` 已能读回；渲染方式与 Mermaid 相同：不进入主 DOM，直接包进 `iframe sandbox="" srcDoc`，套用同一 CSP（`default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:`）。
- 默认显示预览，可切源码；解析/加载失败显示错误卡。禁止同源 inline SVG（主服务 `/files` 仍保持 attachment；绝不开放 `image/svg+xml` 的 inline 同源响应）。
- 不需要 Mermaid 依赖；可与 P0 同批实现，也可紧随 P0。

#### 4.8.2 位图（png/jpg/jpeg/gif/webp/bmp/avif/ico）

现状限制：

- `WorkspaceTree.readFile()` 以 NUL 字节为主判定二进制；位图通常被判为 `isBinary:true`，`content` 置空，`FileController` 只能显示“二进制文件，无法预览”；
- `/files` 是下载语义，`StaticFiles.serveWorkspaceFile()` 固定 `Content-Disposition: attachment`（第 144–150 行），且 `<img>` 无法附带 `Authorization: Bearer` 头；
- 预览源 `PreviewServer` 拒绝点文件段（`.attestkern` 等，第 367–373 行），不能直接用来预览 `.attestkern/sketches/*.png`。

建议通路（二选一，实施前定稿）：

1. **推荐：带鉴权的二进制读取 + Blob URL**
   - 后端：`/files` 增加仅对位图白名单有效的 `inline=1`（或新增专用只读端点）；响应设置正确 `Content-Type`、`X-Content-Type-Options: nosniff`、`Cache-Control: no-store`；**SVG/HTML/JS 永不 inline**；仍走 `SafeFs` 路径守卫。对响应大小设置上限（如 `imagePreviewMaxBytes`，入 `app.json`），超限返回 413/降级下载。
   - 前端：`RequestManager` 增加 `parse: 'blob'`（或等价 `ApiClient` 资产读取方法），由 `ApiClient` 统一附带 Bearer/处理 401/取消/超时；`WorkspaceApi` 暴露读取方法给 `FileController`；组件层不直接 `fetch`。
   - `FileController` 对位图创建 object URL，`FileView` 增加显式媒体字段；`ImageSketchPane` `<img src={objectUrl} alt={title}>`，关闭/卸载时 `URL.revokeObjectURL`，加载失败显示错误卡与下载链接。
2. **备选（仅浏览器 Cookie 同一会话可行）**：`<img src="/files?...">`；但 Bearer-only 客户端不可用且 `attachment` 语义易错，不推荐作为通用方案。

#### 4.8.3 对话内 ```` ```mermaid ```` 代码块

- 现有 `Markdown.ts` 把所有 fence 交给 highlight.js + `<pre><code>`，且 `renderMarkdown` 同步返回 `dangerouslySetInnerHTML` 字符串；Mermaid 渲染异步且需要 DOM，不能简单在 `highlight` 回调里同步返回图。
- 推荐复用“占位 + 挂载后升级”先例（如 KaTeX 的占位/升级思路，但需要独立组件管理）：
  - fence 规则识别 `langName === 'mermaid'` 时输出带 `data-mermaid-source` 的受信任转义占位容器，不把源码当 HTML；
  - 消息卡片挂载/更新后扫描 `.md-mermaid` 占位，逐个通过同一个 `MermaidRenderer` 渲染并替换为沙箱 iframe（或把占位升级为 React 组件）；
  - 失败时保留源码代码块；流式输出时只有闭合围栏才升级，避免半截图；
  - 注意 HTML 缓存、虚拟滚动/重挂、主题切换、StrictMode 双跑与安全隔离。
- 因涉及 Markdown 渲染管线较深，单列为 P1/P2 阶段，不阻塞 P0 的草图产物出图。

---

## 5. 实现草图方案（文件级）

### 5.1 文件变更总表

| 文件/目录 | 类型 | 职责 | 阶段 |
|---|---|---|---|
| `web/src/ui/models/FileKindClassifier.ts` | 修改 | 新增 `FilePreviewKind`、`previewKindOf`、`isMermaid/isSvg/isRasterImage` | P0 |
| `web/src/ui/Highlight.ts` | 修改 | `LANG_CLASS` 补 `.mmd → mermaid`、`.svg → svg` | P0 |
| `web/src/ui/components/tabs/FileTab.tsx` | 修改 | `renderBody` 走 `previewKindOf`，Mermaid 分支渲染 `DiagramPane` | P0 |
| `web/src/ui/diagram/DiagramThemeResolver.ts` | 新增 | 读取 CSS 变量 → `DiagramTheme`（可注入 token reader） | P0 |
| `web/src/ui/diagram/MermaidBundleLoader.ts` | 新增 | 懒加载 Mermaid、失败可重试、模块归一化 | P0 |
| `web/src/ui/diagram/MermaidRenderer.ts` | 新增 | 串行队列、限长、缓存、错误码、SVG 输出 | P0 |
| `web/src/ui/diagram/DiagramDocument.ts` | 新增 | CSP + 主题样式 + `srcDoc` 组装 | P0 |
| `web/src/ui/diagram/DiagramRuntime.ts` | 新增 | 组合根：构造并导出默认 renderer（测试可替换） | P0 |
| `web/src/ui/components/sketch/DiagramPane.tsx` | 新增 | 预览/源码切换、加载/错误态、主题监听、iframe | P0 |
| `web/src/ui/components/stream/TurnSummaryCard.tsx` | 修改 | 修正草图类型标签/图标 | P0 |
| `web/src/ui/models/TurnSummary.ts` | 修改（注释/命名） | 清理“sketch 即图片”的过时表述 | P0 |
| `web/src/ui/i18n/en/Files.ts`（或新分片） | 修改 | 新增所有草图预览文案的英文词条 | P0 |
| `web/styles/shell.css` | 修改 | `.diagram-pane / toolbar / surface / frame / error / source` 样式（用现有 token） | P0 |
| `packages/contracts/src/config/app.json` | 修改 | 新增 3 个 `web.diagram*` 配置 | P0 |
| `web/src/config/RuntimeConfig.ts` | 修改 | `UiTunables` 补字段 | P0 |
| `src/apps/config/RuntimeConfig.ts` | 修改 | `WebTunables` 补字段（保持双侧一致） | P0 |
| `web/package.json` / `package-lock.json` | 修改 | 新增 Mermaid 运行时依赖并锁版 | P0 |
| `vite.config.ts` / `web/vite.config.ts` | 修改 | 动态拆块，避免 Mermaid 混入 `vendor-antd` 初始组 | P0 |
| `scripts/web-bundle-budget.json` | 修改 | 实测后更新基线/上限与理由（如需放宽） | P0 |
| `web/test/UiModels.test.ts` | 修改 | 补分类器用例 | P0 |
| `web/test/MermaidRenderer.test.ts` | 新增 | 假 loader 单测：成功/失败/上限/缓存/串行/配置/重试 | P0 |
| `web/test/SketchPreview.test.ts` | 新增 | 真浏览器：打开 `.mmd`、切换源码、坏语法、安全、主题 | P0 |
| `web/test/TurnSummaryCard.test.ts` | 修改 | 夹具改为真实 `.mmd` 回执；标签断言更新 | P0 |
| `web/test/DiagramBundle.test.ts`（或扩展 `VendorFreePipeline.test.ts`） | 新增/修改 | 入口不含 Mermaid + 动态块校验 | P0 |
| `web/src/ui/components/sketch/SvgSketchPane.tsx` | 新增 | SVG 沙箱预览 | P1 |
| `web/src/ui/components/sketch/ImageSketchPane.tsx` | 新增 | 位图 Blob URL 预览 | P1 |
| `web/src/ui/controllers/FileController.ts` / `Shared.ts` | 修改 | P1 媒体资产字段与错误处理 | P1 |
| `web/src/core/api/*` / `RequestManager.ts` / `src/apps/server/transport/StaticFiles.ts` | 修改 | P1 位图带鉴权二进制读取与 inline 白名单 | P1 |
| `web/src/ui/Markdown.ts` + 新升级组件 | 修改/新增 | 对话内 mermaid fence 渲染 | P1/P2 |

### 5.2 实现代码草图

#### 5.2.1 `FileTab` 与 `FileKindClassifier` 接线（P0）

```tsx
// FileTab.tsx（示意；实际保持现有函数拆分与注释风格）
function renderBody(fileView: FileView): ReactElement | null {
  if (fileView.content === '') return null;
  const lang = fileView.lang || langOf(fileView.title);
  const kind = FileKindClassifier.previewKindOf(lang || fileView.title);

  if (kind === 'mermaid') {
    return <DiagramPane key={fileView.title} source={fileView.content} title={fileView.title} />;
  }
  const clipped = fileView.content.slice(0, MAX_PREVIEW);
  if (FileKindClassifier.isCode(lang)) {
    return <CodeSurface content={clipped} lang={lang} />;
  }
  if (FileKindClassifier.isMarkdown(lang)) {
    return (
      <div className="file-md-scroll" spellCheck="false">
        {renderMarkdown(clipped)}
      </div>
    );
  }
  return <pre className="file-content" spellCheck="false">{fileView.content}</pre>;
}
```

说明：`kind === 'mermaid'` 放在 `MAX_PREVIEW` 截断之前，避免 40000 字符展示截断破坏 Mermaid；超长由 `MermaidRenderer` 的 `diagramMaxSourceChars` 处理。

#### 5.2.2 `DiagramPane`（P0，示意）

```tsx
type DiagramViewMode = 'preview' | 'source';

type DiagramRenderState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly svg: string; readonly theme: DiagramTheme }
  | { readonly kind: 'error'; readonly message: string };

export function DiagramPane(props: DiagramPaneProps): ReactElement {
  const renderer = props.renderer ?? DiagramRuntime.defaultRenderer();
  const [mode, setMode] = React.useState<DiagramViewMode>('preview');
  const [retryToken, setRetryToken] = React.useState(0);
  const [themeRevision, setThemeRevision] = React.useState(0);
  const [state, setState] = React.useState<DiagramRenderState>({ kind: 'loading' });

  React.useEffect(() => {
    const target = document.documentElement;
    const observer = new MutationObserver(() => setThemeRevision((n) => n + 1));
    observer.observe(target, { attributes: true, attributeFilter: ['data-theme', 'data-scheme'] });
    return () => observer.disconnect();
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    void renderer.render({ source: props.source, title: props.title }).then((result) => {
      if (cancelled) return;
      setState(result.ok
        ? { kind: 'ready', svg: result.svg, theme: result.theme }
        : { kind: 'error', message: result.message });
    });
    return () => { cancelled = true; };
  }, [renderer, props.source, props.title, themeRevision, retryToken]);

  return (
    <div className="diagram-pane">
      <div className="diagram-toolbar">
        <button type="button" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>
          {t('预览')}
        </button>
        <button type="button" aria-pressed={mode === 'source'} onClick={() => setMode('source')}>
          {t('源码')}
        </button>
      </div>
      <div className="diagram-surface">
        {mode === 'source' ? (
          <pre className="file-content diagram-source" spellCheck={false}>{props.source}</pre>
        ) : state.kind === 'loading' ? (
          <div className="diagram-status" aria-busy="true">{t('正在渲染草图…')}</div>
        ) : state.kind === 'error' ? (
          <div className="diagram-error" role="alert">
            <div className="diagram-error-title">{icon('alert', { size: 14 })} {t('草图渲染失败')}</div>
            <div className="diagram-error-msg">{state.message}</div>
            <div className="diagram-error-actions">
              <button type="button" onClick={() => setMode('source')}>{t('查看源码')}</button>
              <button type="button" onClick={() => setRetryToken((n) => n + 1)}>{t('重试')}</button>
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

代码说明：

- 示意省略了 `diagramMaxSourceChars` 展示性常量（错误消息长度截断）与 `useMemo` 等优化；实现时按仓库标准提取命名常量/配置，错误消息截断可放命名展示常量或配置，避免魔法值。
- `renderer` 缺省单例通过 `DiagramRuntime.defaultRenderer()` 取得；测试传入 fake renderer 时不加载真实 Mermaid。
- `MutationObserver` 在浏览器/jsdom 存在；组件测试可注入主题或使用真实文档属性。
- `DiagramRuntime` 的组合根应避免在每次渲染/每次 effect 里 `new`；模块加载时构造一次，或由上层 `App` 注入。

#### 5.2.3 CSS（P0，追加到 `web/styles/shell.css` 文件区附近，示意）

```css
.diagram-pane {
  flex: 1;
  min-height: 0;
  min-width: 0;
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
.diagram-toolbar button[aria-pressed='true'] {
  background: var(--panel-sel);
  color: var(--text);
}
.diagram-surface {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.diagram-frame {
  flex: 1;
  width: 100%;
  height: 100%;
  min-height: 0;
  border: 0;
  background: transparent;
}
.diagram-status,
.diagram-error {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px 14px;
}
.diagram-error-msg {
  color: var(--dim);
  white-space: pre-wrap;
  word-break: break-word;
}
.diagram-source {
  flex: 1;
  min-height: 0;
  max-height: none;
  overflow: auto;
}
```

样式必须使用现有 `theme.css` 的 token（`--panel / --border-soft / --hairline / --text / --dim`），不新增颜色常量；文件不得含 U+FEFF（`CssSourceHygiene` 会把关）。实际实现前先核对 `theme.css` 中确切的 token 名，避免引用不存在变量。

#### 5.2.4 `TurnSummaryCard` 标签修正（P0，示意）

```ts
function kindLabelOf(file: TurnSummaryFile): string {
  const lang = langOf(file.path);
  if (FileKindClassifier.isMermaid(lang)) return t('Mermaid 草图');
  if (FileKindClassifier.isSvg(lang)) return t('SVG 草图');
  if (FileKindClassifier.isRasterImage(file.path)) return t('图片');
  if (file.kind === 'sketch') return t('文本草图');
  return file.kind === 'patch' ? t('补丁') : t('普通文件');
}

function fileIconOf(file: TurnSummaryFile): IconName {
  if (FileKindClassifier.isRasterImage(file.path)) return 'image';
  if (file.kind === 'sketch') return 'ruler';
  return file.group === 'modified' ? 'pencil' : 'file';
}
```

`FileRow` 里用 `kindLabelOf(file)` / `fileIconOf(file)` 替换现有 `kindLabel`、`fileIcon`；i18n 词条补 `Mermaid 草图`、`SVG 草图`、`草图`、`预览`、`源码`、`草图预览：{title}`、`正在渲染草图…`、`草图渲染失败`、`查看源码`、`重试` 等。

#### 5.2.5 i18n / 静态门禁注意点

- 新增中文 `t('…')` 必须同时在 `web/src/ui/i18n/en/Files.ts`（或新分片）加英文条目；`I18nCoverage.test.ts` 会静态提取 `t('…')` 键。
- JSX 属性中的中文必须用 `t()`，不得裸写；`WebHardcodedText.test.ts` 会把关。
- 错误消息中的动态部分用模板占位符，英文词条保持同键；不要在 `new Error('中文…')` 里写裸中文（`WebHardcodedText` 与规范都不允许）。

### 5.3 实施顺序（工作包）

| 工作包 | 内容 | 产物 | 退出判据 |
|---|---|---|---|
| WP-01 基线与红判据 | 写能红的用例：`.mmd` 分类、打开 `.mmd` 应出现渲染结果、标签应为“Mermaid 草图”；记录当前 `web/dist` 与预算实测 | 失败用例/基线记录 | 红灯原因确实是“缺少预览分支”，非夹具错误 |
| WP-02 模型层 | `FileKindClassifier` 扩展、`Highlight.langOf` 补 `.mmd/.svg`、`TurnSummaryCard` 标签/图标修正 | 代码 + 单测 | `UiModels`/`ArtifactResolver`/`TurnSummaryCard` 单测通过，旧标签用例随夹具更新 |
| WP-03 渲染适配器 | 引入 Mermaid 依赖；实现 `MermaidBundleLoader`、`DiagramThemeResolver`、`MermaidRenderer`、`DiagramDocument`、`DiagramRuntime`；补配置 | 代码 + 单测 | 假 loader 单测覆盖成功/空/超长/语法错/加载失败/重试/串行/缓存/主题；`typecheck:web` 通过 |
| WP-04 组件与接线 | 实现 `DiagramPane`、改 `FileTab`、CSS、i18n；补真浏览器用例 | 代码 + 浏览器判据 | 有效 `.mmd` 默认出图；源码切换；坏语法错误卡；安全属性断言；主题切换重渲染 |
| WP-05 构建与预算 | 改两份 Vite 配置动态拆块；实测 `CheckWebBundleBudget`；必要时按仓库流程更新预算；补“入口无 Mermaid”静态判据 | 配置/预算/判据 | `web:build` 成功；预算门禁通过；入口 chunk 无 Mermaid；首次打开草图才加载异步块 |
| WP-06 全量回归 | 跑 `typecheck`、`web:test`、`check:exports`、`verify`；检查现有 RightPanel/纯文本/Markdown 视图无回归 | 验证收据 | 所有门禁通过 |
| WP-07（P1）SVG/位图 | 新增 `SvgSketchPane`、`ImageSketchPane`；实现后端 inline 位图+鉴权二进制读取、配置与测试 | 代码 + 判据 | SVG 沙箱渲染；位图显示与 object URL 释放；路径越界/大小限制/鉴权测试通过 |
| WP-08（P1/P2）对话内 Mermaid | 扩展 Markdown fence 渲染与升级机制 | 代码 + 判据 | 助手消息中 ```` ```mermaid ```` 正常出图/失败回退源码；流式与主题切换无回归 |

---

## 6. 当前实现 vs 目标实现逐项对比

### 6.1 端到端调用链对比

```text
【当前】
用户“出图/草图”
  → 模型调用 sketch_write(name, content, format=mermaid)
  → 内核 SketchWriteTool 校验白名单，写 .attestkern/sketches/*.mmd
  → 回执“草图已保存: ...（格式 mermaid）”
  → ArtifactResolver 解析路径，kind=sketch
  → 结果卡列出文件（误标“图片”）
  → 用户点击 → FileController.openFile → workspace.readFs 读回 content
  → langOf('.mmd') === ''
  → FileTab.renderBody: 非 code、非 markdown → <pre>{content}</pre>
  → 用户只看到 Mermaid 源码，没有图

【目标（P0）】
同上直到 FileView{content, lang:'mermaid'}
  → FileKindClassifier.previewKindOf → 'mermaid'
  → FileTab 渲染 <DiagramPane source title>
  → MermaidRenderer：空/超长校验 → 缓存 → 串行队列
  → 动态 import('@mermaid-js/mermaid-base')（仅首次）→ registerPlugins 懒加载图型 → render(id, source, {config: stricter + theme + limits})
  → 成功：SVG + theme → DiagramDocument.forSvg → iframe sandbox="" + CSP srcdoc
  → 失败：错误卡（role=alert）+ 查看源码 + 重试
  → 工具栏可切“源码”查看原始 Mermaid
```

### 6.2 逐文件/函数对比表

| 代码位置 | 当前逻辑 | 缺口/问题 | 目标逻辑 | 改动 |
|---|---|---|---|---|
| 内核 `SketchWriteTool`（`node_modules/@attestkern/kernel/.../sketchWriteTool.js`） | 校验格式白名单；写入原始 `.mmd/.svg/.txt`；返回“已保存”回执 | 不渲染；不校验语法（按设计） | 保持 | 无 |
| `WorkspaceTree.readFile`（`src/apps/server/services/WorkspaceTree.ts:118-137`） | `SafeFs.safeReadFile`，默认 200KB；NUL 判二进制；返回 UTF-8 文本或空 content | 文本读取正常；二进制不返回内容 | P0 保持；P1 另建位图资产通路 | 无（P0） |
| `FileController.openFile`（`web/src/ui/controllers/FileController.ts:47-78`） | `readFs` → 构造 `FileView`（`lang=langOf(path)`）→ 推入右栏 | P0 无缺口；P1 位图需要资源字段 | 保持 P0；P1 增加二进制加载/object URL 生命周期 | 无（P0） |
| `Highlight.langOf`（`web/src/ui/Highlight.ts:19-36`） | `LANG_CLASS` 无 `.mmd/.svg` → 返回 `''` | `.mmd/.svg` 识别不了语言 | 增加 `.mmd:'mermaid'`、`.svg:'svg'` | 改 |
| `FileKindClassifier`（`web/src/ui/models/FileKindClassifier.ts`） | 只有 `isCode/isMarkdown/isWebPage/classify` 三分类 | 无 `mermaid/svg/image` 预览类型，`FileTab` 无法分支 | 新增 `FilePreviewKind`、`previewKindOf`、`isMermaid/isSvg/isRasterImage`，保留旧 API | 改 |
| `FileTab.renderBody`（`web/src/ui/components/tabs/FileTab.tsx:34-53`） | 仅三支：CodeSurface / Markdown / `<pre>` | `.mmd` 落入 `<pre>`；无错误/加载/源码切换 | 先 `previewKindOf`，Mermaid 走 `DiagramPane`；其余分支保持 | 改 |
| `DiagramPane` / `MermaidRenderer` / `DiagramDocument` | 不存在 | 无渲染、无缓存/队列/错误态/安全隔离 | 新增：懒加载、串行、缓存、限长、错误码、沙箱 iframe + CSP | 新增 |
| `RightPanel`（`web/src/ui/components/RightPanel.tsx`） | 标签容器；HTML 才有“预览”按钮 | 无需为草图新增预览按钮（自动在文件体渲染） | 保持 | 无 |
| `ArtifactResolver`（`web/src/ui/models/ArtifactResolver.ts`） | `sketch_write` 回执正则回读路径，`kind=sketch` | 对 `.mmd` 已正确；无需改 | 保持 | 无 |
| `TurnSummary`（`web/src/ui/models/TurnSummary.ts:133-155`） | 写类工具成功回执 → artifact-only 行 | 逻辑可用；注释称 sketch 为图片 | 保持逻辑；更新注释/说明 | 注释小改 |
| `TurnSummaryCard`（`web/src/ui/components/stream/TurnSummaryCard.tsx:42-53,126-131`） | `IMAGE_RE` 仅认位图扩展；`kind==='sketch'` 强制标“图片”；图标为 file/pencil | `.mmd` 被误标图片，用户预期错位 | 按分类器输出 `Mermaid 草图/SVG 草图/文本草图/图片`，图标区分 `ruler/image` | 改 |
| `Markdown.ts` fence（`web/src/ui/Markdown.ts:579-609`） | 所有围栏代码块 → highlight.js + `<pre>` | 对话内 ```` ```mermaid ```` 不出图 | P1/P2：识别 mermaid fence → 占位升级/复用渲染器 | 后续 |
| `web/package.json`（第 12–20 行） | 无 Mermaid 依赖 | 无渲染能力 | 增加 Mermaid 依赖并锁版；懒加载 | 改 |
| `vite.config.ts` / `web/vite.config.ts`（advancedChunks） | `vendor-antd` 收集所有非排除 `node_modules` | 新增大依赖会被拖进初始 chunk | 排除/独立异步分块，验证 manifest 初始闭包不含 Mermaid | 改（两份） |
| `scripts/web-bundle-budget.json` | 实施前基线与上限（总 gzip 余量约 125KB） | 不实测就超限风险高 | 按实测更新/放宽并记录理由；加入口无 Mermaid 判据；最终数值见预算文件 | 改（实测后） |
| `packages/contracts/src/config/app.json` + 两侧 `RuntimeConfig` | 无 diagram 配置 | 不能把长度/缓存硬编码进业务 | 新增 3 个 `web.diagram*` 配置并同步接口/校验 | 改 |
| `web/test/TurnSummaryCard.test.ts`（53–54、89 行） | 夹具用 `.png`，断言“图片” | 与内核真实 `.mmd` 输出脱节 | 夹具改成真实 `.mmd` 回执，断言“Mermaid 草图”；位图另留用例 | 改 |
| `web/test/UiModels.test.ts` / `ArtifactResolver.test.ts` | 只测现有分类/路径解析 | 无 Mermaid 分类与端到端预览判据 | 增加分类器用例；新增渲染器/浏览器/安全/预算判据 | 改/增 |

### 6.3 为什么不是内核或模型问题（设计边界）

- **内核**：`sketch_write` 的契约是“落源文件”，已成功落盘、回执正确；要求它“出图”会改变职责边界，还会让已有 `.mmd`/手工创建文件继续无法显示。
- **模型**：模型没有失败调用；工具面没有独立图片生成工具；Mermaid 是内核工具说明推荐格式，且当前 3 张图的内容符合 Mermaid 语法形态。把失败归因给模型（如要求输出 SVG）既不能覆盖历史文件，也解决不了前端不渲染 SVG 的问题。
- **后端**：`fs.read` 已返回文本内容，P0 无需改后端；`/files` 附件语义与预览源的点目录拒绝是 P1 位图/HTML 预览才涉及的边界，不应混入 P0 归因。

---

## 7. 测试与验收方案

### 7.1 测试矩阵

| 层级 | 用例 | 断言重点 |
|---|---|---|
| 并发/单元 | `MermaidRenderer.test.ts` 使用 fake loader | 空/超长返回对应 reason 且不调用 loader；合法返回 `ok:true`；render reject → `render_failed`；load reject → `load_failed` 且下次可重试；相同源码+主题命中缓存；不同主题/源码重新渲染；调用严格串行（假 loader/render 记录并发数=1）；每次 render 唯一 id；per-call config 包含 `securityLevel:'stricter'`、`startOnLoad:false`、`limits.maxSourceLength`、主题变量 |
| 单元 | `FileKindClassifier` / `Highlight.langOf` | `.mmd`、`.MMD`、路径、`mermaid` → mermaid；`.svg`/`svg` → svg；`.png/.jpg...` → image；旧 code/markdown/plain 不回归；空/未知 → plain |
| 组件（jsdom 或浏览器） | `DiagramPane` | 默认 loading；resolve 后渲染 iframe；reject 显示 `role=alert` + 源码/重试；点击源码显示原始文本；主题属性变化触发重渲染；卸载后迟到结果不写状态 |
| 真实浏览器（CDP） | `SketchPreview.test.ts` | 打开 `.mmd`：`.diagram-frame` 存在、`srcdoc` 含 `<svg` 和节点文本、默认无 `.file-content` 源码；切源码显示 `flowchart TD`；坏语法显示错误卡且工作台仍挂载；超长/空内容提示；`sandbox=""` 与 CSP meta；`iframe` 内脚本/外联不执行；窄右栏无横向溢出 |
| 真实浏览器/结果卡 | `TurnSummaryCard.test.ts`（更新） | 用真实 `sketch_write` 回执 `.mmd`：结果卡出现 `Mermaid 草图` 徽标、下载链接正确；点击行触发 `fs.read` 打开右栏并按上述出图；位图用例仍显示“图片” |
| 安全 | 浏览器用例/静态检查 | iframe 无 `allow-scripts`/`allow-same-origin`；CSP 含 `default-src 'none'`；SVG 不进主文档；错误消息以文本渲染；不请求外网（stub `fetch`/网络日志） |
| 构建/预算 | 新静态判据 + `CheckWebBundleBudget` | 入口/初始闭包不含 `mermaid`；动态 chunk 存在且不在 `initialAssets`；预算通过并在放宽时记录；无跨块循环初始化错误 |
| 既有回归 | `web:test`、`typecheck`、`check:exports` | 文件标签、Markdown 渲染、纯文本填满、右栏裁剪、i18n、RuntimeConfig 等既有判据全绿 |

### 7.2 验收清单（DoD）

- [ ] 从本轮结果卡点击 `.mmd` 或在文件树打开 `.mmd`，右栏默认显示渲染图（不再默认显示源码）。
- [ ] 工具栏可切换“源码/预览”，源码完整可读。
- [ ] 非法 Mermaid、空内容、超长文件、Mermaid chunk 加载失败都有明确错误态 + 源码入口 + 重试；无未处理异常/白屏。
- [ ] `sandbox=""`、CSP、`securityLevel:'stricter'` 均有真实浏览器断言；无外网请求/脚本执行。
- [ ] 明暗主题与主题色方案切换后图重新渲染且可读；窄右栏不横向溢出。
- [ ] 结果卡对 `.mmd` 标“Mermaid 草图”，不再标“图片”；相关旧测试夹具已同步真实内核回执。
- [ ] Mermaid 仅懒加载；入口/首屏无 Mermaid；`web-bundle-budget` 门禁通过（若放宽有实测记录与理由）。
- [ ] `npm run typecheck:web`、相关 vitest 用例、`npm run web:build`、`npm run check:exports`、`npm run verify`（按影响面）全部通过。
- [ ] 设计回填：实现记录说明最终配置值、实测 chunk/预算数字、是否采纳 P1 项。

### 7.3 建议执行命令

```powershell
# 先跑红判据（实现前应失败）
npx vitest run web/test/UiModels.test.ts web/test/ArtifactResolver.test.ts
# 实现后
npm run typecheck:web
npx vitest run web/test/MermaidRenderer.test.ts web/test/SketchPreview.test.ts web/test/TurnSummaryCard.test.ts
npm run web:build
node scripts/CheckWebBundleBudget.ts
npm run web:test
npm run check:exports
npm run verify
```

（浏览器用例依赖本机 Chrome/Edge；按 `web/test/BrowserHarness.ts` 约定无浏览器时显式 skip，不伪装通过。）

---

## 8. 风险、边界与开放问题

| 风险 | 影响 | 缓解/决策 |
|---|---|---|
| Mermaid 体积与传递依赖大 | 首屏/总预算超限、安装/供应链风险 | 动态 import；排除出 `vendor-antd`；实测后按仓库流程更新预算并记录；接口可替换轻量渲染器；依赖准入记录 + `npm audit` |
| Vite 分组误把 Mermaid 拉进首屏 | 首屏白屏/预算红 | 两份 Vite 配置同步修改；manifest 实测 `initialAssets` 不含 Mermaid；新增静态判据；参考历史循环块问题的验证方式 |
| Mermaid 生成的 SVG 触发 XSS/外联 | 工作台权限/数据泄露 | `securityLevel:'stricter'` + `suppressErrorRendering`；`sandbox=""`；CSP `default-src 'none'`；不注入主 DOM；错误消息纯文本；真实浏览器安全用例 |
| 非法 Mermaid 语法/空/超长/截断 | 白屏、卡顿、队列毒死 | 前置长度检查；render catch 转失败结果；队列失败后可继续；错误卡 + 源码回退；真实坏语法用例 |
| 渲染阻塞主线程（历史风险） | 大图卡顿 | 已迁入专用 Worker；取消时 terminate 在途 Worker；`diagramMaxSourceChars` 上限与成功结果缓存降低重复负载；不承诺未实现的固定超时 |
| 主题/主题色变化后配色不匹配 | 深色下可读性差 | 从 CSS token 解析 `DiagramTheme`；MutationObserver 监听 `data-theme/data-scheme`；主题切换浏览器用例 |
| `FileTab` 为 `memo`，主题变化不重渲染 | 图不跟主题 | `DiagramPane` 自己观察属性变化并触发 render（不依赖父组件） |
| StrictMode 双跑/切换文件竞态 | 重复渲染、旧图覆盖新图 | 渲染器串行队列 + 组件取消标记/run token；Mermaid 13 DOM-less 渲染无临时 DOM 残留 |
| 测试夹具与内核真实输出漂移 | 绿灯假象 | 更新 `TurnSummaryCard` 夹具为真实 `.mmd` 回执；新增从回执→结果卡→打开→出图的真实浏览器链路用例 |
| i18n/硬编码门禁 | 构建/测试失败 | 新文案全部 `t()` + 英文词条；配置进 `app.json`；不写裸数字/裸中文 |
| P1 位图鉴权/Content-Disposition | `<img>` 带不上 Bearer 或触发下载 | 采用 `ApiClient` 带鉴权二进制读取 + 位图白名单 inline 端点；SVG/HTML 永不 inline；大小上限与 object URL 释放；若暂不做 P1，保持“仅下载”明确提示 |
| 内核/模型侧被再次误判 | 改动范围扩大 | 明确 P0 不改内核/后端 RPC/提示词；内核只保存源文本是契约，不承担视图渲染 |

**开放问题（实施前确认）**：

1. Mermaid 最终版本与依赖审计结果；若总预算无法接受，是否批准预算放开或选择替代渲染器（接口不变）。
2. P1 位图的 inline 端点是否纳入本期；若纳入，安全评审需确认允许的 MIME 白名单、大小上限与缓存头。
3. P1 对话内 Mermaid 是独立迭代还是随 P0 一并扩展；建议独立迭代，避免 Markdown 管线改造拖慢 P0。
4. 是否需要“下载渲染后的 SVG/PNG”（P2）；P0 结果卡现有下载链接仍下载 `.mmd` 源文件。

---

## 9. 附：最小变更清单（便于评审）

**P0 最少需要改动的产品代码面**：

1. `web/src/ui/models/FileKindClassifier.ts`（扩展预览类型）
2. `web/src/ui/Highlight.ts`（`.mmd`/`.svg` 语言映射）
3. `web/src/ui/components/tabs/FileTab.tsx`（接预览分支）
4. 新增 `web/src/ui/diagram/*` 与 `web/src/ui/components/sketch/DiagramPane.tsx`
5. `web/src/ui/components/stream/TurnSummaryCard.tsx`（标签/图标修正）
6. `web/src/ui/i18n/en/Files.ts`、`web/styles/shell.css`
7. `packages/contracts/src/config/app.json`、两侧 `RuntimeConfig.ts`
8. `web/package.json` / lockfile、两份 Vite 配置、预算文件
9. 测试：新增/更新 `UiModels.test.ts`、`MermaidRenderer.test.ts`、`SketchPreview.test.ts`、`TurnSummaryCard.test.ts`、入口无 Mermaid 判据

**明确不改**：内核 `@attestkern/kernel` 及 `sketch_write`、后端 RPC 契约（P0）、`ArtifactResolver` 路径解析、`FileController`（P0）、`RightPanel` 容器、模型提示词与工具定义。

# 草图渲染（出图）实施记录

> 日期：2026-12-28（Asia/Shanghai） · 状态：**P0 已实现**
> 需求与设计：[DESIGN.md](DESIGN.md) · 实现级设计：[CODE-DESIGN.md](CODE-DESIGN.md)
> 关联问题：当前任务调用 `sketch_write` 后“不能出图”

## 1. 实施范围与结果

已实现原设计的 **P0**：在工作台右栏打开 `.mmd` 草图时，默认把 Mermaid 源文本渲染为图，支持源码切换、加载/错误降级、主题跟随与安全隔离；并修正本轮结果卡把 `.mmd` 标成“图片”的语义错误。

**未实现（后续 P1/P2）**：`.svg` 草图预览、位图（png/jpg/...）预览、助手消息中 ```` ```mermaid ```` 代码块渲染、缩放/平移/导出。这些是设计中的增强项，不是当前“不能出图”的必要修复。

内核、后端 RPC、模型提示词未改。

## 2. 实现方式

- 使用成熟开源项目 **Mermaid 13.0.0** 的模块化发行物：`@mermaid-js/mermaid-base` + 按需图型包（flowchart / sequence / state / class / er），而不是整包 `mermaid`，也不使用 CDN。
- 图型包经 `registerPlugins([{ id, loader }])` 懒加载，每个图型是独立异步 chunk；Mermaid 实现不在入口/初始闭包。
- Mermaid 的解析、布局与 SVG 生成在专用 Web Worker（`MermaidWorker.ts`）内执行；主线程只负责主题解析、缓存、串行队列、配置和 iframe 展示。主线程通过 `MermaidWorkerLibrary.ts` 发送 `{ source, config }`，Worker 以结构化克隆返回 SVG 或可序列化错误；Worker 加载失败映射为 `load_failed`，Worker 运行异常时终止并在下次渲染重建。
- 图型 chunk 的 import 失败会被标记，Worker 统一回传 `LOAD_FAILED`，主线程回收被浏览器模块缓存“污染”的 Worker 后再重试；取消已派发的渲染时同样终止在途 Worker，避免同步布局阻塞后续草图。
- `DiagramTheme` 记录明暗 `mode` 并透传 `themeVariables.darkMode`，深色主题下 ER 行底使用暗色派生而不是浅色斑马纹；`fs.read` 返回的 `truncated` 经 `FileView` 传到 `DiagramPane`，截断文件显示专用错误态并跳过渲染。
- 使用 Mermaid 13 的 DOM-less `render(id, text, { config })`，按次传入主题、安全与资源上限配置：
  - `securityLevel: 'stricter'`、`imageLabels: false`、`startOnLoad: false`、`suppressErrorRendering: true`
  - `limits.maxSourceLength = UI_TUNABLES.diagramMaxSourceChars`
- 渲染结果只放进 `iframe sandbox=""` 的 `srcdoc`，内嵌 CSP `default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:`；SVG 不注入主文档。
- 渲染器具备限长、有界 LRU 缓存、串行队列与错误码映射；组件具备 loading / ready / error 状态和源码回退，主题变化通过 `MutationObserver` 重新解析 CSS token 重渲染。

## 3. 主要代码文件

- 新增 `web/src/ui/diagram/`：`MermaidBundleLoader.ts`、`MermaidRenderer.ts`、`DiagramThemeResolver.ts`、`StyleTokenReader.ts`、`DiagramDocument.ts`、`DiagramRuntime.ts`、`MermaidWorker.ts`、`MermaidWorkerLibrary.ts`、`MermaidWorkerProtocol.ts`
- 新增 `web/src/ui/models/FileLanguageMap.ts`：语法高亮与预览分类共用的扩展名→语言唯一映射（CR 后抽取）
- 新增 `web/src/ui/components/sketch/`：`DiagramPane.tsx`、`diagram.css`
- 修改：`web/src/ui/models/FileKindClassifier.ts`、`web/src/ui/Highlight.ts`、`web/src/ui/components/tabs/FileTab.tsx`、`web/src/ui/components/stream/TurnSummaryCard.tsx`、`web/src/ui/models/TurnSummary.ts`、`web/src/ui/i18n/en/Files.ts`、`web/src/ui/Shared.ts`（`FileView.isBinary`、`FileView.truncated`）、`web/src/ui/controllers/FileController.ts`
- 配置：`packages/contracts/src/config/app.json`（3 个 `diagram*` 配置）、Web/服务端 `RuntimeConfig.ts`、`web/package.json`/`package-lock.json`、两份 Vite 配置（`vendor-antd` 排除 `@mermaid-js`；`worker.format: 'es'` 支持 Worker 内的动态 import）
- 测试：新增 `MermaidRenderer.test.ts`、`MermaidWorkerLibrary.test.ts`、`MermaidIntegration.test.ts`、`DiagramDocument.test.ts`、`DiagramBundle.test.ts`、`SketchPreview.test.ts`、`TurnSummaryBitmap.test.tsx`；更新 `UiModels.test.ts`、`TurnSummaryCard.test.ts`、`W9BundleBudget.test.ts`、`BrowserHarness.ts`（可注入一次性请求失败以验证 chunk 重试恢复）
- 构建门禁：`scripts/CheckWebBundleBudget.ts` 的总代码预算除主 manifest 外，还扫描构建目录内全部 JS/CSS，覆盖 Vite 未写入主 manifest 的 Worker 及其懒加载分块；补对应单测

## 4. 构建与预算实测（2026-12-28）

真实 `npm run web:build` + `node scripts/CheckWebBundleBudget.ts`：

| 指标 | 实测值 | 预算上限 |
|---|---:|---:|
| entry raw / gzip | 466467 / 139980 bytes | 478000 / 144000 |
| initial closure raw / gzip | 2349025 / 689342 bytes | 2420000 / 710000 |
| all JS+CSS raw / gzip | 4149894 / 1303571 bytes | 4350000 / 1365000 |
| largest gzip | 323884 bytes | 380000 |

- Mermaid base 与各图型包确认只位于 Worker 的懒加载分块中，未进入主线程初始闭包（`web/test/DiagramBundle.test.ts` 通过 manifest、source map 与产物引用验证；`SketchPreview.test.ts` 在真浏览器中确认构造了 `MermaidWorker-*.js` 的 ES module Worker）。
- 由于 Worker 依赖图不写入主 manifest，该次改造同步修正了总预算口径：`all JS+CSS` 现包含 Worker 启动脚本及其全部分块（114 个文件）；未修正前脚本会漏计约 775KB 的 Worker 代码。
- 实现前工作树已有 `entryRawBytes 454356 / 440000` 超限（既有代码造成）；本次将其与新功能的合并实测结果写入 `scripts/web-bundle-budget.json`，并在 `$comment`/`basis` 中显式记录既有负债与本次变更理由，未把既有超限伪装成 Mermaid 引入。
- 依赖：6 个 `@mermaid-js/*` 包均为 13.0.0（MIT）；`npm ls` 复核无重复/错配版本。`npm audit --omit=dev` 的 6 条既有 finding 位于 `@attestkern/kernel`（linkedom/htmlparser2/domutils）与 `electron-updater`（semver），Mermaid 包未被标记；本次未改动这些既有依赖。

## 5. 已执行验证

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | PASS（backend/web/desktop/scripts/tests/contracts 全部通过） |
| `npm run check:exports` | PASS |
| `npm run docs:check` | PASS |
| `npm run arch:modules` / `npm run release:check` / `npm run kernel:check` | PASS |
| `npm run build`（后端） | PASS |
| `npm run web:build` | PASS |
| `node scripts/CheckWebBundleBudget.ts` | PASS（见上表） |
| `npm run smoke` | PASS（冒烟全过） |
| 最新定向回归（5 文件 32 用例，含真浏览器 12 例） | PASS |
| `npm run verify:web` 正式 web 层（最终，自动构建 + 强制真实浏览器） | PASS：408 个测试文件全部通过；1851 passed / 4 skipped（共 1855），退出码 0（2026-12-28，web-suite 耗时 904.84s） |
| CR 后受影响测试（含真浏览器、真实 Mermaid 五图型、位图标签与取消/LRU 单测） | PASS |

### 最终全量回归

最终全量 `npm run verify:web`（2026-12-28 23:48:22 起，Asia/Shanghai，构建后强制真实浏览器跑全量 web 套件，含 Worker、chunk/脚本失败重试、在途取消、暗色 ER、截断与敌意标签保护）：

```text
Test Files  408 passed (408)
Tests       1851 passed | 4 skipped (1855)
Duration    904.84s
exit code   0
```

其中本功能相关真浏览器用例均通过：`SketchPreview.test.ts`（12 tests，含截断、无扩展名 `mmd` 文件名、超限 UI、chunk/Worker 脚本失败后重试、确定性在途取消、sequence/state/class/er 四类图经 Worker 出图、敌意标签）、`TurnSummaryCard.test.ts`（2 tests）；真实 Mermaid 五图型、假 Worker 生命周期/取消单测、取消/LRU、位图与文本草图标签及 `NamingConvention.test.ts` 等既有门禁也通过。

首次 `verify:web` 曾因 `RunVerificationLayer` 把步骤 `TMP/TEMP/TMPDIR` 指向仓库内 `.tmp`，导致 4 个非 Git/离线仓库夹具读到主仓库真实 diff 而失败；把步骤临时目录改到系统临时目录后复跑整层通过。该失败与草图实现无关，但属于正式验证入口，已一并修复。

CR 后修复项：

1. 空 `.mmd` 现在进入 `DiagramPane` 显示“草图为空”（此前被 `FileTab` 的早返回吞成空白）；
2. `DiagramPane` 对渲染器意外 rejection 兜底为错误态；
3. 补充 sequence/state/class/er 的主题变量，并让 sequence autonumber 使用 `accent/accentText` 配对保证对比度（修复独立评审发现的 3.4:1 对比度问题）；
4. `FileView` 增加 `isBinary`，二进制 `.mmd` 不再被当作 Mermaid 源码送入 renderer；
5. 抽出 `FileLanguageMap.ts` 作为扩展名→语言的唯一映射（Highlight 与分类器共用），去掉 `#` 按 URL 截断的错误，并补齐 `.htm/.mjs` 等路径分类。
6. 后续 CR 轮补充：`DiagramRenderInput.signal` + `AbortController` 使排队中的过期渲染在开始前跳过（`cancelled` 错误码）；`MermaidBundleLoader` 显式返回图型插件 default export，兼容 Vite/Vitest 模块命名空间；新增真实 Mermaid 五图型集成测试、位图标签测试、LRU 淘汰与取消单测。
7. 最终 CR 轮补充：Mermaid 解析/布局/SVG 生成迁入专用 Web Worker（`MermaidWorker.ts` / `MermaidWorkerLibrary.ts` / `MermaidWorkerProtocol.ts`）；主线程仅保留主题解析、缓存、队列、配置与 iframe 展示。两份 Vite 配置启用 `worker.format: 'es'`；`DiagramRuntime` 改注入 `MermaidWorkerLibrary`；Worker 加载或运行失败映射为 `load_failed`。同时修正预算脚本漏计 Worker 分块的问题，并新增 Worker 资产/源码归属静态判据与真浏览器 Worker 探针。
8. 独立复核发现的 chunk 重试与在途取消问题：`MermaidBundleLoader` 给图型 import 失败打标记，Worker 将异常链中的该标记映射为 `LOAD_FAILED`，主线程收到后终止当前 Worker（清空旧模块映射），使“重试”真正重新发起 chunk 请求；浏览器用例通过一次性 503 拦截验证错误可读、新 Worker 建立并恢复出图。`MermaidRenderApi.render` 增加可选 `signal`；`MermaidWorkerLibrary` 在取消时以 `CANCELLED` 拒绝挂起请求并终止在途 Worker，主串行队列可立即继续；新增假 Worker 单测覆盖 `onerror`/`onmessageerror`/`postMessage` 抛错、加载失败回收与取消重建。
9. 第三轮复核修复：`DiagramTheme` 记录明暗 `mode` 并传给 Mermaid `themeVariables.darkMode`，修复深色主题下 ER 图行底仍按浅色规则派生的问题；`.txt` 草图产物徽标改为“文本草图”并补 i18n/单测；`FileView.truncated` 透传到 `DiagramPane`，截断文件显示专用错误且不启动 Worker。
10. 第三轮测试加固：浏览器用例新增 Worker 脚本首次加载失败后重试、真实 Worker 在途取消（`terminate` 计数 + 加载态 + 新主题恢复）、sequence/state/class/er 四类图通过真实 Worker 出图；补 LRU 访问顺序/字符预算、六套主题方案序号线对比度、ER 暗色行底、CSP 精确白名单、iframe 非零尺寸与截断/文本草图标签判据。
11. 第三轮验证链加固：根 `verify` 改为执行正式 `verify:web`（自动构建、强制真实浏览器）后再跑 `web-bundle-budget`；修正 README/DESIGN 中关于预算层和 verify 顺序的过期说明；`RunVerificationLayer` 的步骤临时目录移出仓库工作树，避免非 Git/离线仓库夹具被误判为主仓库 diff。
12. 第四轮复核修复：`FileTab` 只用语言 id 分类，`TurnSummaryCard` 先用 `langOf(path)`，避免无扩展名文件恰好名为 `mmd`/`mermaid` 时被误判为草图；验证步骤临时目录在步骤结束后清理；补“超过字符上限”的 UI 用例、确定性挂起式在途取消用例（并断言切换后的浅色主题）、敌意 Mermaid 标签安全用例、多次淘汰的字符预算用例；明确默认草图位于隐藏目录、文件树只展示可见工作区 `.mmd` 的入口边界；同步清理设计文档中的旧分类/主线程/标签描述。

修复后重新构建并重跑受影响测试：核心 7 文件 31 用例（含真浏览器 6 例）通过；二轮 CR 后核心 9 文件 35 用例通过；更宽的受影响回归 16 文件 63 用例通过。Worker 轮定向回归通过；第三轮定向回归 8 文件 37 用例、第四轮最新定向回归 5 文件 32 用例（含真浏览器 12 例）通过；预算门禁通过。最终正式 web 层全量结果见 §5 的最终全量回归记录。

解析/布局的主线程阻塞与主窗口 DOM 暴露已通过专用 Worker 解决。当前隔离边界仍是“独立线程 + Worker 上下文 + 最终 SVG 的 `sandbox=""`/CSP”，不是独立源沙箱：Worker 与页面同源，仍具备同源的网络访问能力；若未来要求更强隔离，可再将 Worker 放到独立源的 iframe 中。该边界已明确记录，不作为本轮功能缺陷。

## 6. 关键行为判据

- 结果卡 `sketch_write` 回执 `.mmd` 显示“Mermaid 草图”；点击后右栏默认出现 `.diagram-frame`，`srcdoc` 含 `<svg>`、节点文本与 CSP meta；默认不显示源码 `<pre>`。
- `sketch_write` 默认产物位于隐藏目录 `.attestkern/sketches`，左栏文件树按既有规则跳过隐藏目录，默认入口是结果卡；可见工作区里的 `.mmd` 仍可从文件树走同一 `FileController → FileTab` 链路进入渲染。
- “源码/预览”切换可往返；坏语法显示 `role="alert"` 错误卡、“查看源码”可回退，工作台不卸载。
- iframe 为 `sandbox=""`、`referrerpolicy="no-referrer"`；`data-theme` 变化会触发重新渲染。
- 空源码、超长源码、Mermaid `SYNTAX`/`UNSUPPORTED_DIAGRAM`/`LIMIT`、库加载失败均有对应机读 reason；真实 Mermaid 只在用户打开草图后才动态加载。
- 打开草图时主线程构造 `new Worker(new URL('./MermaidWorker.ts', import.meta.url), { type: 'module' })`；真实浏览器的 `window.Worker` 探针可观测到 `MermaidWorker-*.js` 的 module worker，主线程初始闭包与入口脚本不含 Mermaid 实现。
- 分块首次加载失败时显示 `load_failed` 可读错误；点击“重试”会创建新 Worker 并重新请求分块，随后恢复出图（浏览器用例以一次性 503 验证）。取消已派发的渲染会以 `CANCELLED` 结束并终止在途 Worker，避免旧任务阻塞后续草图。
- 被读取层截断的 `.mmd` 不创建 Worker、不生成 iframe，错误卡明确提示“文件已截断”；`.txt` 草图产物显示“文本草图”。
- Mermaid base 按 `data-theme` 传入 `darkMode`：深色 ER 行底使用暗色派生；六套主题方案 × 明暗的签名底/前景都经 WCAG AA 判据；CSP 仅允许精确白名单，iframe 在浏览器中具有非零可见尺寸。
- 无扩展名文件即使名为 `mmd`/`mermaid` 也按纯文本呈现，不启动 Worker；敌意 Mermaid HTML 标签经真实 Worker 与沙箱 iframe 后不产生探测请求、残留脚本/图片节点或未捕获异常。

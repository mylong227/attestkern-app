# Web 组件 / 控制器 / 桌面端 / 测试层深度审查报告

- 日期：2026-12-17
- 项目：`D:/deepseek/attestkern-app`
- 审查范围：此前逐模块深挖尚未覆盖的四块
  - `web/src/ui/components`：140 文件 / 28,794 行
  - `web/src/ui/controllers` + `hooks` + `kit` + `theme` + UI 顶层：38 文件 / 9,545 行
  - `desktop/src`：39 文件 / 6,032 行
  - `tests` + `web/test`：291 文件 / 42,175 行
- 合计：508 文件 / 86,546 行
- 方法：并行代理逐行精读 + 主代理交叉验证；功能缺陷均以代码路径或运行时复现确认，注释问题逐行读上下文确认，不为凑数误报。

## 1. 结论

| 级别 | 数量 | 处理结果 |
| --- | ---: | --- |
| P0 | 0 | 无需处理 |
| P1 | 1 | 已修复，并有运行时断言 |
| P2 | 4 功能 + 1 文档 | 全部已修复 |
| P3 / 信息级 | 若干 | 全部已修复或登记为非缺陷 |

未发现新的安全问题：组件层 `dangerouslySetInnerHTML` / `innerHTML` / `eval` 命中为零；Markdown 面经复核为 `markdown-it html:false` + KaTeX 受信任输出 + highlight 先转义后高亮；Electron 侧 `sandbox / contextIsolation / nodeIntegration=false / webSecurity=true` 与外链协议白名单均保持严格配置；测试层无 `it.only` / `describe.only`，真浏览器 skip 均接强制开关。

## 2. P1：导出宿主注入错误（功能全坏）

- 位置（审查时行号）：`web/src/ui/controllers/AppController.ts:398-404`、`web/src/ui/controllers/SessionExportController.ts:37-69`
- 证据：注入对象使用普通 getter：
  ```ts
  get events() { return this.host.getState().events; }
  ```
  对象字面量 getter 的 `this` 绑定到注入对象本身，而该对象没有 `host`，调用 `exportSession()` 会抛 `TypeError`。另外 `sessions` / `currentThreadId` / `historyHasMore` 在构造期被快照为 `[]` / `null` / `false`，之后永不更新，导致 `copySessionLink()` 恒提示“还没有可分享的会话”。
- 影响：会话导出与深链分享两个入口全部不可用；TypeScript 因 getter 参数位上下文类型宽松而放过，原测试无覆盖。
- 级别依据：后台代理已用 Node 运行时复现 `TypeError`，可确证。

## 3. P2：功能性缺陷

### 3.1 toast 同 tick 撞号

- 位置：`web/src/ui/controllers/AppController.ts:953-962`
- 证据：`const seq = this.host.getState().toastState.seq + 1` 读的是尚未提交的 React 状态；同一 tick 连发两条会拿到相同 seq，先到的 2200ms 定时器提前熄灭后一条，与注释承诺相反。
- 级别依据：逻辑层可确证。

### 3.2 graph 轮询无同步去重、无取消

- 位置：`web/src/ui/controllers/GraphController.ts:107-121`，以及 `AppController.ts:452` / `:958` 的未纳入卸载定时器。
- 证据：递归 `setTimeout` 链无 dispose 标志，同 runId 可被 `onRunStart` / `resumeRun` 重复启动；卸载后最长继续轮询 2 分钟并 patch 状态。
- 补充风险：仅用 sleep 句柄判重还不够，因为首次 `graphStatus` 尚未 resolve 时句柄尚未建立，同步两次启动仍会起两条链。
- 级别依据：逻辑层可确证，React 18 下影响较轻。

### 3.3 切会话未使证书 build 请求代数失效

- 位置：`web/src/ui/components/tabs/control/UseProof.ts:93-114`、`:116-143`
- 证据：`loadTurns` 用 `seqRef` 守卫，但 `build()` 只看 `buildSeqRef`；切会话 effect 清空 bundle 却不 bump `buildSeqRef`，旧会话在途 `proofBuild` 返回时仍满足 `seq === buildSeqRef.current`，会用旧会话证书覆盖新会话视图。
- 级别依据：可确证，触发窗口窄但结果错配。

### 3.4 添加菜单三路异步取数无 alive 守卫

- 位置：`web/src/ui/components/UseAddMenuData.ts:55-92`
- 证据：`modesGet` / `listPlugins` / `agentsList` 的 `.then` 直接 setState，effect cleanup 返回 `undefined`；快速关开或 threadId 变化时旧响应可覆盖新态，模式还可能 patch 到错误会话。同文件族的 `AddMenu.tsx:242-271` 搜索已有 `searchSeq` 守卫，此处不一致。
- 级别依据：可确证，影响有限。

### 3.5 迁移遗留 JSDoc 粘连 / 孤立

- 位置：`AppController.ts:512-518`、`:864-866`；`web/src/ui/Format.ts:707-718`；`web/src/ui/TextUtils.ts:732-742`
- 证据：同一函数前叠两段 JSDoc，或重复 `/**` 吞并下一段注释。
- 级别依据：纯文档，但会误导后续维护；按此前 W2/W4 清理口径归为文档级 P2。

## 4. P3 / 信息级发现

### 4.1 测试层迁移遗留运行说明

- 位置：35 个测试文件，典型如 `web/test/RpcFailureMessage.test.ts:13`、`web/test/I18nCoverage.test.ts:19`、`web/test/SystemNote.test.ts:14`、`web/test/QuestionCardProbe.ts:4-13`
- 证据：全套已迁至 vitest（`web:test = vitest run`，零 `.mjs`），注释仍写 `node --test web/test/*.test.mjs`、直跑 `web/dist`，甚至 `node --test web/test/systemNote.test.ts`。
- 非缺陷保留：`BrowserSwitch.test.ts:32`、`NarrowReflow.test.ts:257`、`BrowserHarness.ts:256`、`E2e.test.ts:72` 中的 `node --test` / `web/dist` 是历史原因说明或真实构建产物路径，非过时运行指引。

### 4.2 skip 元测试未覆盖对象形式

- 位置：`tests/unit/RequireSwitches.test.ts:17`、`web/test/BrowserHarness.ts:810`
- 证据：`SKIP_PATTERN` 仅匹配 `.skip(` / `.skipIf(`，漏掉 `{ skip: process.platform !== 'win32' }`；两处平台型 skip 位于 `tests/GithubPushCredential.test.ts:6` 与 `tests/DeliveryRequirements.test.ts:123`。`BrowserHarness.ts` 注释反称其按 `{ skip:` 抓取。
- 现状：CI 固定 windows-latest，两个平台跳过在 CI 实际执行，未造成假绿。

### 4.3 桌面端注释与实现不符

- `desktop/src/main/DesktopState.ts:130-135`：“设置关闭到托盘”注释飘在 `getLocale` 上方，真正 `setCloseToTray` 在 `:153` 无注释。
- `desktop/src/main/HarnessSupervisor.ts:286`：注释称 POSIX 进程组由 `detached` 语义覆盖，但 spawn 无 `detached:true`，`killTree` 实际只对非 Windows 发单进程 `SIGKILL`。
- `desktop/src/main/config/Types.ts:45`：`killGraceMs` 注释称“超时才树杀”，实现顺序是先 `taskkill /T /F`，再等待退出。
- `desktop/src/main/config/FieldHelpers.ts` / `MergeDomains.ts`：靠后的声明整体多出 2 空格缩进。

### 4.4 组件层旧 JSDoc 残留

- `AddMenu.tsx`、`BrowserPane.tsx`、`CommandPalette.tsx`、`DialogHost.tsx`、`FolderPicker.tsx`、`RightPanel.tsx`、`settings/DesktopSettingsSection.tsx` 均有 W4 迁移后旧组件级 JSDoc 残留，且组件本体已有新注释；`DesktopSettingsSection.tsx` 的旧块未闭合，被下一行 `/** 桌面桥类型 */` 吞并。

## 5. 明确核查为非缺陷的模式

- **代际隔离**：`SessionController` await 逐查 generation，`ComposerController` epoch + abortRequested + finally，`LatestRequest` / `useWorkspaceTree` / `useSessionResource` 票号守卫均正确。
- **副作用清理**：`RouteBinding.stop`、`LayoutController.unwatchSystem`、`useNow`、`useCopyFeedback`、`SessionTicker` 成对；StrictMode 双挂载因先 unmount 再 mount，无监听叠加。
- **渲染安全**：Markdown `html:false` 且输出转义，Highlight 全 React 子节点；组件层无 innerHTML / eval / 无界输入。
- **测试隔离**：临时目录 + `mkdtemp` + finally 清理；fake timer 均 `useRealTimers` 配对；无真实外网调用；fetch 桩按用例重设。
- **弱断言**：12 处 `toBeDefined` / `toBeTruthy` / `not.toBeNull` 均为合理 UI 存在性断言，非假绿。
- **skip 文化**：`t.skip` 14 处均由 `requireBrowser()` 守卫，CI 通过 `ATTESTKERN_REQUIRE_BROWSER=1` / `ATTESTKERN_REQUIRE_NATIVE=1` 强制失败；`it.only` / `describe.only` 为零。

## 6. 审查方法说明

- 后台代理精读文件数：components 140、controllers/UI 基础 38、desktop 39（由代理完成）、tests 20（精读）+ 291（全量模式扫描）。
- 主代理交叉验证重点：Markdown XSS 面、Electron 安全配置、skip 元测试、弱断言、组件 JSDoc 状态机、desktop 注释与实现对应、导出宿主运行时行为。
- 粗略 JSDoc 计数扫描产生过误报，已改为逐行读上下文复核，不把计数结果直接当缺陷。

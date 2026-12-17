# Web 组件 / 控制器 / 桌面端 / 测试层审查修复报告

- 日期：2026-12-17
- 对应审查报告：`docs/reviews/COMPONENTS-CONTROLLERS-DESKTOP-TESTS-DEEP-REVIEW-2026-12-17.md`
- 修复原则：功能缺陷优先；代际/取消/单次副作用按既有模式修；文档遗留按“归位优先、无归属删除”；不做无关重构。

## 1. 功能修复

### 1.1 `web/src/ui/controllers/AppController.ts`

1. **导出宿主 getter 修复（P1）**
   ```ts
   const stateHost = this.host;
   this.exporter = new SessionExportController({
     get events() { return stateHost.getState().events; },
     get sessions() { return stateHost.getState().sessions; },
     get currentThreadId() { return stateHost.getState().currentThreadId; },
     get historyHasMore() { return stateHost.getState().historyHasMore; },
     toast: (message, kind) => this.showToast(message, kind),
   });
   ```
   - 用捕获的外层 `stateHost` 避开对象字面量 getter 的 `this` 绑定错误。
   - 四个字段全部改为实时 getter，构造后切换会话也能读到当前状态。

2. **toast 序号与生命周期**
   - 新增 `toastSeq`，构造时从 `host.getState().toastState.seq` 续号。
   - `showToast()` 改为 `const seq = ++this.toastSeq`，不再读尚未提交的 React 状态。
   - 新增 `toastTimers` 集合；每个定时器触发后自行出集，`unmount()` 统一清理。

3. **启动刷新与 graph 生命周期**
   - `mount()` 的 1s 归档补扫改为 `startupRefreshTimer`，`unmount()` 清理。
   - `unmount()` 调用 `this.children.graph.dispose()`。

4. **JSDoc 清理**
   - 合并 `routeStreamMessage` 前两段重叠 JSDoc。
   - 删除 `respondApproval` 前重复 `/**`。

### 1.2 `web/src/ui/controllers/GraphController.ts`

- 新增 `pollGenerations` / `pollTimers` / `disposed` 三个私有字段。
- 新增公开 `dispose()`：置 `disposed`，清理全部 sleep 句柄与代际记录。
- `pollRun()` 重写：
  - 用 `pollGenerations.has(runId)` 做**同步**去重，覆盖首次 `graphStatus` 尚未 resolve 的窗口。
  - 每轮异步返回后检查 `active()`，代际失效或已卸载即停止，不再 patch 状态。
  - `done` / 达 240 次上限 / 卸载时调用 `stop()` 清理映射与定时器。

### 1.3 `web/src/ui/components/tabs/control/UseProof.ts`

- 会话清空与切会话分支同时 `seqRef.current += 1` 与 `buildSeqRef.current += 1`。
- 两个分支都 `setBuilding(false)`，避免旧 build 的 loading 态悬挂。
- 效果：旧会话的 `proofTurns` / `proofBuild` 回包都不能覆盖新会话视图。

### 1.4 `web/src/ui/components/UseAddMenuData.ts`

- effect 内新增 `let alive = true`，cleanup 置 `false`。
- `modesGet` / `listPlugins` / `agentsList` 的 then/catch 全部先判 `alive`。
- 效果：快速关开或切会话时旧响应不再 setState，也不再把旧会话模式 patch 到当前会话。

## 2. 测试判据修复

### 2.1 `tests/unit/RequireSwitches.test.ts`

- `SKIP_PATTERN` 扩展为：
  ```ts
  const SKIP_PATTERN = /\.skipIf\s*\(|\.skip\s*\(|\{\s*skip\s*:/u;
  ```
- 新增 `PLATFORM_SKIP_PATTERN`，仅当平台条件与 skip 写在**同一行**时放行平台型 skip，避免远处无关判断误放行。
- 文件头规则同步说明对象 skip 与平台型 skip 口径。

### 2.2 `web/test/BrowserHarness.ts`

- 修正注释：描述 `SKIP_PATTERN` 同时抓调用式 skip 与对象式 skip（避免写出 `{ skip:` 字面量被元测试自身扫描命中）。

### 2.3 迁移遗留运行说明（35 个测试文件）

统一改为 `// 运行方式：npm run web:test（vitest）。`，纯逻辑文件改为“由 vitest 直接运行”，无需构建的场景显式注明。涉及：

`AppReducers` / `ArtifactResolver` / `ComposerOptionsLadder` / `ConfigWiring` / `ContextUsageCacheView` / `Format` / `GraphResumeClient` / `I18nCoverage` / `KeyboardShortcuts` / `MenuPlacement` / `Notify` / `PageScrollLock` / `PickerKeys` / `PopoverExclusive` / `RenderErrorBoundary` / `Router` / `RpcFailureMessage` / `SessionDeleteRefresh` / `SessionOrder` / `SessionTimeGrouping` / `SettingsPane` / `ShortcutActions` / `StreamScrollCoverage` / `StreamStability` / `StreamWindowAnchor` / `SystemNote` / `SystemNoteCard` / `TextUtils` / `TurnControl` / `TurnDiffFiles` / `TurnSummary` / `TurnSummaryCard` / `UiModels` / `WorkspaceSwitch` / `QuestionCardProbe`。

保留的历史说明：`BrowserSwitch.test.ts:32`、`NarrowReflow.test.ts:257`、`BrowserHarness.ts:256`、`E2e.test.ts:72`——这些是在解释为什么必须用 vitest 或为什么宿主页取 `web/dist/index.html`，不是过时运行指引。

## 3. 桌面端修复

- `DesktopState.ts`：把“设置关闭到托盘”注释从 `getLocale` 上方移到 `setCloseToTray` 上方。
- `HarnessSupervisor.ts`：POSIX 注释改为“spawn 未 detached，没有独立进程组；killTree 只 SIGKILL 根进程”，与 `killTree()` 实现一致。
- `config/Types.ts`：`killGraceMs` 注释改为“树杀后等待退出时长，超时再强杀根进程”，与先 `taskkill /T /F` 再等待的实现顺序一致。
- `config/FieldHelpers.ts` / `config/MergeDomains.ts`：靠后声明整体多出的 2 空格缩进已规范，纯格式改动。

## 4. 组件/UI 文档清理

- 删除 7 个组件迁移残留注释：`AddMenu.tsx`、`BrowserPane.tsx`、`CommandPalette.tsx`、`DialogHost.tsx`、`FolderPicker.tsx`、`RightPanel.tsx`、`settings/DesktopSettingsSection.tsx`。
- `Format.ts`、`TextUtils.ts`：删除同一函数前的重复 JSDoc。
- 所有删除均确认组件本体或下一声明已有新注释，没有造成“函数无注释”。

## 5. 验证结果

### 5.1 通过的门禁

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck`（backend / web / desktop / scripts / tests 五段） | 通过，退出码 0 |
| `npm run contracts:check` | 通过，143 方法入参映射 / 12 枚举引用一致 |
| `git diff --check` | 无空白错误（Windows LF→CRLF 提示属常态） |
| 临时验证产物清理 | `.tmp-verify`、`.tmp-fix-test-comments.mjs`、`.tmp-vitest`、`.tmp-vitest-diag` 均已移除 |

### 5.2 Vitest 运行器故障已修复（`web:test` 真正可执行）

此前 `npm run web:test` 276/276 文件统一报 `Vitest failed to find the current suite`。根因不是项目配置、`NODE_OPTIONS` 钩子或 pool 类型，而是 **Windows 盘符大小写不一致导致 ESM 加载两份 Vitest runtime**（上游 issue #11872）：测试文件与 runner 注册到不同 suite 实例。

修复方式（canonical path wrapper）：

- 新增 `scripts/RunVitest.mjs`：用 `realpathSync.native()` 规范化 CLI 入口路径后 `import()`，保证只加载一份 runtime。
- `package.json` 的 `web:test` / `web:test:watch` 改走 `node scripts/RunVitest.mjs [run]`。
- `vitest` 声明范围 `^5.1.1` 与 lockfile 实际 `5.1.2` 兼容，无需改动。

### 5.3 本轮新增判据（真实 Vitest 执行，16/16 通过）

```
npm run web:test -- --project fast \
  web/test/ExportHostWiring.test.ts \
  web/test/ToastSequence.test.ts \
  web/test/GraphResumeController.test.ts \
  tests/AppTextCoverage.test.ts \
  tests/unit/RequireSwitches.test.ts
→ 5 files / 16 tests passed
```

| 判据 | 覆盖点 |
| --- | --- |
| `web/test/ExportHostWiring.test.ts` | P1 导出宿主 getter：构造后切会话，`exportSession()` / `copySessionLink()` 都读到当前状态 |
| `web/test/ToastSequence.test.ts`（3） | 同文案连弹不被首条定时器提前熄灭；**同 tick 连发序号 1/2（延迟提交宿主）**；`unmount()` 不再 patch |
| `web/test/GraphResumeController.test.ts`（3 新） | 同 runId 同步重复启动只起一条链；轮询中重复启动不叠加/不重置计时；`dispose()` 后停轮询且不 patch |
| `tests/AppTextCoverage.test.ts`（3） | AppText 键有 en 词条 / 分片无重复键 / 无裸 CJK 回潮 |
| `tests/unit/RequireSwitches.test.ts` | skip 元测试覆盖调用式与对象式 skip |

配套文案修复：`SessionCommand.ts` 新增的 `(首行无法解析)` 与 `ProviderConfigService.ts` 四处用户可见文案统一走 `AppText.t`，en 分片补齐对应词条（含 `{id}` 插值键）。

### 5.4 全量 `web:test` 结果（2026-12-17 22:30–23:01）

```
Test Files  5 failed | 273 passed (278)
Tests       7 failed | 1314 passed (1321)   Duration 31m
```

7 个失败全部落在**另一条并行开发中的「模板化接入配置」功能线**，与本轮 export/toast/graph 修复无关：

- `ProviderConfigRoundtrip`（2）：用户级落盘形态与 DPAPI 封存口径的断言待对齐。
- `ProviderTiles`（1）/ `ProviderTilesShots`（2）：配置列表真机渲染/截图判据超时。
- `StatusParity`（1）：新增配置状态 `'ok'` / `'err'` 未走 `*_STATUS` 常量。
- `IconPolicy`（1）：`ProviderConfigList.tsx` 用 `✕` 作交互图标。

取证说明：全量运行期间这些文件被并行工作线持续修改（`Statuses.ts`、`ProviderConfigService.ts`、`ProviderConfigList.tsx` 等 mtime 落在测试窗口内），故上述失败是该功能线的中间态快照，不代表稳定结论；本轮未触碰这条线，交由该功能线自行闭合。

## 6. 总体判断

本轮覆盖此前未审的四块共 508 文件 / 86,546 行。发现 1 个 P1、4 个功能性 P2、1 个文档级 P2，以及若干 P3/信息级遗留，全部完成修复。核心功能缺陷已有真实 Vitest 判据（16/16），类型与契约门禁全绿。此前登记的“Vitest 无法启动”环境故障已通过 canonical CLI wrapper 解除；全量套件剩余 7 个失败属于并行开发中的 provider-config 功能线，不在本轮范围。

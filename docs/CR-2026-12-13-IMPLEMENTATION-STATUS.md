# 架构整改实施状态（2026-12-14）

对应计划：[CR-2026-12-13-ARCH-REMEDIATION-PLAN.md](CR-2026-12-13-ARCH-REMEDIATION-PLAN.md)

## 1. 已落地

### P0 基线与门禁

| 产物 | 说明 |
| --- | --- |
| `docs/ARCHITECTURE.md` | 四层架构、包职责、依赖规则、门禁一页真源 |
| `docs/metrics/architecture-baseline.json` | 可复现基线：体量/RPC/产物/判据数 |
| `npm run arch:metrics` | 重新采集基线（`node scripts/architectureMetrics.ts --write` 落盘） |
| `tests/architectureBoundary.test.ts` | 禁止 `web → src` / `src → web` / contracts 依赖应用 |

### P1 契约与前后端分离

| 项 | 结果 |
| --- | --- |
| 共享契约包 | 新增 `packages/contracts`（`@attestkern/app-contracts`） |
| RPC 清单 | `scripts/generateContracts.ts` 从 `coreModules()` 生成 **139** 个方法（名称 + owner） |
| RPC 参数 schema | `scripts/generateRpcParams.ts` 生成 **139/139** 条目；270 个已推断字段、146 个必填字段、112 个有类型方法；26 个无入参方法登记白名单（0 个「漏登记」）；`validateRpcParams` 在 AppServer 边界递归校验必填/枚举/数组/对象/格式 |
| 类型化客户端 | `RpcMethod` 联合 + `createAppRpcClient`；`ApiClient` 与 22 个域 API 的方法名全部受它约束 |
| 共享 DTO | `src/types/delivery/*` 迁到 contracts，原路径保留 type-only 转发（34 个类型） |
| 错误码 | 错误码/可重试性/分类迁入 `contracts/errors`，服务端转发 |
| 任务契约 | `TaskContract` 校验（目标/验收/路径/预算/证据）+ 判据 |
| 前端独立包 | `web/package.json` + npm workspaces；根 `dependencies` 移除 React/antd/katex/markdown-it/highlight.js |
| 可调参数 | `app.json` 迁入 contracts，前后端共用 |
| 边界 | `web/src` → `src` import **0**（原 29 处类型 + 1 处 JSON） |
| 判据 | `tests/contractsParity.test.ts`（清单漂移）、`tests/taskContract.test.ts` |

### 2026-12-14 CR 修复批次（本轮）

| 项 | 结果 |
| --- | --- |
| TaskContract 执行层强制（P0） | 新增 `TaskContractEnforcer`：路径约束在任务执行前对实际改动文件裁决、集成期候选快照整体兜底；预算按回报 steps/toolCalls/outputTokens/墙钟裁决；`keepOnFailure:false` 失败收口清理工作树。判据 `tests/taskContractEnforcer.test.ts` |
| 参数 schema 服务端单源（P1） | `generateRpcParams.ts` 的 OVERRIDES 表改为**服务端 handler 消费点**声明；37 个空 schema 消除（26 个为登记的无入参方法，白名单机检）；`delivery.create.checks` 数组元素/budget 子字段收紧。判据 `contractsParity` 空 schema 白名单 |
| 类型化客户端（P1） | 新增 `packages/contracts/src/RpcParamsOf.ts`（`RpcParamsOf` 按方法入参映射，`generateRpcClient.ts` 生成）；`ApiTransport`/`ApiClient.rpc` 参数按方法约束；域 API `Promise<unknown>` 清零（返回形状按服务端 handler 标注） |
| 前端 DTO 单源（P1） | `web/src/types/models.ts`（1307 行）迁至 `packages/contracts/src/ui/models.ts`；原路径保留 type-only 转发；`@attestkern/app-contracts/ui/models` 子路径导出 |
| web 独立构建（P1） | `web/vite.config.ts` 本地化（root=`web/`）；`web/package.json` 声明 `vite`/`typescript` devDependencies 与 `typecheck` script |
| 架构门禁扩面（P1） | `architectureBoundary.test.ts` 新增 desktop 域（源码 + package.json 依赖声明）、生产代码 `require()` 逃逸拦截 |
| 模块 OOP（P2） | 22 个域模块工厂函数统一为 `XxxModule implements ServerModule` class（`register` 唯一公开副作用，便捷工厂保留） |
| God Controller 拆分（P2） | `SessionExportController` 从 `AppController` 拆出（导出/深链单一职责）；AppController 1062→1014 行 |
| 错误码单源（P2） | `ApiClient` 码位改为 contracts re-export，禁止新增字面量码位 |
| core 解耦浏览器全局（P2） | `EventStream` 经 `EventStreamSourceFactory` 注入 EventSource；`ApiClient` 401 通知经 `setAuthNotifier` 注入 |
| 命名统一（P3） | 导出 class 的文件名与类名一致（396 个文件批量改名 + import 修正，含 contracts 生成面 `RpcMethods`/`RpcParams`/`RpcParamsOf`/`RpcValidation`）；新增 `tests/namingConvention.test.ts` 门禁（含 contracts 禁止 kebab-case 多段命名） |

### 2026-12-15 CR 复审修复批次

| 项 | 结果 |
| --- | --- |
| **config.update schema 类型错标（P0 回归）** | 上一批次把 `PERSISTABLE_KEYS` 整表按 `{type:'object'}` 声明，导致 `maxSteps`/`budget*`/`熔断*`（number/boolean）、`baseUrl`/`storageDir`/`apiKey`/`reasoning`（string）、`approval`（枚举）等 14 个标量键在 `AppServer` 边界被 `-32602` 拒绝——设置页保存全量失效。现逐键按服务端消费类型声明（枚举镜像内核 `configFieldSpecs.ENUM_VALUES`），并新增 `nullable` 支持 `null` = 显式清除键。判据：`contractsParity` 真实补丁 30 条正向 + 4 条负向、内核枚举镜像对照 |
| 集成期路径裁决时机（P2） | `IntegrationService` 改为**逐个产物合并前**用 `changedPaths(..., artifact)` 预检，越界产物不落进候选分支；合并后仍整体复核一次（跨任务组合兜底）；`TaskContractEnforcer.changedPaths` 增加终点提交参数（仅接受 `HEAD` 或 40–64 位哈希） |
| `RpcError.ts` 名实不符（P2） | `ApiClient` 拆回 `web/src/core/ApiClient.ts`（传输本体 + 域组合根，25 处 import 同步）；`RpcError.ts` 只保留错误分类与错误码转发 |
| web 独立构建残留（P2） | `devConfig.ts` 迁入 `web/`（唯一实现），`scripts/*`、根 `vite.config.ts`、`web/vite.config.ts`、web 测试均指向同一份；`web/tsconfig.json` 纳入 `devConfig.ts`/`vite.config.ts` 类型检查；`devAddressContract` 增加 web 配置同源判据 |
| 配置枚举运行期收窄（P2） | 新增 `core/ConfigEnums`：下拉档位（DTO 上是 `string`）落盘前收窄到 contracts 枚举，未知值只更新界面不写配置；`ConfigApi.updateConfig` 参数/返回类型改为 `RpcParamsOf['config.update']` + 真实返回形状 |
| 模块缩进（P3） | 19 个 `XxxModule.register` 的工厂迁移残留缩进与错位闭合括号统一为 4/2 空格 |
| 交付测试环境依赖（P2） | 复核确认 `TaskWorkspaceManager`/`DeliveryGit`/`CollaborationRepositories` 的 `realpathSync.native` 修复是本机 8.3 短路径（`TEMP=D:\CODEXD~1`）下 delivery 套件全绿的必要条件 |

### 2026-12-15 硬编码集中管理批次

| 项 | 结果 |
| --- | --- |
| RPC 方法名常量（139 个） | `generateContracts.ts` 额外生成 `RPC.<domain>.<method>` 嵌套常量（含叶子必须属于 `RpcMethod` 的编译期自检）；服务端 22 个模块的 `ctx.rpc(...)` 与前端 20 个域 API 的 `this.rpc(...)` 共 **275 处字面量**改为常量引用。生成器 schema 推导同步支持常量形态（`RpcParams.ts` 字段推断未退化：270 字段 / 146 必填不变） |
| 通知事件名常量（17 个） | 新增 `packages/contracts/src/NotifyEvents.ts`：`NOTIFY_EVENTS` 值表 + `NOTIFY.*` 常量 + 双向覆盖的编译期自检；服务端发送点（`ServerEventBridge`/`TurnOrchestration`/`DeliveryService`/`Graphs/Skills/Memory/Plugins` 模块/`PluginHost`/`WebLiveView`/`SseFanout`）与前端路由点（`StreamEventRouter`/`notify.ts`）统一引用 |
| 配置枚举值表单源 | 新增 `packages/contracts/src/ConfigEnums.ts`：10 组 `*_VALUES` 常量 + `typeof` 派生类型（`ModelAdapterId`/`ReasoningEffort`/`SandboxProfile`/`ApprovalMode`/…）+ `CONFIG_ENUMS` 登记表。RPC schema 引用 `*_VALUES`、`RpcParamsOf` 引用派生类型（不再展开字面量联合）；设置页下拉、`ComposerOptions` 档位序、`ModelRouterDraft`、CLI 白名单（`cliEnums.ts`）、web `ChatMode`/`ConfigEnums` 全部改为引用同一份 |
| 门禁 | 新增 `tests/notifyParity.test.ts`：发送点/路由点裸字面量拦截、路由 case 值域登记校验、`RPC` 常量与 `RPC_METHODS` 一一对应、register/域 API 禁写方法名字面量；`contractsParity` 增加「schema 与派生类型都引用同一份值表」判据 |

### 2026-12-15 硬编码集中管理批次（第二批：状态/传输/环境/存储/事件）

| 项 | 结果 |
| --- | --- |
| 状态词表单源（21 族） | 新增 `packages/contracts/src/Statuses.ts`：`*_VALUES` 值表 + `typeof` 派生类型 + `*_STATUS` 常量 + 跨族扁平索引 `STATUS`。覆盖交付/协作全状态机（订单 7 态、任务 9/7 态、尝试 5 态 + 5 阶段、证据 7 态、问题、用量、计费、PR）、决策复核三段、内核健康、探针健康、桌面更新、SSE 连接、编队车道、侧车生命周期、审批相位/裁决、PR 检查与评审、todo、会话时长、审计结局、源归档结局、工作流步骤终态。DTO 字段改为引用派生类型（12 个交付/协作 DTO 的 `status`/`phase` 不再手抄联合） |
| 状态字面量 codemod | 全项目 **133 处**比较/赋值/字面量对象改为常量引用（audit 解析器、交付/协作服务、决策账本、内核健康桥、HTTP 健康体、web 决策/诊断/图/工具面板、桌面更新服务/侧车监督、preload 三份重复的 `UpdateStatus` 联合合并为 contracts 单份） |
| 传输面单源 | 新增 `packages/contracts/src/Protocol.ts`：`ROUTE`（6 条路由）+ `isFilesPath`（裸 `/files` 与 `/files/x` 都命中，修掉下载 404 风险）+ `MIME` + `EXT_MIME`（静态分发与预览源共用一张表，`contentType` 的 16 分支 switch 收敛为一次查表）+ `HEADER` + `CACHE_CONTROL` + `AUTH`（Bearer 前缀/SSE 查询参数/cookie 名）+ `JSONRPC_VERSION`。服务端分发、鉴权白名单、前端 `ApiClient`/`EventStream`、Vite 代理、eval 脚本共 6 处改为引用同一份 |
| 环境变量名单源 | 新增 `packages/contracts/src/EnvKeys.ts`：70 个 `ATTESTKERN_*` 名字（含桌面壳与构建脚本用的 12 个）。**139 处**字符串字面量（`process.env['X']`、`process.env.X`、`envLimit('X', …)`、静态字段 `TOKEN_ENV = 'X'`）全部改为 `ENV.*` |
| 存储键单源 | `web/src/ui/models/StorageKeys.ts` 从 3 键扩到 13 键：语言/主题/配色/聊天模式/左右栏宽度/右栏收起/会话范围/草稿/渲染现场留存；`LayoutController` 里宽度键的**读写两处**字面量、`i18n`/`ThemePreference`/`ChatModePreference`/`ComposerDraftStore`/`SessionsScope`/`RightPanePreference`/`RenderErrorBoundary` 的私有常量全部改为引用它 |
| DOM 事件与 IPC 通道单源 | 新增 `web/src/core/DomEvents.ts`（3 个 `attestkern:*` 事件，派发点/订阅点共 6 处）与 `desktop/src/shared/IpcChannels.ts`（21 个通道，主进程 `ipcMain.handle` 与 preload `ipcRenderer.invoke` 共 38 处，另附 invoke/push 两族清单） |
| 分组哨兵收敛 | `SessionGrouper.EARLY_KEY` 导出，`SessionViews` 里两处 `'__early__'` 字面量改为引用（此前改名会表现为分组标题显示原始哨兵值） |
| 门禁 | 新增 `tests/statusParity.test.ts`（值表↔常量↔DTO 三方 + 生产代码裸字面量拦截 + **直接读内核 `.d.ts`** 对照工作流步骤终态镜像）；新增 `tests/hardcodedLiterals.test.ts`（路由 / env / 存储键 / 事件通道名四类只允许出现在各自注册表，存储键只锚定真实读写形态以免误伤 DOM id/临时目录前缀） |

### 2026-12-15 硬编码集中管理批次（第三批：领域词表 / 后端工具链词表）

| 项 | 结果 |
| --- | --- |
| 领域词表单源 | `packages/contracts/src/Vocabulary.ts` 从 10 族扩到 **45 族** `*_VALUES` 值表 + `typeof` 派生类型 + 常量三件套。新增：审批回答与参数级规则裁决、审批风险等级、依赖策略、任务依赖类型、评审处置结论、行内评论侧别、差异行类别、签名算法、编队隔离/验证态/补丁失败码（读与应用分别收窄）、凭证状态/检查项/失败码、证据包复核失败码、压缩与决策账本失败码、决策复核检查项、会话拒因、技能来源与编辑模式、智能体类别、检索命中类别、附件类别（读取结果 vs 上传入口分两族）、交接来源、文件树节点类别、模式补丁结局、面板范围、明暗主题与偏好、轻提示与徽标语义、检索供给档位/增强器/两态开关、厂商探测来源。`Statuses.ts` 补 3 族：集成候选状态、子进程结束原因、桌面壳语言设置常量 |
| DTO 与判定点 codemod | `ui/models.ts` 16 个字段、交付/协作 4 个 DTO 字段由手抄联合改为派生类型；服务端（编队补丁读/应用、凭证三个服务、压缩、决策账本与模块、会话归档/编排/模块、检索、技能编辑器、厂商探测、交付存储校验、交付项目、协作执行/PR 状态校验、CLI 沙箱剖面与就绪探针、审计 HTML 语言）与前端（决策面板与模型、编队/上下文/凭证面板、交付详情与证据、协作检视、行内评论、提示与设置）共 160 余处比较/赋值改为常量引用 |
| schema 生成器 | `generateRpcParams.ts` 的 `OVERRIDES` 键改为 `[RPC.delivery.create]` 形式（139 个方法名不再手抄一遍）；新增 `vocabularyEnum` 让 schema 枚举值表可来自 `Vocabulary.ts`（`delivery.create.dependencyPolicy`、`delivery.resolveFinding.resolution` 不再展开字面量）；`generateRpcClient.ts` 同步按模块分组 import、方法清单去重 |
| 后端工具链词表 | 新增 `src/apps/server/services/GitCommand.ts`（30 个 git 子命令，82 处数组首元素替换）、`src/apps/server/services/DigestAlgorithm.ts`（摘要算法 2 + 编码 3，60 处替换）。两者刻意留在后端包内——前端/壳层不调用，进共享包会污染契约面 |
| knip 配置修正 | `knip.json` 的 entry 仍是 `src/apps/cli/auditBin.ts`（大小写与磁盘 `AuditBin.ts` 不一致），导致 23 个模块被误判为「未被引用」；改名后未用文件 73 → 50。本批次新增的四个类型默认不导出（无第二消费者），未用导出类型 42 → 30 |
| 门禁扩展 | `tests/statusParity.test.ts` 的 `FAMILIES` 改为**从 contracts 运行时汇总全部 `*_VALUES`**（83 族；摊平派生表 `COLLAB_OP_VALUES` 与语义需清空的 `ConfigEnums` 单独排除），新增值表自动纳入；`tests/hardcodedLiterals.test.ts` 新增判据 ⑧：`side`/`disposition`/`basis`/`effectClass`/`verificationState`/`isolation`/`severity`/`resolution`/`op` 九类字段的比较/赋值/字面量不得写裸字符串，白名单同样从运行时值表汇总 |

### P4/P3 已完成

- CJK 排版：`text-wrap: pretty/balance`、表格/代码等宽数字。
- 容量面板：`sessionTick` 触发的最小刷新间隔（`capacityMinRefreshMs`），减少回合中重复 RPC。
- 构建：`ATTESTKERN_DIST_DIR` 支持构建到独立目录，避免运行中的 `dist` 阻塞验证（也便于 CI 并行）。
- 流式基线：`StreamStableSplit` 只重渲染已闭合前缀，尾部纯文本；`StreamWindow` 提供虚拟窗口与真实高度回填；`streamStableSplit` / `streamThrottleWiring` / `contextMode` 判据已存在。

### P2 首个内核下沉（W1-2 部分）

- **内核仓** `D:\work_daiy\attestkern-kernel` 新增 `WorkspaceSafeFs`
  （`src/kernel/util/workspaceSafeFs.ts` + 4 个单类型文件）：
  - 路径裁决复用 `WorkspaceGuard`（词法 + realpath）；
  - `stat/read/readText` 返回机读错误码（越界/缺失/非普通文件/超限/IO）；
  - 短读循环 + 硬上限（缺省 64 MiB），不再整文件读入内存；
  - `tests/unit/workspaceSafeFs.test.ts` 6 条判据；目标文件覆盖率 100% statements/branches。
- 内核版本升至 `0.1.0-alpha.64`，`npm pack` 产出
  `attestkern-kernel-0.1.0-alpha.64.tgz` 并 vendor 到应用。
- 应用 `src/apps/server/services/safeFs.ts` 改为**薄文案适配层**：路径/读取/上限逻辑全部委托
  `WorkspaceSafeFs`，`safeResolve/safeReadFile/safeStat` 签名不变，工作区下载/预览/树读取判据全过。
- `kernel:check` 的 vendored tarball integrity、原生 ping、对接面生成物均通过。
- 内核侧 `boundary/arch/style/god/maturity/wiring/offpath/drift/typecheck` 已过；
  全量 coverage 7232 用例通过，branches 98.00%（压线）；`verify:surface` 通过；stress 未跑。
- 内核仓提交 `5df9fa7a`；应用仓提交 `9ba65d6`（参数 schema + WorkspaceSafeFs 接入）。

### 2026-12-14 继续收口

- 内核新增 `RpcProtocolSchema` / `RpcClientGenerator`：递归校验必填、枚举、嵌套、格式与扩展字段，并能生成 TS 调用面和文档。
- 内核新增 `RoutineScheduler`：cron/interval、scope 隔离、跨进程锁、原子落盘、损坏隔离与 tick。
- 内核新增 `AuditLog`：JSONL、HMAC/SHA-256 续链、sidecar 恢复、窗口校验与篡改检测；应用 `auditSink` 已改为兼容门面。
- 应用 `RoutineScheduler` 已改经内核 runtime 域消费；`TaskContract` 已接入交付创建、持久化边界与**执行/集成层强制**（见上表 CR 修复批次）。
- RPC 协议优先域 `delivery` / `sessions` / `threads` / `config` 已完成必填、枚举与嵌套收紧，其余字段也已消除 `unknown`；37 个空 schema 已按服务端消费点声明（26 个登记为无入参白名单）。

## 2. 验证收据

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck`（5 份） | ✅ 0 error |
| `npm run kernel:check` | ✅ 362 源文件 / 52 包导入 / alpha.65 integrity / native ping |
| `npm run docs:check` | ✅ 33 个 Markdown 链接与计数一致 |
| `npm run check:exports` | ✅ exit 0 |
| `npx vitest run --project fast` | ✅ 228 文件 / 1121 用例（含 config.update 真实补丁、内核枚举镜像、常量单源门禁） |
| `npx vitest run --project delivery` | ✅ 3 文件 / 42 用例（含 TEMP 8.3 短路径修复后的 worktree 归属裁决） |
| 内核 `npm run coverage` | ✅ 1029 文件 / 7254 用例通过；statements 99.29%、branches 98.00% |
| 内核 `npm run stress` | ✅ 9 文件 / 24 用例 |
| 内核 `verify:static` / `verify:surface` | ✅ 边界、架构、风格、offpath、漂移、API/视图/配置文档全绿 |
| `npm run build`（默认 dist） | ✅ 原子换入；新增 Windows rename 有界重试 |
| `npm run build:web` | ✅ |
| `npm run smoke` | ✅ 8/8 + 原生 ping |
| `npm run desktop:build` / `desktop:test` | ✅ 57/57 |
| 真 Chrome 全量套件 | ✅ 36 文件 / 84 用例；`themeSchemes` 注入前等待新文档 `head` 就绪 |
| `npx vitest run --project fast`（本批次） | ✅ 230 文件 / 1130 用例（含 statusParity 4 条 + hardcodedLiterals 5 条） |
| `npx vitest run --project delivery`（本批次） | ✅ 3 文件 / 42 用例 |
| `npm run build` / `build:web` / `smoke`（本批次） | ✅ 原子换入 + 冒烟 8/8 + 原生 ping |
| `npm run kernel:check` / `docs:check`（本批次） | ✅ 363 源文件 / 52 包导入；33 个 Markdown 链接与计数一致 |
| `npm run typecheck`（5 份；本批次） | ✅ 0 error |
| `npm run web:test`（全量；本批次） | ✅ 269 文件 / 1256 用例（fast 230/1130 + delivery 3/42 + Chrome 36/84） |
| `npx vitest run --project fast`（第三批） | ✅ 230 文件 / 1133 用例（statusParity 4 条覆盖 83 个值表族；hardcodedLiterals 8 条） |
| `npx vitest run --project delivery` / `--project chrome`（第三批） | ✅ 3 文件 / 42 用例；36 文件 / 84 用例 |
| `npm run typecheck`（5 份；第三批） | ✅ 0 error |
| `npm run build` / `build:web` / `smoke`（第三批） | ✅ 原子换入 + 冒烟 8/8 + 原生 ping |
| `npm run kernel:check` / `docs:check`（第三批） | ✅ 365 源文件 / 52 包导入；33 个 Markdown 链接与计数一致 |
| `npm run check:exports`（第三批） | ⚠ exit 1（knip 仍报 50 个未用文件 / 3 个未用依赖 / 61 个未用导出 / 30 个未用类型，均为存量债务；本批次新增 4 个类型已改为不导出，未新增回归；另外修正了 entry 大小写笔误，未用文件 73 → 50） |
| `npm run desktop:build` / `desktop:test`（第三批） | ✅ 57/57 |

> 旧的 `startAll` 开发进程已停止；默认 `dist` 构建与冒烟均通过。
>
> 补充修复（本批次验证期间发现）：本机 `TEMP=D:\CODEXD~1\tmp`（8.3 短名）时，
> JS `fs.realpathSync` 保留短名而 git 输出长路径，导致交付工作树归属校验误报
> 「任务目录不是独立工作树」、协作仓库注册误报「Register the Git root」。已在
> `TaskWorkspaceManager` / `DeliveryGit.root` / `CollaborationRepositories.register`
> 统一改用 `realpathSync.native` 对齐两侧行为。

## 3. 剩余边界（非阻塞）

| 项 | 当前状态 |
| --- | --- |
| 内核 W2 Provider 目录 / 探测 | 继续按 RFC 在后续版本推进；不影响本次 W1 协议、W2 调度/审计与上下文消费 |
| 真实模型 / 真实付费供应商验收 | 需要外部凭据与账单环境；不在离线 CI 中伪造 |
| 流式进一步视觉回归 | 已有稳定切分、虚拟窗口、节流与上下文预算判据；更高保真的截图/INP 基线可在真实浏览器 CI 环境继续扩展 |

## 4. 收口后维护

1. 新增或修改 RPC 方法时先更新 `packages/contracts`，再重跑 `generateContracts` / `generateRpcParams`。
2. 新增内核通用能力时先在内核仓补契约与判据，发版后走 `kernel:vendor` / `kernel:surface` / `kernel:check`。
3. 交付/自动化入口继续以 `TaskContract` 为前置校验，不从提示词或 UI 文案推断约束。
4. 流式渲染改动必须同时保留稳定切分、虚拟窗口、节流与上下文预算判据。

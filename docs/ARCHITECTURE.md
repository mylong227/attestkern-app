# 架构总览（2026-12-14）

本文件是分层与归属的**一页真源**；长期定型路径见
[ARCHITECTURE-FINALIZATION-PLAN.md](ARCHITECTURE-FINALIZATION-PLAN.md)，历史整改批次见
[CR-2026-12-13-ARCH-REMEDIATION-PLAN.md](CR-2026-12-13-ARCH-REMEDIATION-PLAN.md)。

## 分层

```text
apps/desktop（Electron shell）   窗口 / 托盘 / 更新 / 侧车监督
        │ 只依赖 contracts
apps/web（React 工作台）          展示与交互；只通过 contracts + RPC 访问后端
        │
packages/contracts                RPC 清单 / 生成客户端 / 共享 DTO / 错误码 / 任务契约
        │
apps/server（src/）               应用编排：交付、协作、插件、企业、CLI、配置
        │
@attestkern/kernel（外部 npm 包） 通用引擎：协议、存储、审计、安全 FS、调度、上下文
```

依赖方向只能向下；反向 import 由 `tests/ArchitectureBoundary.test.ts` 拦截。

## 目录与包

| 路径 | 包 | 职责 | 禁止 |
| --- | --- | --- | --- |
| `packages/contracts/` | `@attestkern/app-contracts` | RPC 方法清单、共享 DTO、错误码、任务契约、可调参数 JSON | 依赖 `src/` / `web/` 实现 |
| `web/` | `@attestkern/app-web` | UI、交互、前端缓存、SSE 消费 | import `src/` 业务实现 |
| `src/` | `@attestkern/app` | 业务编排、RPC 模块、CLI、交付/协作/企业 | import `web/` |
| `desktop/` | `@attestkern/app-desktop` | Electron 壳、窗口/托盘/更新/侧车 | 承载业务规则 |
| `vendor/` | — | 内核发行 tarball（非源码副本） | 手改、绕过 `kernel:check` |

## RPC 契约

- 方法清单由 `scripts/GenerateContracts.ts` 从 `coreModules()` 生成到
  `packages/contracts/src/rpc-manifest.json` 与 `RpcMethods.ts`。
- `RpcMethod` 联合覆盖全部方法（当前 181 方法 / 25 个域模块；旧 `delivery.collaboration` 聚合已移除，协作走 33 个独立 scoped 方法）；`web/src/core/ApiClient.ts` 与按域拆分的 API 的方法名都受它约束。
- **方法名与事件名只有一处声明**：`RPC.<domain>.<method>`（`RpcMethods.ts` 生成物）与
  `NOTIFY.<domain>.<event>`（`NotifyEvents.ts`）——服务端 `ctx.rpc(...)`/`ctx.notify(...)`
  与前端 `this.rpc(...)`/`case ...` 都引用常量，禁止再写裸字符串（`tests/NotifyParity.test.ts` 机检）；
  配置文件之外的枚举（适配器/沙箱/推理/审批/语言/聊天模式）同理集中在 `ConfigEnums.ts`。
- **状态词表单源**：`Statuses.ts` 里 24 组 `*_VALUES` 值表 + `typeof` 派生类型 + `*_STATUS` 常量；
  交付/协作 DTO 的 `status`/`phase` 字段直接引用派生类型（不再手抄联合），比较点写
  `STATUS.ready` / `KERNEL_HEALTH.absent`。覆盖交付/协作全状态机、证据、评审问题、用量、
  集成候选、子进程结束原因、PR 状态与 CI/评审态、决策结果与复核三段（pass/warn/fail、
  disabled/empty/not_run、not_applicable）、内核健康、桌面更新态、SSE 连接态、编队车道、
  侧车生命周期、审批轨迹、todo 与源归档结局。`tests/StatusParity.test.ts` 机检
  「值表 ↔ 常量 ↔ DTO ↔ 生产代码」四向一致，并直接读内核 `.d.ts` 对照工作流步骤终态镜像。
- **领域词表单源**：`Vocabulary.ts` 收「不推进的分类词」——协作角色与 33 个网关操作名
  （`COLLAB_OP` + 展平白名单）、审计标签、决策去向/依据/效果类、评审优先级与处置结论、
  修复来源（配置开关与台账来源刻意分两族）、审批回答与参数级规则裁决、风险等级、
  依赖策略与任务依赖类型、行内评论侧别与差异行类别、签名算法、编队隔离与验证态、
  编队补丁失败码（读/应用分别收窄）、凭证状态/检查项/失败码、证据包复核失败码、
  压缩与决策账本失败码、技能来源与编辑模式、智能体类别、检索命中类别、附件类别
  （读取结果 vs 上传入口分两族）、交接来源、文件树节点类别、模式补丁结局、面板范围、
  明暗主题与偏好、徽标语义、检索供给档位、桌面壳语言标签。取值表 `*_VALUES` + 派生类型 +
  常量三件套；判据从运行时枚举自动汇总，新增一族无需回来改测试。
- **后端私有词表留在后端包内**：`src/apps/server/services/GitCommand.ts`（30 个 git 子命令）、
  `DigestAlgorithm.ts`（摘要算法与编码）——它们是后端对 git / Node crypto 的依赖细节，
  前端与桌面壳不调用，放进共享包会让契约面背上不属于它的工具链细节。
- **传输面与对外名字单源**：`Protocol.ts`（路由 `ROUTE`/`isFilesPath`、`MIME`/`EXT_MIME`、
  `HEADER`、`CACHE_CONTROL`、`AUTH`、`JSONRPC_VERSION`）与 `EnvKeys.ts`（70 个
  `ATTESTKERN_*` 变量名）——服务端分发、鉴权白名单、前端客户端、Vite 代理、CLI/env 旋钮全部引用同一份。
- **前端与壳层私有名字留在各自包内**：`web/src/ui/models/StorageKeys.ts`（localStorage 键）、
  `web/src/core/DomEvents.ts`（`attestkern:*` 自定义事件）、`desktop/src/shared/IpcChannels.ts`
  （Electron IPC 通道）——它们是实现细节，不进共享包。
- 上述各类由 `tests/HardcodedLiterals.test.ts` 机检：路由 / env / 存储键 / 事件与 IPC 通道 /
  MIME / 协作 op / 修复来源与优先级，外加 ⑧「词表字段（`side`/`disposition`/`basis`/`severity`/
  `isolation`/`verificationState`/…）不得写裸字符串」——取值集合从 contracts 的 `*_VALUES`
  运行时汇总，新增一族判据自动跟随。
- 变更流程：改模块 → `npm run contracts:generate` → `tests/ContractsParity.test.ts` → typecheck。
- 参数 schema：`RpcParams.ts` 已为全部 181 个方法声明入参 schema（含 impact 域 4 个方法、持久化操作 6 个方法与协作 33 个独立 RPC；部分旧方法仍仅有空 schema 或宽松字段，不能视作完整严格校验）；schema 数据源
  是 `GenerateRpcParams.ts` 的 OVERRIDES 表——按**服务端 handler 消费点**声明（客户端没有字面量
  调用的方法也由此获得约束）；27 个无入参方法登记白名单机检。`validateRpcParams` 在 `AppServer`
  边界递归校验必填/枚举/数组/对象/格式（旧 `ProtocolSchema.ts` 仍保留 8 条强 schema 用于 SDK 生成；`arch:metrics` 的 protocolSchema 计数必须为 8）。
  **标量键必须按服务端消费类型声明**（`config.update` 的 number/boolean/string/枚举，不能一律
  `object`）；`nullable: true` 表示该字段接受 `null`（清除语义）。枚举**值表**在
  `ConfigEnums.ts`（`*_VALUES` 常量），生成物只引用常量与 `typeof` 派生类型、不展开字面量；
  值表镜像内核 `configFieldSpecs.ENUM_VALUES`，由 `contractsParity` 对照内核机检。
- 类型化客户端：`RpcParamsOf.ts`（`RpcParamsOf` 按方法入参映射，`GenerateRpcClient.ts` 从同一
  OVERRIDES 表生成，`npm run contracts:generate` 三步一起跑、`npm run contracts:check` 拒绝漂移、`tests/ContractsParity.test.ts` 直接执行 `--check`）；`ApiTransport` 与 `ApiClient.rpc` 的参数受其约束，域 API 返回形状按服务端
  handler 标注（`Promise<unknown>` 已清零）。UI 侧来自服务端目录的字符串枚举（推理档位、审批档位）
  经 `core/ConfigEnums` 收窄后才落盘，未知值只更新界面。

## 内核下沉

候选与 API 提案见 [KERNEL-SINKING-RFC.md](KERNEL-SINKING-RFC.md)。原则：

1. 跨产品复用、契约稳定、可独立判据、收益可量化；
2. 只能通过 kernel 仓发版 + `npm run kernel:vendor` + `kernel:surface` 消费；
3. 交付中心、协作、插件市场、企业策略、桌面壳**不下沉**。

## 代码归属速查

| 能力 | 归属 |
| --- | --- |
| 会话存储/检查点/回退 | 目标 kernel `session`（当前 app 门面） |
| 审计链/回执/证据包 | 目标 kernel `receipts`/`audit`（当前 app 服务） |
| 安全 FS/工作区守卫 | 目标 kernel `fs`（当前 `SafeFs` + `WorkspaceGuard`） |
| 调度器核心 | 目标 kernel `schedule`（当前 `routineScheduler`） |
| 交付/协作/预算/PR | `src/apps/server/services/{delivery,collaboration}` |
| 交付影响分析 | `src/apps/server/services/impact`（只读 Git/交付/协作视图 + 不可变报告） |
| 插件市场/技能编辑 | `src/apps/server/services/{pluginHost,skillEditor}` |
| UI/流式/上下文面板 | `web/src/ui/*` |
| 窗口/托盘/更新/侧车 | `desktop/src/main/*` |

## 门禁

| 门禁 | 作用 |
| --- | --- |
| `npm run contracts:generate` + `tests/ContractsParity.test.ts`（内嵌 `contracts:check --check`） | 契约清单、参数 schema 与 `RpcParamsOf.ts` 生成物不漂移 |
| `tests/ArchitectureBoundary.test.ts` | 禁止反向 import |
| `npm run kernel:check` | 内核导入单点、tarball integrity、影子实现 |
| `npm run typecheck` | 五份 strict 类型检查 |
| `npm run check:exports` | 未使用文件/导出/依赖（knip exit 0、零 hint；CLI 根入口 `Exec.ts` 不可移除） |
| `npm run web:test` | 前后端判据 |
| `npm run arch:metrics` | 体量/契约覆盖/产物体积基线 |
| `tests/StatusParity.test.ts` | 状态值表单源（值表/常量/DTO/生产代码/内核镜像） |
| `tests/HardcodedLiterals.test.ts` | 路由/env/存储键/事件通道名的裸字面量拦截 |

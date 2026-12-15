# 架构总览（2026-12-14）

本文件是分层与归属的**一页真源**；整改批次与验收见
[ARCH-REMEDIATION-PLAN-2026-12-14.md](ARCH-REMEDIATION-PLAN-2026-12-14.md)。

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

依赖方向只能向下；反向 import 由 `tests/architectureBoundary.test.ts` 拦截。

## 目录与包

| 路径 | 包 | 职责 | 禁止 |
| --- | --- | --- | --- |
| `packages/contracts/` | `@attestkern/app-contracts` | RPC 方法清单、共享 DTO、错误码、任务契约、可调参数 JSON | 依赖 `src/` / `web/` 实现 |
| `web/` | `@attestkern/app-web` | UI、交互、前端缓存、SSE 消费 | import `src/` 业务实现 |
| `src/` | `@attestkern/app` | 业务编排、RPC 模块、CLI、交付/协作/企业 | import `web/` |
| `desktop/` | `@attestkern/app-desktop` | Electron 壳、窗口/托盘/更新/侧车 | 承载业务规则 |
| `vendor/` | — | 内核发行 tarball（非源码副本） | 手改、绕过 `kernel:check` |

## RPC 契约

- 方法清单由 `scripts/generateContracts.ts` 从 `coreModules()` 生成到
  `packages/contracts/src/rpc-manifest.json` 与 `RpcMethods.ts`。
- `RpcMethod` 联合覆盖全部方法；`web/src/core/ApiClient.ts` 与 22 个域 API 的方法名都受它约束。
- **方法名与事件名只有一处声明**：`RPC.<domain>.<method>`（`RpcMethods.ts` 生成物）与
  `NOTIFY.<domain>.<event>`（`NotifyEvents.ts`）——服务端 `ctx.rpc(...)`/`ctx.notify(...)`
  与前端 `this.rpc(...)`/`case ...` 都引用常量，禁止再写裸字符串（`tests/notifyParity.test.ts` 机检）；
  配置文件之外的枚举（适配器/沙箱/推理/审批/语言/聊天模式）同理集中在 `ConfigEnums.ts`。
- 变更流程：改模块 → `npm run contracts:generate` → `tests/contractsParity.test.ts` → typecheck。
- 参数 schema：`RpcParams.ts` 已覆盖 139/139 方法（270 个已推断字段、146 个必填）；schema 数据源
  是 `generateRpcParams.ts` 的 OVERRIDES 表——按**服务端 handler 消费点**声明（客户端没有字面量
  调用的方法也由此获得约束）；26 个无入参方法登记白名单机检。`validateRpcParams` 在 `AppServer`
  边界递归校验必填/枚举/数组/对象/格式（旧 `protocolSchema` 仍保留 8 条强 schema 用于 SDK 生成）。
  **标量键必须按服务端消费类型声明**（`config.update` 的 number/boolean/string/枚举，不能一律
  `object`）；`nullable: true` 表示该字段接受 `null`（清除语义）。枚举**值表**在
  `ConfigEnums.ts`（`*_VALUES` 常量），生成物只引用常量与 `typeof` 派生类型、不展开字面量；
  值表镜像内核 `configFieldSpecs.ENUM_VALUES`，由 `contractsParity` 对照内核机检。
- 类型化客户端：`RpcParamsOf.ts`（`RpcParamsOf` 按方法入参映射，`generateRpcClient.ts` 从同一
  OVERRIDES 表生成）；`ApiTransport` 与 `ApiClient.rpc` 的参数受其约束，域 API 返回形状按服务端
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
| 插件市场/技能编辑 | `src/apps/server/services/{pluginHost,skillEditor}` |
| UI/流式/上下文面板 | `web/src/ui/*` |
| 窗口/托盘/更新/侧车 | `desktop/src/main/*` |

## 门禁

| 门禁 | 作用 |
| --- | --- |
| `npm run contracts:generate` + `tests/contractsParity.test.ts` | 契约清单不漂移 |
| `tests/architectureBoundary.test.ts` | 禁止反向 import |
| `npm run kernel:check` | 内核导入单点、tarball integrity、影子实现 |
| `npm run typecheck` | 五份 strict 类型检查 |
| `npm run check:exports` | 未使用导出/依赖 |
| `npm run web:test` | 前后端判据 |
| `npm run arch:metrics` | 体量/契约覆盖/产物体积基线 |
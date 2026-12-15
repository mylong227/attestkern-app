# 架构整改计划（前后端分离 / 内核下沉 / 效率与准确率 / UI 与流式体验）

- 编制日期：2026-12-14
- 适用范围：`@attestkern/app`（`src/` 后端宿主、`web/` 前端、`desktop/` Electron 壳）
- 依据：仓内实测（文件/行数、RPC 注册、构建产物、判据耗时）+ CR-2026-12-13 修复后的现状
- 本文是**整改计划**；批次不承诺日历时间，以“出口条件”驱动

## 实施进度（2026-12-14 首批）

| 批次 | 状态 | 已落地 |
| --- | --- | --- |
| P0 基线/门禁 | ✅ | `docs/ARCHITECTURE.md`、`docs/metrics/architecture-baseline.json`、`npm run arch:metrics` |
| P1 契约/分离 | ✅ | `packages/contracts`（139 方法清单 + 生成客户端 + 共享 DTO/错误码/任务契约）、workspaces、Web 独立 package、`web → src` 0 处、`RpcMethod` 约束全部 22 个域 API |
| P1/A1 参数 schema | ✅ | 139/139 schema；198 个字段全部有类型、137 个必填字段、0 个 `unknown`；必填/枚举/数组/对象/格式递归校验 |
| P2 内核下沉 | ✅ | W1-1 `RpcProtocolSchema` / `RpcClientGenerator`、W1-2 `WorkspaceSafeFs`、W1-4 `AuditLog`、W2-1 `RoutineScheduler`；上下文继续由 `ContextAssembler` / `ContextCompactor` / `TokenEstimator` 提供 |
| P4 UI/流式 | ✅ | CJK 排版、容量轮询节流、`StreamStableSplit` 稳定前缀切分、`StreamWindow` 虚拟窗口、80ms 节流与上下文预算条均已有判据 |
| P5 任务契约 | ✅ | `TaskContract` 校验、判据与交付创建/持久化边界接入完成 |

> 当前实测：RPC 清单 139/139；参数 schema 139/139（0 个 `unknown`）；`web → src` import 0；
> 前端已拆为 workspace（根 `dependencies` 不再含 React/antd）。

---

## 0. 一页结论

1. **先分家，再下沉**：当前最大的结构性成本不是“代码多”，而是**契约没有单源**——139 个 RPC 只有 8 个有 schema，Web 客户端手工镜像，`web/` 还直接 import `src/` 的类型。先把 `contracts` 独立出来，前后端分离与内核下沉才有可验证的边界。
2. **内核下沉只做“可复用引擎”**：会话存储/检查点、审计链/回执、安全文件系统、RPC 契约与校验、调度器核心、Provider 目录/探测、上下文装配与压缩，具备跨产品复用价值；**交付中心、协作、插件市场、企业租户策略、桌面壳留在应用层**。
3. **效率提升按“热路径”算账**：首屏主块约 1.9 MB（gzip 约 0.6 MB）、全量判据单次约 635 s、RPC 列表 139 方法、`serverServices.ts` 789 行装配 80+ 服务。优化顺序是：契约生成 → 请求合并/分页 → 测试分 Lane → 首屏拆包 → 流式增量渲染。
4. **准确率靠“契约 + 证据”而不是靠更长的提示词**：RPC 入参在边界校验、错误码单源、任务验收标准结构化、评审只认证据、每个修复都有回归判据。
5. **UI 的“流畅美观”是工程指标**：CJK 排版 token、块级增量 Markdown、稳定 key、帧内批处理、无布局跳动、上下文预算可视化；用截图/流式快照/INP 预算做门禁，而不是靠目测。

---

## 1. 现状量化基线（本机实测）

### 1.1 体量

| 区域 | 文件数 | 行数 | 说明 |
| --- | ---: | ---: | --- |
| `src/`（后端宿主 + 扩展层） | 368 | 48,424 | 含 CLI、server、audit、enterprise、host extensions |
| `web/src/`（前端） | 369 | 57,468 | React 工作台；不含 `web/test` |
| `desktop/src/` | 38 | 5,582 | Electron 主进程 + preload |
| `tests/`（后端判据） | 60 | 5,501 | vitest |
| `web/test/`（前端判据） | 216 | 30,586 | 含 15 个 `.test.tsx` |
| **判据总量** | **261 文件** | — | **1224 用例**；桌面 57 条；冒烟 8 项 |

### 1.2 契约与边界

| 指标 | 实测 | 问题 |
| --- | --- | --- |
| RPC 方法 | 139 个 / 22 个域模块 | 注册表是代码，没有可机读的契约清单 |
| 协议 schema 覆盖 | **8 / 139（5.8%）** | `protocolSchema` 只有 threads/turns/approval/question 八条 |
| Web 客户端 | 22 个 `api/*.ts` + 305 行 `ApiClient.ts` | 手写镜像 139 个方法；与后端漂移只能靠测试兜 |
| Web → 后端源码 import | 4 处（3 个类型 + 1 个 JSON） | `DeliveryApi.ts` 直接 import `src/types/delivery/*`；`RuntimeConfig` import `src/config/app.json` |
| 前端 DTO 副本 | `web/src/types/models.ts` 1179 行 | 与后端 DTO 双份维护 |
| 根依赖 | `react`/`react-dom`/`antd`/`katex`/`markdown-it` 与后端依赖同包 | 后端安装即拉前端运行时；无法独立部署/裁剪 |

### 1.3 复杂度热点

| 文件 | 行数 | 风险 |
| --- | ---: | --- |
| `src/apps/server/core/serverServices.ts` | 789 | 单文件装配 80+ 服务，改一处牵全身 |
| `src/apps/server/transport/httpServer.ts` | 838 | 静态/SSE/RPC/健康/文件下载混在一个类 |
| `src/apps/server/services/session/sessionArchive.ts` | 669 | 归档/摘要/用量/清理多职责 |
| `src/apps/cli/cliServerCmds.ts` | 723 | serve 启动、鉴权、播报、SDK 生成多职责 |
| `web/src/ui/controllers/AppController.ts` | 1016 | 全局状态/流/快捷键/命令/错误出口 |
| `web/src/ui/controllers/SessionController.ts` | 739 | 会话、重命名、分叉、回退、详情 |
| `web/src/ui/controllers/ComposerController.ts` | 698 | 输入、附件、队列、模式 |
| `web/src/ui/components/StreamView.tsx` | 767 | 虚拟窗口 + 滚动状态机 + 事件块渲染 |

### 1.4 性能与门禁

| 指标 | 实测 | 备注 |
| --- | --- | --- |
| `npm run web:test` | 261 文件 / 1224 用例 / 约 635 s | `tests 53% + import 29% + environment 16%` |
| `npm run build` | 原子换入，约 20–40 s（tsc 主导） | 已改为目标被占用即失败 |
| `npm run build:web` | 约 3–9 s | 主块：vendor-antd 1,047 KB、index 429 KB、vendor-react 279 KB、i18n 173 KB |
| 首屏主块 | 约 1.9 MB（gzip 约 0.6 MB） | 未含按需加载的 katex/markdown-it |
| 桌面判据 | 57 条，约 1 s | 纯逻辑，无 GUI |
| 冒烟 | 8 项，真起 serve | 已有超时上限 |

### 1.5 已具备的“不要推翻”的资产

- `src/host/kernel/*` 20 个域对接面 + `kernel:check`（包导入单点、tarball integrity、原生加载、影子扫描）。
- SSE `thread.event` 全局序号 + 断线重放 + 背压/字节上限 + 心跳。
- 会话检查点/回退、审计哈希链、交付中心状态机、协作账本、桌面单实例/侧车监督。
- `StreamView` 已有虚拟窗口（`STREAM_WINDOW`）与滚动状态机；不要重写，做**增量输入**与**测量精度**。
- 261 个判据文件是资产；整改必须“先加判据再搬代码”，避免大爆炸式重写。

---

## 2. 目标架构与依赖规则

### 2.1 四层

```text
┌─────────────────────────────────────────────────────────────┐
│ apps/desktop  Electron shell（窗口/托盘/更新/侧车监督）        │
├─────────────────────────────────────────────────────────────┤
│ apps/web      React 工作台（只消费 contracts，不 import src） │
├─────────────────────────────────────────────────────────────┤
│ packages/contracts  RPC schema / DTO / 错误码 / 生成客户端     │
├─────────────────────────────────────────────────────────────┤
│ packages/server     应用编排（交付/协作/插件/企业/CLI）         │
├─────────────────────────────────────────────────────────────┤
│ @attestkern/kernel  通用引擎（协议/存储/审计/安全 FS/调度/上下文）│
└─────────────────────────────────────────────────────────────┘
```

依赖方向**只能向下**，禁止反向 import：

- `web` → `contracts`（类型 + 生成的 client）；**禁止** `web` → `src`（除生成物）。
- `server` → `contracts` + `kernel`；**禁止** `server` → `web`。
- `desktop` → `contracts`（仅类型/常量）；不承载业务规则。
- `contracts` → 无运行时依赖（纯类型 + JSON Schema + 生成器输出）。
- `kernel` → 无应用依赖（这是内核仓的硬约束）。

### 2.2 包布局（建议，不要求一次到位）

```text
package.json                  # workspace 根：只放编排脚本与共享 devDeps
packages/contracts/           # @attestkern/app-contracts
  schema/rpc.ts               # 139 方法单一事实源（name/params/result/stream/owner）
  schema/errors.ts            # 错误码 + 可重试性 + 用户文案 key
  src/generated/client.ts     # 由 schema 生成，禁止手改
  src/generated/dto.ts        # 由 schema/类型生成
apps/server/                  # 现 src/：只留应用编排 + 端口适配
apps/web/                     # 现 web/：独立 package.json / vite / tsconfig / vitest
apps/desktop/                 # 现 desktop/：保持独立包
```

迁移可分批：先建 `packages/contracts` 并让 `web` 只依赖它；`src` 暂时不移动，用 `tsconfig` paths 指向新包，避免一次性大搬目录。

### 2.3 应用层“只做应用的事”

**保留在 `apps/server`：**

- 交付中心（订单、任务 DAG、候选工作树、验收、集成）。
- 协作（成员、组织、预算台账、PR/Webhook、团队网关）。
- 插件市场与 Profile、技能编辑、企业 OIDC 租户策略。
- 应用配置 schema/持久化、UI 需要的聚合读模型。
- CLI 产品命令与文案。
- 桌面侧车生命周期（壳层）。

**下沉到 kernel（候选，见 §4）：**

- 会话事件存储/归档/检查点/回退。
- 审计链、回执签名、证据包。
- 安全 FS/工作区守卫/文件树/搜索。
- RPC 协议 schema、参数校验、错误分类、客户端生成。
- 调度器核心（cron/interval + 持久化 + 锁）。
- Provider 目录/探测/模型能力表。
- 上下文装配、压缩、token 计量。
- MCP/ACP/AG-UI 协议适配（已在扩展层，逐步归位）。

---

## 3. 工作流 A：前后端分离管理

### A1. 契约单源（最高优先）

**现状**：`protocolSchema` 8 条；Web 22 个 api 文件手写；`models.ts` 1179 行。

**目标**：139 个方法全部有 schema；Web client 与 DTO 由 schema 生成；CI 阻止手改生成物。

工作项：

1. 建 `packages/contracts/schema/rpc.ts`：每个方法 `name/owner/params/result/stream/errors`。
2. 参数/结果类型用 JSON Schema 子集（string/number/boolean/object/array + required + enum + format），支持 `additionalProperties:false`。
3. 生成三件产物：
   - `client.ts`（类型化 `call` / `on`，含取消与超时元数据）；
   - `dto.ts`（前后端共享 DTO，删除 `models.ts` 中的镜像）；
   - `rpc.md`（方法表 + 参数/结果/错误，`docs:check` 直接比对）。
4. 后端 `ctx.rpc` 注册时强制带 schema key；启动期校验“注册方法 ⊆ schema”，缺失即 fail-closed。
5. `rpc.list` 返回方法 + schema 版本 + deprecated 标记；前端据此做能力探测。
6. 判据：
   - `rpcSchemaCoverage.test.ts`：`registered === schema.methods`，且无多余/缺失；
   - `generatedClient.test.ts`：重新生成后 `git diff --exit-code`；
   - `rpcParamsValidation.test.ts`：非法参数在边界返回 `-32602`，不进业务层。

**出口条件**：139/139 覆盖；Web 端 0 个手写 RPC 方法签名；契约变更只改 schema + 生成物。

### A2. 依赖与构建分离

**现状**：根 `package.json` 同时有 React/antd 与后端依赖；`web` 没有自己的 package。

工作项：

1. 根改 npm workspaces：`apps/server`、`apps/web`、`apps/desktop`、`packages/contracts`。
2. `apps/web/package.json` 持有 react/antd/katex/markdown-it/highlight.js/vite/vitest/jsdom。
3. `apps/server/package.json` 持有 kernel/sirv/jose/openid-client/optional 重依赖。
4. 根脚本只做编排（`verify`、`dev`、`build`），不再直接依赖任一侧运行时包。
5. CI 拆 job：`server-test`、`web-test`、`desktop-test`、`contract-check`；共享缓存但独立失败域。
6. 产物体积门禁：`web` 主块 gzip 预算（建议首屏 ≤ 450 KB，随基线逐步收紧）。

**出口条件**：`npm ci --workspace apps/web` 后可独立 `build/test`；根 `dependencies` 不再出现 React/antd；后端镜像/安装不拉前端运行时。

### A3. 边界门禁

1. `dependency-cruiser`（或 eslint `no-restricted-imports`）规则：
   - `apps/web/**` 禁止 `../../src/**`（生成物除外）；
   - `src/**` 禁止 `web/**`；
   - `packages/contracts/**` 禁止 import 任何应用包；
   - `desktop/**` 禁止 import `src/apps/**` 业务实现。
2. `knip` 增加 workspace 模式；未使用导出按包报告。
3. 判据：`boundary.test.ts` 扫描 import 图，违规即红（与 `kernel:check` 同风格）。
4. 文档：在 `CONTRIBUTING.md` 写“跨层 import 的唯一合法路径”。

**出口条件**：边界违规 0；新增违规在 PR 阶段被拦。

### A4. API 版本与兼容

1. `protocolVersion` 进 `healthz`/`rpc.list`，客户端握手校验。
2. 方法弃用流程：schema 标 `deprecated` → 双写一个版本 → 删除；禁止无标记直接删。
3. 错误码单源：`contracts/schema/errors.ts`（code、httpStatus、retryable、i18n key、用户建议）。
4. SSE 事件同样进 schema（`thread.event` 等），前端事件路由由生成类型约束。

**出口条件**：破坏性变更必须带版本与迁移说明；客户端不因未知字段崩溃（向前兼容）。

---

## 4. 工作流 B：内核下沉

### B0. 判定标准（四条同时满足才下沉）

1. **跨产品复用**：不是 AttestKernel 特有产品语义。
2. **契约稳定**：接口可用类型/JSON Schema 描述，不依赖 UI 文案。
3. **可独立判据**：不启动 Electron/不依赖应用配置即可测试。
4. **收益可量化**：应用侧删除 ≥ 300 行或消除一处重复实现/安全边界。

不满足则留在应用层，最多抽成 `packages/contracts` 或应用内 port。

### B1. 下沉候选（按优先级）

| 波次 | 候选 | 当前位置 | 目标 | 理由 | 风险 |
| --- | --- | --- | --- | --- | --- |
| W1 | RPC 协议 schema / 校验 / 客户端生成 | `src/host/extensions/contracts/schema`、`tests/serverModulesParity` | kernel `protocol` 域 | 139 方法无契约，是前后端漂移根因 | 需内核发版；生成器要兼容现有 CLI `schema` 命令 |
| W1 | 安全 FS / 工作区守卫 / 文件树 / 搜索 | `SafeFs`、`workspaceTree`、`workspaceContentSearch` | kernel `fs` 域 | 与产品无关，安全判据可复用 | Windows junction/UNC 语义需跨平台判据 |
| W1 | 审计链 / 回执 / 证据包 | `auditSink`、`proof/*`、`audit/*` | kernel `receipts`/`audit` 域 | 已是通用合规能力，应用只做展示 | 历史日志/密钥兼容 |
| W1 | 会话事件存储 / 归档 / 检查点 / 回退 | `sessionArchive`、`sessionEventsCache`、`sessionCheckpoints`、`sessionRewindService` | kernel `session` 域 | 存储语义通用；应用只做 RPC 门面 | 现有 JSONL 格式迁移 |
| W2 | 调度器核心（cron/interval + 持久化 + 锁） | `routineScheduler` | kernel `schedule` 域 | 与交付/自动化产品解耦 | 与 `routines.json` 兼容 |
| W2 | Provider 目录 / 探测 / 模型能力表 | `providerProbe`、`providerPresets`、`modelCatalogService` | kernel `providers` 域 | 模型中立是内核定位 | 厂商预设需版本化 |
| W2 | 上下文装配 / 压缩 / token 计量 | `contextUsageService`、`contextCompactionService`、`ContextAssembler` 调用点 | kernel `context` 域 | 跨产品复用；影响准确率 | 压缩策略需可配置 |
| W3 | MCP/ACP/AG-UI 协议适配 | `src/host/extensions/protocols/*` | kernel `protocols` 域 | 已是标准协议 | 需内核维护者接手 |
| W3 | 沙箱/审批/工具结果管线 | `adapters-approval`、`adapters-sandbox`、`toolResultPipeline` | kernel `security`/`runtime` | 安全边界应单点 | 行为变更需双跑 |

**明确不下沉（应用层）：**

- 交付中心状态机、候选工作树、验收/集成（产品流程）。
- 协作组织/成员/预算/PR/Webhook（产品域）。
- 插件市场、Profile、技能编辑（产品运营）。
- 企业 OIDC 租户策略/审批档位（企业产品策略）。
- 桌面窗口/托盘/更新/侧车监督（壳层）。
- 所有 React 组件、样式、交互文案。

### B2. 下沉流程（每个候选重复）

1. **冻结现状**：在应用侧加判据（输入/输出/错误/边界），作为上游对照。
2. **内核提案**：在 kernel 仓建 issue/ADR，明确 API、错误、版本、迁移。
3. **双实现**：应用侧保留旧实现，通过 port 注入内核新实现；用同一判据双跑。
4. **发版**：kernel tag → `npm run kernel:vendor` → `npm run kernel:surface` → `npm run kernel:check`。
5. **切换**：默认新实现，保留一个版本的 fallback 开关（env/config）。
6. **删除旧实现**：应用侧删除代码与判据中重复部分；`knip` 确认无引用。
7. **回收**：更新 `docs/KERNEL-CONTRACT.md` 与 `docs/ARCHITECTURE.md`，记录能力归属。

### B3. 边界产物

- `src/host/kernel/*` 只做 re-export，不写实现（现有纪律）。
- 新增 kernel 能力必须先有 `ProtocolSchema`/类型，再写实现。
- 禁止在应用里 `import('node:fs')` 绕过 kernel FS 端口（插件宿主除外，需显式白名单）。

**出口条件（按波次）**：

- W1：应用侧删除 ≥ 1500 行重复实现；`kernel:check` 仍绿；会话/审计/FS 判据双跑一致。
- W2：调度器/Provider/上下文三处重复实现 0；应用只保留产品策略。
- W3：协议适配只依赖 kernel 公共面；`extensions` 无影子实现。

---

## 5. 工作流 C：效率与准确率

### C1. 请求与数据路径

| 问题 | 现状 | 整改 |
| --- | --- | --- |
| 列表全量刷新 | `sessions.list`/`fs.list` 每次拉全量 | 游标分页 + `updatedAfter` 增量 + ETag；前端按 key 合并 |
| 多 RPC 串行 | 首屏 config/workspace/sessions 分开拉 | `rpc.batch`（一次 HTTP 多方法）或服务端 `bootstrap.get` 聚合 |
| 事件重复解析 | SSE 每条整帧 JSON + 前端全量状态 patch | 事件 schema 生成类型；按 threadId 分片；只 patch 受影响 slice |
| 大文件读取 | 已加 maxBytes，但 UI 仍可能一次读大文件 | 分块读取 + 语法高亮按可视区；大文件只给摘要 |
| 缓存失效 | 事件缓存 30s TTL | 细粒度失效（thread/event seq）；写入即删对应 key |
| 重活阻塞 | 搜索/扫描部分同步 | 全部异步 + 节点预算；必要时 worker 线程 |

**指标**：`sessions.list` p95、`threads.get` p95、首屏 RPC 总耗时、SSE 端到端延迟（事件产生→DOM 可见）。

### C2. 测试效率

现状 635 s，import 占 29%。整改：

1. 三个 Lane：`fast`（纯 node/jsdom）、`delivery`（Git/子进程串行）、`chrome`（真浏览器串行）。
2. `web:test` 默认跑 `fast`；`verify` 跑全量；本地提供 `test:changed`。
3. 重依赖懒加载：`markdown-it`/`katex`/`highlight.js` 只在用例内动态 import；共享 setup 不预载。
4. 判据夹具复用：临时目录模板、Git 仓库模板、RPC stub 工厂。
5. 目标：fast Lane 单次 ≤ 120 s；全量不显著增长；flaky 率 < 0.5%。

### C3. 准确率工程

1. **边界校验**：所有 RPC 参数按 schema 校验；禁止 `as` 直通业务层。
2. **错误分类**：`invalid/unauthorized/not_found/conflict/rate_limit/timeout/internal` + `retryable`；前端按码给行动建议。
3. **状态机判据**：交付/协作/会话回退用表驱动测试覆盖非法迁移。
4. **证据链**：任务验收必须引用“命令 + 退出码 + 输出摘要/文件哈希”；评审 finding 必须带文件/行/证据。
5. **回归集**：每个线上缺陷 → 一个最小判据；按域维护 `tests/fixtures/regressions/`。
6. **契约测试**：后端 schema 与生成客户端双向快照；破坏性变更红。

### C4. 任务“快准”管线（产品层）

```text
请求 → 任务分类（快模型/规则） → 计划（可选） → 预检（能力/权限/环境）
     → 执行（并行工具 + 预算） → 验证（命令/判据） → 评审（证据） → 验收
```

工作项：

1. **快路径**：低风险、单文件、明确指令 → 跳过重计划，直接执行 + 验证；分类器输出置信度，低置信度走完整计划。
2. **预检**：工作区/依赖/端口/凭据/权限一次检查，失败在 1 次 RPC 内返回可行动原因（避免 60 s 后才报错）。
3. **并行**：只读工具并行；写工具按文件/仓隔离；交付任务 DAG 已有并发，补“同任务内工具批次”。
4. **预算**：每回合 token/工具调用/时长预算；超预算先压缩/收尾，不静默继续。
5. **结果压缩**：工具输出按 schema 提取关键字段；大输出落 artifact + 摘要（已有 files 机制，统一到所有工具）。
6. **验证前置**：任务开始时生成验收命令与期望；执行中增量验证，避免最后一次性失败。
7. **模型路由**：分类/摘要/评审可用快模型；执行用强模型；路由表进 contracts，禁止散落 if-else。
8. **评测集**：20–50 个真实任务（读/写/多文件/失败恢复），每次改动跑 `taskEval`，看成功率/步数/耗时/成本。

**指标**：任务成功率、平均步数、一次验收通过率、人工返工率、P50/P95 完成时间、每任务成本。

---

## 6. 工作流 D：UI、上下文与流式排版

### D1. 设计基线（CJK 优先）

1. **排版 token**：字号阶（12/13/14/16/20/24）、行高（正文 1.65–1.75）、段距（8/12/16）、最大阅读宽度（68–76 ch）。
2. **间距**：4/8 网格；消息块、工具卡、代码块、表格统一 rhythm。
3. **字体**：正文 system-ui + 中文回退；代码 `ui-monospace`；数字等宽（`font-variant-numeric: tabular-nums`）。
4. **层级**：用户/助手/工具/系统四类消息的左侧标记、背景、圆角、hover 行为统一；工具卡默认折叠，摘要一行。
5. **暗色/亮色**：用语义 token，不在组件里写死色值；对比度 ≥ 4.5:1。

### D2. 流式渲染（重点）

现状：`markdown.ts` 有 HTML LRU；`StreamView` 有虚拟窗口。问题在“整条消息重渲染 + 缓存键粒度粗”。

工作项：

1. **块级增量解析**：按空行/围栏切块；只重解析“最后一块 + 未闭合围栏”，已完成块命中缓存。
2. **稳定 key**：块 key 用 `(messageId, blockIndex, blockHash)`；流式追加不改变已渲染块 key，避免整列重挂。
3. **帧内批处理**：SSE 事件进队列，`requestAnimationFrame` 合并；每帧最多提交一次 React 状态。
4. **缓存分层**：`htmlCache` 键加入 `locale`（已做）+ `katexReady`（已做）+ `blockHash`；语言/主题切换只失效样式，不重解析。
5. **无布局跳动**：代码块预留高度、图片占位比例、表格横向滚动容器、工具卡骨架；流式光标不改变行高。
6. **长回答**：超过 N 块后只渲染窗口内块（已有虚拟化），窗口外保留测量高度；跳转/搜索按块索引定位。
7. **代码块**：懒高亮（可视区 + 空闲时间）、复制按钮状态、行号可选、超长行横向滚动。
8. **表格**：窄屏横向滚动 + 首列 sticky；大表虚拟行。
9. **错误/重试**：流式中断保留已渲染内容 + 明确“继续/重试”入口，不清空。

**指标**：流式帧率 ≥ 50 fps（中端机）、长任务 < 50 ms、INP p75 < 200 ms、首 token 到可见 < 100 ms（前端处理部分）、布局偏移 CLS < 0.02。

### D3. 上下文体验

1. **预算可视化**：输入区上方/侧栏显示 token 预算条（system/tools/history/attachments），超阈值变色并给“压缩/裁剪”入口。
2. **上下文地图**：按消息块列出“进入上下文/被压缩/被丢弃”，点击定位；压缩前预览将丢失的内容。
3. **压缩交互**：手动压缩显示“保留最近 N 条 + 摘要”的结果 diff；可撤销（检查点）。
4. **引用与附件**：@文件引用显示“已读/被截断/超限”；附件卡片显示 token 估算。
5. **会话切换**：保留滚动位置与草稿（已修草稿）；切回时先渲染缓存快照，再增量补拉。

### D4. 布局与信息密度

1. 中栏宽度自适应：阅读模式（窄，居中）与工作模式（宽，工具卡并排）。
2. 右栏面板可拖拽/折叠；移动端抽屉不遮挡输入区。
3. 工具卡分级：一行摘要 → 展开参数/结果 → 查看原始 JSON；默认只显示“做了什么 + 结果”。
4. 事件详情面板真正可达（CR P2-23 已修），补“上一条/下一条”导航。
5. 空态/加载/错误三态统一组件；长列表骨架屏。

### D5. 前端性能

1. **拆包**：antd 按组件/路由拆分；`vendor-antd` 目前 1.05 MB，目标首屏只带壳与首屏组件。
2. **按需**：katex/markdown-it/highlight.js 保持动态 import；协作/交付/控制台按路由懒加载。
3. **渲染**：消息组件 `memo` + 选择器化状态；避免 AppController 大对象导致全树重渲。
4. **内存**：虚拟窗口外的 HTML 缓存有界；大附件用 object URL，不驻留 base64。
5. **预算门禁**：CI 记录主块 gzip、路由块大小；超预算 10% 报警。

### D6. UI 质量门禁

1. 视觉回归：关键页面（会话流、工具卡、设置、控制台、窄屏）截图对比。
2. 流式快照：固定事件序列，断言 DOM 块数/高度/滚动位置/无重复。
3. a11y：axe 扫描 + 键盘走查（Tab/Enter/Esc/焦点回归）。
4. 主题：亮/暗/跟随系统 + 五套主题色，截图矩阵。
5. i18n：中英切换后布局不溢出、无裸键（已有门禁，补截图）。

---

## 7. 工作流 E：任务“快准”验收标准

每个任务（交付中心/自动化/普通回合）统一以下契约：

| 字段 | 要求 |
| --- | --- |
| goal | 一句话目标，可验证 |
| acceptance | ≥1 条可执行判据（命令/文件/行为） |
| constraints | 允许修改的路径、禁改项、依赖策略 |
| evidence | 命令、退出码、输出摘要、文件哈希/截图 |
| budget | token/工具调用/时长上限 |
| rollback | 失败时保留工作树/检查点，可重试 |

执行规则：

1. **先预检后执行**：工作区、依赖、端口、凭据、权限一次检查。
2. **小步验证**：每个写操作后跑最小检查；最后跑完整验收。
3. **失败分类**：环境/权限/依赖/代码/需求/未知；环境类不得用改代码“修复”。
4. **重试有上限**：同一失败 2 次后停止并给出证据与下一步，不无限循环。
5. **评审独立**：评审模型只读 diff + 判据，不执行工具；finding 必须带证据。
6. **验收不可变**：accepted 后不可静默改；返工走新候选/新版本。

---

## 8. 实施批次与出口条件

> 批次按依赖排序，不按日历；每批必须先加判据再改代码。

### P0. 基线与门禁（先做，1 个批次）

- 固化 RPC 方法快照、边界 import 清单、首屏 bundle 基线、测试 Lane 耗时、任务成功率基线。
- 新增 `boundary.test.ts`、`rpcSchemaCoverage.test.ts`（先允许 8/139 的已知缺口，标 `todo`，但数量锁定）。
- 产出 `docs/ARCHITECTURE.md` 一页图 + 归属矩阵。
- **出口**：基线数据可复现；新增违规会红。

### P1. 契约与前后端分离（最高 ROI）

- `packages/contracts`：schema + 生成 client/DTO/docs。
- 139 方法 schema 全量；删除 `models.ts` 镜像；`DeliveryApi` 改用生成类型。
- workspaces + 依赖拆分；Web 独立 package。
- **出口**：web→src 违规 0；手写 RPC 签名 0；生成物 drift 门禁绿；Web 可独立构建。

### P2. 内核下沉 W1

- RPC 协议/校验、安全 FS、审计/回执、会话存储/检查点。
- 每项按 B2 流程双跑；应用侧删除重复实现。
- **出口**：四项内核能力在 kernel 发版并被应用消费；应用侧 ≥1500 行删除；判据双跑一致。

### P3. 内核下沉 W2 + 应用瘦身

- 调度器、Provider 目录/探测、上下文装配/压缩。
- 拆 `serverServices.ts`：按域组装（session/delivery/context/observability），保留一个薄 composition root。
- 拆 `httpServer.ts`：静态、SSE、RPC、文件、健康各自 router。
- **出口**：`serverServices.ts` < 300 行；`httpServer.ts` < 400 行；重复实现 0。

### P4. UI/流式/上下文（可与 P2/P3 并行）

- 设计 token + 消息 rhythm；块级增量 Markdown；帧批处理；稳定 key。
- 上下文预算条/地图/压缩预览；工具卡分级；详情面板导航。
- 拆包与预算门禁；截图/流式/a11y 判据。
- **出口**：INP/CLS/长任务达标；首屏 gzip ≤ 450 KB；流式快照稳定；无布局跳动回归。

### P5. 任务快准 + 评测闭环

- 任务分类器/快路径、预检、并行工具、预算、结果压缩、验收结构化。
- `taskEval` 评测集 + 失败分类看板；模型路由表进 contracts。
- **出口**：一次验收通过率提升、平均步数下降、返工率下降；评测可重复。

---

## 9. KPI（当前 → 目标）

| 指标 | 当前（实测/已知） | 目标 |
| --- | --- | --- |
| RPC schema 覆盖 | 139/139 条目（4 个类型） | 139/139 类型/必填 |
| Web 手写 RPC 签名 | 139（22 文件） | 0（生成） |
| `web` → `src` import | 4 | 0 |
| 前端 DTO 副本 | 1179 行 `models.ts` | 0（生成/引用 contracts） |
| 根前端运行时依赖 | React/antd 等 6+ | 0 |
| `serverServices.ts` | 789 行 | < 300 行 |
| `httpServer.ts` | 838 行 | < 400 行 |
| 首屏主块 gzip | 约 0.6 MB | ≤ 0.45 MB（再逐步收紧） |
| 全量判据 | 约 635 s | 不增长；fast Lane ≤ 120 s |
| 流式长任务 | 未量化 | < 50 ms/帧；INP p75 < 200 ms |
| 任务一次验收通过率 | 待采集 | 基线 + 20% |
| 平均任务步数 | 待采集 | 基线 − 15% |
| flaky 率 | 待采集 | < 0.5% |

> 未实测的指标在 P0 采集，不凭空填数；目标值在基线出来后按域校准。

---

## 10. 风险与回滚

| 风险 | 触发 | 缓解 |
| --- | --- | --- |
| 契约迁移破坏现有客户端 | schema 与手写签名不一致 | 双写一版；生成 client 保留旧方法名；契约测试 |
| 内核发版滞后阻塞应用 | 上游排期 | 应用侧 port + fallback；W1 先做不依赖新内核的 contracts |
| workspaces 迁移导致 CI 抖动 | 依赖提升/路径变化 | 先加 `contracts` 包，暂不移动 `src`；逐包切换 |
| 流式重写引入渲染回归 | 块 key/缓存 | 固定事件序列快照 + 截图；保留旧渲染路径开关 |
| 拆包导致重复依赖 | antd 多 chunk | 先度量再拆；`rollup-plugin-visualizer` 预算门禁 |
| 下沉后行为差异 | 旧实现有历史特例 | 双跑判据；差异逐条登记；一个版本 fallback |
| UI 改动影响可访问性 | 新组件 | axe + 键盘判据 + 对比度检查 |

**回滚原则**：每个批次独立可 revert；内核切换用配置开关；数据格式变更必须向前兼容（读旧写新）。

---

## 11. 治理方式

1. **ADR**：每个跨层/下沉决策一页（背景、选项、结论、迁移、回滚），放 `docs/adr/`。
2. **PR 纪律**：一个 PR 只做一件事；搬运与行为变更分开；新增/修改判据必须同 PR。
3. **架构看板**：每月复核 KPI（契约覆盖、边界违规、bundle、测试 Lane、任务成功率）。
4. **依赖预算**：新增运行时依赖需说明“为什么内核/现有依赖不够”，并过 `npm audit`。
5. **文档事实**：数字由脚本生成或跑过再写；`docs:check` 扩展为校验计数（P3-13 的后续）。

---

## 12. 前 10 个可立即执行的动作

1. 建 `packages/contracts/schema/rpc.ts`，先把 139 个方法名/owner 从 `coreModules()` 导出成 JSON（不写参数也能先锁清单）。
2. 加 `rpcSchemaCoverage.test.ts`：注册方法 ⊆ schema；缺口数量固定为 131，逐批减少。
3. 把 `protocolSchema` 的 8 条迁到新 schema，跑通生成器 → 生成 client → 替换 `threadsApi` 一个文件做样板。
4. 加 `boundary.test.ts`：禁止 `web/**` import `src/**`；先把 4 处违规列入 allowlist 并标 TODO。
5. 新建 `apps/web/package.json`（先不移动目录），把前端依赖从根 package 复制过去，验证独立 install/build。
6. 删除 `web/src/types/models.ts` 中与 `src/types/delivery/*` 重复的 DTO，改 import contracts（先做 delivery 一组）。
7. 给 `serverServices.ts` 画依赖表，按 session/delivery/context/observability 切四个装配函数（纯搬移，行为不变）。
8. 给 `httpServer.ts` 抽 `staticRouter`/`sseRouter`/`filesRouter`/`healthRouter`（纯搬移），补路由级判据。
9. 流式渲染先做“最后一块增量解析 + 稳定块 key”，用固定事件序列快照钉住 DOM/滚动。
10. 采集任务基线：成功/失败/步数/耗时/成本，落 `docs/metrics/task-baseline.json`，作为 P5 对照。

---

## 13. 附：本次计划的边界说明

- 内核是外部 npm 包（`vendor/attestkern-kernel-0.1.0-alpha.65.tgz`）；所有“下沉”都必须走 kernel 仓发版 + `kernel:vendor` + `kernel:surface`，应用仓不能直接改 `node_modules`。
- 本文不包含具体代码改动；P0 的基线采集与判据先行是后续所有批次的准入条件。
- 与 CR-2026-12-13 的关系：该轮修复解决的是安全/正确性缺陷；本计划解决的是**结构、契约、性能与体验**的长期成本，二者不互相替代。

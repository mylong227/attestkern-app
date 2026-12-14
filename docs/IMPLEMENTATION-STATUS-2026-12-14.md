# 架构整改实施状态（2026-12-14）

对应计划：[ARCH-REMEDIATION-PLAN-2026-12-14.md](ARCH-REMEDIATION-PLAN-2026-12-14.md)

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
| RPC 参数 schema | `scripts/generateRpcParams.ts` 生成 **139/139** 条目；198 个参数字段全部有类型、137 个必填字段，0 个 `unknown`；`validateRpcParams` 在 AppServer 边界递归校验必填/枚举/数组/对象/格式 |
| 类型化客户端 | `RpcMethod` 联合 + `createAppRpcClient`；`ApiClient` 与 22 个域 API 的方法名全部受它约束 |
| 共享 DTO | `src/types/delivery/*` 迁到 contracts，原路径保留 type-only 转发（34 个类型） |
| 错误码 | 错误码/可重试性/分类迁入 `contracts/errors`，服务端转发 |
| 任务契约 | `TaskContract` 校验（目标/验收/路径/预算/证据）+ 判据 |
| 前端独立包 | `web/package.json` + npm workspaces；根 `dependencies` 移除 React/antd/katex/markdown-it/highlight.js |
| 可调参数 | `app.json` 迁入 contracts，前后端共用 |
| 边界 | `web/src` → `src` import **0**（原 29 处类型 + 1 处 JSON） |
| 判据 | `tests/contractsParity.test.ts`（清单漂移）、`tests/taskContract.test.ts` |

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
- 应用 `RoutineScheduler` 已改经内核 runtime 域消费；`TaskContract` 已接入交付创建与持久化边界，非法目标/验收/路径/预算在执行前拒绝。
- RPC 协议优先域 `delivery` / `sessions` / `threads` / `config` 已完成必填、枚举与嵌套收紧，其余字段也已消除 `unknown`。

## 2. 验证收据

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck`（5 份） | ✅ 0 error |
| `npm run kernel:check` | ✅ 362 源文件 / 52 包导入 / alpha.65 integrity / native ping |
| `npm run docs:check` | ✅ 33 个 Markdown 链接与计数一致 |
| `npm run check:exports` | ✅ exit 0 |
| `npx vitest run --project fast` | ✅ 225 文件 / 1104 用例 |
| `npx vitest run --project delivery` | ✅ 3 文件 / 42 用例 |
| 内核 `npm run coverage` | ✅ 1029 文件 / 7254 用例通过；statements 99.29%、branches 98.00% |
| 内核 `npm run stress` | ✅ 9 文件 / 24 用例 |
| 内核 `verify:static` / `verify:surface` | ✅ 边界、架构、风格、offpath、漂移、API/视图/配置文档全绿 |
| `npm run build`（默认 dist） | ✅ 原子换入；新增 Windows rename 有界重试 |
| `npm run build:web` | ✅ |
| `npm run smoke` | ✅ 8/8 + 原生 ping |
| `npm run desktop:build` / `desktop:test` | ✅ 57/57 |
| 真 Chrome 全量套件 | ✅ 36 文件 / 84 用例；`themeSchemes` 注入前等待新文档 `head` 就绪 |
| `npm run web:test`（全量） | ✅ 264 文件 / 1230 用例（fast 225/1104 + delivery 3/42 + Chrome 36/84） |

> 旧的 `startAll` 开发进程已停止；默认 `dist` 构建与冒烟均通过。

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

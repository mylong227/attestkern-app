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
| 类型化客户端 | `RpcMethod` 联合 + `createAppRpcClient`；`ApiClient` 与 22 个域 API 的方法名全部受它约束 |
| 共享 DTO | `src/types/delivery/*` 迁到 contracts，原路径保留 type-only 转发（34 个类型） |
| 错误码 | 错误码/可重试性/分类迁入 `contracts/errors`，服务端转发 |
| 任务契约 | `TaskContract` 校验（目标/验收/路径/预算/证据）+ 判据 |
| 前端独立包 | `web/package.json` + npm workspaces；根 `dependencies` 移除 React/antd/katex/markdown-it/highlight.js |
| 可调参数 | `app.json` 迁入 contracts，前后端共用 |
| 边界 | `web/src` → `src` import **0**（原 29 处类型 + 1 处 JSON） |
| 判据 | `tests/contractsParity.test.ts`（清单漂移）、`tests/taskContract.test.ts` |

### P4/P3 部分

- CJK 排版：`text-wrap: pretty/balance`、表格/代码等宽数字。
- 容量面板：`sessionTick` 触发的最小刷新间隔（`capacityMinRefreshMs`），减少回合中重复 RPC。
- 构建：`ATTESTKERN_DIST_DIR` 支持构建到独立目录，避免运行中的 `dist` 阻塞验证（也便于 CI 并行）。

## 2. 验证收据

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck`（5 份） | ✅ 0 error |
| `npm run kernel:check` | ✅ 365 源文件 / 51 包导入 / 20 域 / integrity / native ping |
| `npm run docs:check` | ✅ 32 个 Markdown 链接与计数一致 |
| `npm run check:exports` | ✅ exit 0 |
| `npx vitest run` | ✅ 264 文件 / 1228 用例 |
| `ATTESTKERN_DIST_DIR=.tmp/dist-verify npm run build` | ✅ 原子换入独立目录 |
| 独立构建运行时 | ✅ 起 serve：`/healthz=ok`、`/rpc config.get` 有 result、`/` 200 |
| `npm run build:web` | ✅ |
| `npm run desktop:build` / `desktop:test` | ✅ 57/57 |

> 默认 `npm run build`（写 `dist`）当前被运行中的
> `scripts/startAll.ts --open --no-build`（PID 21540 → serve PID 1368）占用，按新门禁
> 直接失败而不是退化覆盖。停止该开发进程后即可正常原子换入 `dist`。

## 3. 未完成（需要下一批）

| 项 | 原因/边界 |
| --- | --- |
| RPC **参数级** schema 139/139 | 当前清单 139/139，但参数 JSON Schema 仍 8/139；需逐域补 131 条（大工程，不能靠猜测生成） |
| P2 内核下沉 | 内核是外部 npm 包；`docs/KERNEL-SINKING-RFC.md` 已给出 W1/W2 API、迁移、验收，实际落地需 kernel 仓发版 + `kernel:vendor` |
| P4 块级增量 Markdown / 上下文预算条 | 需要先有流式快照与截图基线，避免无判据改视觉 |
| P5 任务契约接入交付/编排 | 契约层与判据已就绪；接入交付表单/编排需改产品字段与迁移 |
| `npm run build` 默认路径 | 被开发进程占用；停服后绿（独立目录已证明构建可复现） |

## 4. 下一步（按依赖）

1. 停掉 `startAll` 开发进程，重跑默认 `npm run build` + `npm run smoke`。
2. 按域补 RPC 参数 schema（先 delivery/sessions/threads/config），每域加非法入参判据。
3. 把 `TaskContract` 接入交付创建与自动化入口，保留现有字段兼容。
4. 在 kernel 仓实现 W1-1（协议）与 W1-2（安全 FS），发版后按 RFC 双跑切换。
5. 建立流式快照/截图基线后，再做块级增量渲染与上下文预算条。
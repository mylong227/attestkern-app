# REQ-20261216-001 实现记录

## 契约

- `packages/contracts/src/impact/`（每文件一个顶层 DTO）：`ImpactFile` / `ImpactFinding` / `ImpactAffected` / `ImpactWarning` / `ImpactDismissal` / `ImpactReport` / `ImpactReportSummary` / `ImpactReportView` / `ImpactAnalyzeResult` / `ImpactListResult` / `ImpactDismissResult` / `ImpactPolicy` 及协作只读视图 DTO。`ImpactAffected` 增加可选 `commit`；`ImpactReportSummary.staleReason` 收窄为 `ImpactStaleReason`。
- `packages/contracts/src/Vocabulary.ts`：新增 `IMPACT_CATEGORY*`、`IMPACT_FILE_CHANGE*`、`IMPACT_FINDING_CODE*`、`IMPACT_WARNING_CODE*`、`IMPACT_STALE_REASON*`、`IMPACT_AFFECTED_*`（`IMPACT_AFFECTED_MATCH` 含 `commit-range`）值表/类型/常量；`packages/contracts/src/Statuses.ts` 新增 `IMPACT_REPORT_STATUS*` 并纳入 `STATUS` 扁平索引。
- 契约生成：`node scripts/GenerateContracts.ts`（143 方法）、`node scripts/GenerateRpcParams.ts`（143 方法 schema）、`node scripts/GenerateRpcClient.ts`（143 方法入参映射）。

## 后端

- `src/apps/server/modules/ImpactModule.ts`：注册 4 个 `RPC.impact.*` 方法并转交服务门面。
- `src/apps/server/services/impact/`：
  - `ImpactInput` 入参校验；`ImpactPolicy` 来自 `RuntimeConfig.server`；
  - `ImpactClassifier` 路径分类/敏感路径/契约与 RPC 判定；
  - `ImpactFindings` 规则发现项与风险汇总（生产代码/配置/API/跨 ≥2 应用根为 medium）；
  - `ImpactGitReader` 只读 Git 读取（rev-parse/diff -z/status/cat-file/merge-base，`GIT_OPTIONAL_LOCKS=0`，`exists()` 与 `isCommitInRange()`；`-z` 保留非 ASCII/空白/重命名路径）；
  - `ImpactDeliveryMatcher`（`outputs` 路径重叠 + `attempts[].artifact` / `candidate.commit` 提交范围匹配；同一次分析内按 commit 去重复用范围查询）/ `ImpactCollaborationMatcher`（按平台路径语义、仅启用仓库、只记录实际命中/继承路径）/ `ImpactCollaborationReader`（复制 sqlite+WAL 到临时目录只读，区分 `ok/missing/corrupt`）/ `ImpactDeliveryReader`（只读 `orders.json`，区分 `ok/missing/corrupt`，只读扫描其他项目账本以拒绝外来订单）；
  - `ImpactAnalyzer` 编排（同项目订单过滤、依赖源缺失/损坏告警、状态与告警）；`ImpactReportValidator` 报告结构与词表校验；`ImpactReportStore` 不可变写入/读取/列表/豁免（锁内去重写入、索引失败回滚、结构/哈希/索引一致性 fail-closed；写锁竞争有界异步等待 `impactLockWaitMs`）；`ImpactProject` 项目门面（先校验入参与仓库绑定再幂等重放、语义去重、stale 四原因、豁免校验）；`ImpactService` 跨项目注册表 + `SecretRedactor.redactText` 错误脱敏。
- 接入：`ServerServices` 增加 `impact` 与 `closeImpact()`；`AppServer.shutdown()` 调用关闭。

## 前端

- `web/src/core/api/ImpactApi.ts` 并由 `ApiClient` 暴露 `impact` 域。
- `web/src/ui/features/impact/`：`ImpactController`（`DeliveryId.create()` 生成 requestId，入参 trim，刷新列表不复用旧 in-flight，选择/操作代际隔离并清理 busy）、`ImpactViewState`、`ImpactLabels`（风险/发现/告警/过期原因/来源/命中方式/依赖类型标签）、`ImpactReportList`、`ImpactReportDetail`（告警与过期原因本地化、豁免原因/操作者/时间展示）、`ImpactTab`（默认输入不再提供非法 `HEAD~1`，列表告警本地化与空/加载/错误/详情态）、样式。
- 注册：`PanelRegistry`、`ConsoleRegistry`、`PanelScope`、`PaneRenderers`；en 词条分片 `web/src/ui/i18n/en/Impact.ts`；后端 en 词条补入 `src/apps/i18n/en/Server.ts`。

## 参数

`packages/contracts/src/config/app.json` 的 `server` 段新增：`impactMaxChangedFiles`、`impactLargeChangeThreshold`、`impactDefaultListLimit`、`impactListMaxLimit`、`impactMaxAffected`、`impactLockWaitMs`（存储写锁最长异步等待，5000ms），并同步 `RuntimeConfig` 接口与 `ImpactPolicy.LOCK_WAIT_MS`。

## 验证（2026-12-17 本机实跑，Windows / Node v24.22.1 / npm 11.19.1 / Asia-Shanghai）

- 实际提交：实现提交 `0e5694c`（`8995390` 是同一轮前的门禁与生成链修复）；本说明随文档提交落在其后。
- 定向代码修改后的判据：`npx vitest run --project fast tests/ImpactAnalyzer.test.ts tests/ImpactDependency.test.ts tests/ContractsParity.test.ts` → 3 文件 / 37 条通过（新增锁等待成功、锁超时、commit 去重、生成物漂移 4 条）。
- `npm run typecheck`（后端/前端/桌面/脚本/判据五份）→ 0 error；`npm run check:exports` → knip exit 0 零 hint；`npm run contracts:check` → 143 方法映射一致；`npm run kernel:check` → 385 源文件 / 52 处内核包导入收敛；`npm run docs:check` → 36 个 Markdown 相对链接与域/RPC 计数一致。
- 构建与冒烟：`npm run build`（dist 原子换入）、`npm run build:web`、`npm run smoke`（9 项含原生 ping）均 exit 0；`npm run desktop:build`、`npm run desktop:test` → 57/57。
- `npm run web:test` 首轮（全量）→ 274 文件 / 1304 条：268 文件通过，6 文件 20 条失败；失败归因定位为既有 Windows PowerShell 策略把交付验证 runner 判为未签名脚本，以及 3 处仍写 26 项导航/关停 mock 未接 `closeImpact` 的过期判据，不是因为影响分析业务逻辑错误。
- 修复后复跑失败面：`npx vitest run --project fast tests/SessionExecutionIsolation.test.ts web/test/ConsoleView.test.ts web/test/GovernanceTab.test.ts` → 3 文件 / 13 条通过；`DeliveryCenter.test.ts` → 13/13 通过；`CollaborativeDelivery.test.ts` → 13/13 通过；`DeliveryRequirements.test.ts` → 16/16 通过（全量连续运行中曾出现 1 条 180s 超时，单独复跑通过，属于本机高负载/锁文件准备慢，未提高原时限掩盖）。合计 6 个失败文件均已复跑通过。
- 仍未执行/不作为本次判定：真实桌面 GUI 冒烟、NSIS 打包/签名、真实外部模型账单与远端 GitHub/TLS 验收；不把非影响分析的旧需求历史收据当本轮结果。
- 基线快照：`docs/metrics/architecture-baseline.json` 由 `npm run arch:metrics -- --write` 生成于 2026-12-17T08:42:24.744Z；脆弱的用例总数与耗时不在文档重复承诺，以一次 `web:test` 原生命周期输出为准。
- 最终全链复核：提交 `431aec0` 后的首轮 `npm run verify` 在 `web:test` 的 `CollaborativeDelivery.test.ts`「two real repositories」等待 `awaiting_acceptance` 时于 120s 夹具上限超时（同轮 273 个文件 / 1303 条通过、1 条失败，未进入后续构建）；该条单独 `--project delivery -t "two real repositories"` 复跑通过，紧接着**重复完整 `npm run verify`**（第二个原生命令生命周期）退出码 0：274 文件 / 1304 条通过，后端与前端构建、9 项冒烟、桌面构建及 57/57 桌面判据全部通过。该偶发超时未被掩盖为首次全绿，也未通过放宽用例时限来消除。

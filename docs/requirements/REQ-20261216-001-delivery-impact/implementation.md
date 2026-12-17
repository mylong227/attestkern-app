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
  - `ImpactDeliveryMatcher`（`outputs` 路径重叠 + `attempts[].artifact` / `candidate.commit` 提交范围匹配）/ `ImpactCollaborationMatcher`（按平台路径语义、仅启用仓库、只记录实际命中/继承路径）/ `ImpactCollaborationReader`（复制 sqlite+WAL 到临时目录只读，区分 `ok/missing/corrupt`）/ `ImpactDeliveryReader`（只读 `orders.json`，区分 `ok/missing/corrupt`，只读扫描其他项目账本以拒绝外来订单）；
  - `ImpactAnalyzer` 编排（同项目订单过滤、依赖源缺失/损坏告警、状态与告警）；`ImpactReportValidator` 报告结构与词表校验；`ImpactReportStore` 不可变写入/读取/列表/豁免（锁内去重写入、索引失败回滚、结构/哈希/索引一致性 fail-closed）；`ImpactProject` 项目门面（先校验入参与仓库绑定再幂等重放、语义去重、stale 四原因、豁免校验）；`ImpactService` 跨项目注册表 + `SecretRedactor.redactText` 错误脱敏。
- 接入：`ServerServices` 增加 `impact` 与 `closeImpact()`；`AppServer.shutdown()` 调用关闭。

## 前端

- `web/src/core/api/ImpactApi.ts` 并由 `ApiClient` 暴露 `impact` 域。
- `web/src/ui/features/impact/`：`ImpactController`（`DeliveryId.create()` 生成 requestId，入参 trim，刷新列表不复用旧 in-flight，选择/操作代际隔离并清理 busy）、`ImpactViewState`、`ImpactLabels`（风险/发现/告警/过期原因/来源/命中方式/依赖类型标签）、`ImpactReportList`、`ImpactReportDetail`（告警与过期原因本地化、豁免原因/操作者/时间展示）、`ImpactTab`（默认输入不再提供非法 `HEAD~1`，列表告警本地化与空/加载/错误/详情态）、样式。
- 注册：`PanelRegistry`、`ConsoleRegistry`、`PanelScope`、`PaneRenderers`；en 词条分片 `web/src/ui/i18n/en/Impact.ts`；后端 en 词条补入 `src/apps/i18n/en/Server.ts`。

## 参数

`packages/contracts/src/config/app.json` 的 `server` 段新增：`impactMaxChangedFiles`、`impactLargeChangeThreshold`、`impactDefaultListLimit`、`impactListMaxLimit`、`impactMaxAffected`，并同步 `RuntimeConfig` 接口。

## 验证

实际执行的类型检查、门禁、判据、构建与冒烟命令及结果见交付说明。

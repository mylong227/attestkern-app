# web core/api 注释错位修复报告（模块 10 续）

日期：2026-12-17
触发：`WEB-API-FEATURES-DEEP-REVIEW-2026-12-17.md` 第五节「系统性发现：W4 迁移遗留注释错位」。
范围：`web/src/core/api` 16 个 `*Api.ts`（纯注释，零运行行为变更）。

---

## 一、问题定性

W4 域拆分（2026-11-21）把方法从原 `ApiClient` 搬到 `core/api/<域>Api.ts` 时，**注释块未随方法同步搬移**，形成两类遗留：

1. **文件末尾孤立 JSDoc**（12 处）：JSDoc 后直到 `}` 无方法体，描述的是"下一个本应存在的方法"（其实已搬到别的域文件）。
2. **方法与注释语义错配**（约 10 处）：注释来自另一个方法的块，贴在语义完全无关的方法上（如 "daemon 运行态" 贴在 `addWorkspace`）。

影响：typecheck / 契约门禁全过、运行行为正确；仅误导维护者按注释理解方法用途。定性 Info（纯文档）。

## 二、修复策略：归位而非删除

梳理出错位链后，将每条注释**归位到语义真正匹配的方法**，仅对无归属的孤立块直接删除——比"一律删除"保留更多原始信息。

| 注释内容 | 原位置（错） | 归位目标（对） |
|---|---|---|
| 编队快照（子代理车道） | ConfigApi 末尾孤立 | `FleetApi.fleetList`（此前无注释） |
| 一条查询同时搜工作区文件与历史会话 | ControlApi 末尾孤立 | `ConfigApi.searchAll`（原错配"工作区列表"） |
| 厂商连通探测 /models | ObservabilityApi.daemonStatus（错配） | `ConfigApi.probeModels`（原错配"Token 消耗统计"） |
| 工作区列表（当前+已添加） | ConfigApi.searchAll（错配） | `WorkspaceApi.listWorkspaces`（此前无注释） |
| Token 消耗统计 | ConfigApi.probeModels（错配） | `ObservabilityApi.usageStats`（此前无注释） |
| 上下文工作室快照 | FleetApi 末尾孤立 | `ContextApi.contextStudio`（原错配"治理台台账"） |
| 上下文容量报告 | GraphApi 末尾孤立 | `ContextApi.contextUsage`（此前无注释） |
| 治理台台账（F2） | ContextApi.contextStudio（错配） | `GovernanceApi.governanceHistory`（此前无注释） |
| 今日余额 × 各模型配额 | GovernanceApi 末尾孤立 | `ObservabilityApi.quotaGet`（原错配"全部会话存档列表"） |
| daemon 运行态 | WorkspaceApi.addWorkspace（错配） | `ObservabilityApi.daemonStatus`（原错配"厂商连通探测"） |
| 只读 trace 自省 | VaultApi 末尾孤立 | `ObservabilityApi.traceRead`（原错配"保险库凭据名列表"） |
| 保险库凭据名列表 | ObservabilityApi.traceRead（错配） | `VaultApi.vaultList`（此前无注释） |
| 全部会话存档列表 | ObservabilityApi.quotaGet（错配） | `SessionsApi.listSessions`（此前无注释） |
| 归入指定项目 | WorkspaceApi.listFs（错配） | `SessionsApi.setSessionWorkspace`（原错配"工作区变更记录"） |
| 工作区变更记录（git 式） | SessionsApi.setSessionWorkspace（错配） | `ReviewApi.listChanges`（此前无注释） |
| 列出某会话的全部检查点 | ControlApi.approvalTiers（错配） | `SessionsApi.listCheckpoints`（此前无注释） |
| stage 整个文件（git add） | SessionsApi 末尾孤立 | `ReviewApi.stageFile`（原错配"添加项目文件夹"） |
| 添加项目文件夹 | ReviewApi.stageFile（错配） | `WorkspaceApi.addWorkspace`（原错配"daemon 运行态"） |
| 凭证回合列表（按 user 切分） | ContextApi 末尾孤立 | `ProofApi.proofTurns`（此前无注释） |
| 决策账本会话视图 | ProofApi 末尾孤立 | `DecisionApi.decisionSession`（此前无注释） |
| 读当前会话的模式 | ObservabilityApi 末尾孤立 | `ThreadsApi.modesGet`（此前无注释） |
| 审批档位表 | ThreadsApi 末尾孤立 | `ControlApi.approvalTiers`（原错配"列出检查点"） |
| 自动化任务列表 | SkillsApi 末尾孤立 | `AutomationsApi.listAutomations`（此前无注释） |

同时为原本无任何注释的方法补`@param/@returns`（沿用原块中的标签），并清理 6 处悬空的 `// ---- 分节 ----` 标记（ConfigApi/GraphApi/SessionsApi/WorkspaceApi/ReviewApi 等末尾分节已无对应方法）。

## 三、验证收据

- `node` 脚本扫描 `web/src/core/api/*.ts`：末尾孤立 JSDoc **0 处**（`scan done`，无 ORPHAN 输出）。
- `git diff -- web/src/core/api/` 过滤掉 `+/-` 注释行与空行后**无任何输出** ⇒ 116 行改动全部为注释/空行，**零代码逻辑变更**。
- `npm run typecheck:web` ✅（tsc -p web/tsconfig.json --noEmit，0 error）。
- `npm run contracts:check` ✅（143 方法入参映射 / 12 枚举引用一致）。
- 改动统计：16 文件，+50 / -66（注释归位与孤立块清理所致的净减少）。

## 四、未改动项（确认为非缺陷，见深挖报告第六节）

- `TaskCenterController.plannedTasks` 的 `JSON.parse` 无 try-catch：输入恒为内部控制器的 `JSON.stringify` 产物，非缺陷。
- `ImpactReportDetail` 的 `reasons` 未随报告切换重置：父组件 `key={report.id}` 已强制重挂载，非缺陷。
- `DeliveryApi.notify` 信任 SSE 事件的 `repo`：可信本地通道，非缺陷。

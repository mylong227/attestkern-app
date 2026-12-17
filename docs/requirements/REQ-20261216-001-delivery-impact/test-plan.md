# REQ-20261216-001 测试与回归

| 用例 | 文件 | 覆盖 |
|---|---|---|
| 变更分类/风险/幂等/工作区只读 | `tests/ImpactAnalyzer.test.ts` | 文件分类、风险等级、requestId 与语义去重、无工作区改动、公开 RPC/大改动/未提交改动、非祖先 partial、依赖源缺失/损坏告警 |
| 契约高风险与过期 | `tests/ImpactAnalyzer.test.ts` | `contract-change` finding、HEAD 移动后 `head-moved`、仓库缺失 `repository-missing` |
| 跨应用风险 | `tests/ImpactAnalyzer.test.ts` | 跨 ≥2 应用根为 medium、单一文档为 low |
| 敏感路径与非法 ref | `tests/ImpactAnalyzer.test.ts` | 敏感路径 finding 不含正文、非法 ref 拒绝、入参/绑定先于幂等重放校验、非 ASCII/空白/重命名路径 |
| 错误脱敏 | `tests/ImpactAnalyzer.test.ts` | 错误文本中凭据/Bearer 被打码 |
| 报告损坏与列表告警 | `tests/ImpactAnalyzer.test.ts` | fail-closed 保留原字节、结构/哈希/索引不一致 fail-closed、`corrupt-report` 告警、limit 边界 |
| 豁免重复与哈希校验 | `tests/ImpactAnalyzer.test.ts` | 哈希不匹配拒绝、重复豁免幂等 |
| 协作只读读取与依赖传播 | `tests/ImpactDependency.test.ts` | 只读读取不在源目录产生 wal/shm、缺失/损坏区分、上游改动传播下游且只保留命中路径、禁用仓库忽略、跨仓库 finding |
| 交付任务匹配 | `tests/ImpactDependency.test.ts` | `outputs` 路径重叠与 `artifact`/候选提交范围命中；同一 artifact / 候选提交在同一次分析内只查询一次，缓存不跨 analyze 调用 |
| 锁竞争等待与超时提示 | `tests/ImpactAnalyzer.test.ts` | 持续占用时异步等待至释放后写入成功；超过 `impactLockWaitMs` 显式报占用可重试，不静默丢写 |
| 契约生成物漂移 | `tests/ContractsParity.test.ts` | `GenerateRpcClient.ts --check` 校验生成物且不写盘；`npm run contracts:generate` 三步链路与 `contracts:check` |
| 控制器迟到响应/卸载隔离 | `web/test/ImpactController.test.ts` | 选择 A/B 过期响应不覆盖、卸载丢弃、分析入参 trim、刷新不复用旧列表、选择切换清理 busy、豁免失败保留现场 |
| 面板渲染与豁免按钮状态 | `web/test/ImpactTab.test.tsx` | jsdom 渲染风险/发现项/豁免详情/按钮禁用态、空/错误态、告警本地化与入参 trim |
| 契约/模块/状态/词表/文案门禁 | 既有 parity 与 coverage 测试 | 143 方法、23 面板、新值表与词条 |

验证命令：`npm run contracts:generate` / `npm run contracts:check`、`npm run typecheck`、定向 `npx vitest run ... --project fast` 与 `--project delivery` 失败文件复跑、`npm run docs:check`、`npm run kernel:check`、`npm run check:exports`、`npm run build`、`npm run build:web`、`npm run smoke`、`npm run desktop:build`、`npm run desktop:test`。本轮实际结果与未执行边界见实现记录的验证节。

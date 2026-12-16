# REQ-20261216-001 测试与回归

| 用例 | 文件 | 覆盖 |
|---|---|---|
| 变更分类/风险/幂等/工作区只读 | `tests/ImpactAnalyzer.test.ts` | 文件分类、风险等级、requestId 与语义去重、无工作区改动 |
| 契约高风险与过期 | `tests/ImpactAnalyzer.test.ts` | `contract-change` finding、HEAD 移动后 `head-moved`、仓库缺失 `repository-missing` |
| 跨应用风险 | `tests/ImpactAnalyzer.test.ts` | 跨 ≥2 应用根为 medium、单一文档为 low |
| 敏感路径与非法 ref | `tests/ImpactAnalyzer.test.ts` | 敏感路径 finding 不含正文、非法 ref 拒绝 |
| 错误脱敏 | `tests/ImpactAnalyzer.test.ts` | 错误文本中凭据/Bearer 被打码 |
| 报告损坏与列表告警 | `tests/ImpactAnalyzer.test.ts` | fail-closed 保留原字节、损坏索引 fail-closed、`corrupt-report` 告警 |
| 豁免重复与哈希校验 | `tests/ImpactAnalyzer.test.ts` | 哈希不匹配拒绝、重复豁免幂等 |
| 协作只读读取与依赖传播 | `tests/ImpactDependency.test.ts` | 只读 sqlite 不写数据、上游改动传播下游、跨仓库 finding |
| 交付任务匹配 | `tests/ImpactDependency.test.ts` | `outputs` 路径重叠与 `artifact`/候选提交范围命中 |
| 控制器迟到响应/卸载隔离 | `web/test/ImpactController.test.ts` | 选择 A/B 过期响应不覆盖、卸载丢弃、分析入参、豁免失败保留现场 |
| 面板渲染与豁免按钮状态 | `web/test/ImpactTab.test.tsx` | jsdom 渲染风险/发现项/按钮禁用态 |
| 契约/模块/状态/词表/文案门禁 | 既有 parity 与 coverage 测试 | 143 方法、23 面板、新值表与词条 |

验证命令：`npm run typecheck`、定向 `npx vitest run ... --project fast`、`npm run docs:check`、`npm run kernel:check`、`npm run check:exports`、`npm run build`、`npm run build:web`、`npm run smoke`。

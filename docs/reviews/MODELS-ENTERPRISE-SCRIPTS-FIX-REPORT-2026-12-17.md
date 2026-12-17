# models / enterprise / scripts 文档级遗留修复报告（模块 11 续）

日期：2026-12-17
触发：`MODELS-ENTERPRISE-SCRIPTS-DEEP-REVIEW-2026-12-17.md` + models 子代理逐行审查。
范围：5 个文件，8 行新增 / 20 行删除，**全部为注释与空行，零代码逻辑变更**。

---

## 一、修复清单（6 处，均 Info 纯文档）

| # | 文件:行 | 问题 | 修复 |
|---|---|---|---|
| 1 | `src/apps/enterprise/OidcClient.ts:539` | `authenticate()` 的 JSDoc 被 `subjectAllowed()` 的注释与声明插入隔开，导致 `authenticate()` 本体无注释、注释块错位贴在 `subjectAllowed()` 前 | 把 authenticate 的 JSDoc 移到其方法声明正上方 |
| 2 | `src/host/contracts/ports/enterprise/OidcFlow.ts:54` | 孤立残留注释 `/** discovery / 授权 URL / 换码共用的请求参数… */`，其后无对应声明，与下一方法 JSDoc 相邻 | 删除孤立注释 |
| 3 | `scripts/BuildDist.ts:114` | 分节注释称"失败回滚后退化为覆盖同步"，但实际代码（137-146 行）已改为"不退化、失败即退出"，与文件头 23-24 行一致 | 改为"原子换名；失败即回滚并退出，不退化覆盖" |
| 4 | `web/src/ui/models/SettingsModel.ts:124` | 注释称 `EMPTY_SNAPSHOT` 常量"即为此保留"，但该常量不在本类、已移至视图层 `UseSettingsSurfaceModel.ts`，表述误导 | 改述为指向视图侧 `UseSettingsSurfaceModel.ts` 的同名稳定空快照 |
| 5 | `web/src/ui/models/settings/SettingsTypes.ts:32` | W2 拆分遗留的"分栏清单"孤立 JSDoc（内容已迁至 `SettingsTabs.ts`），未闭合就被下一行 `/** 字段类型。 */` 的 `*/` 吞并，两段注释粘连成一块 | 删除 32-37 行孤立注释头 |
| 6 | `web/src/ui/models/settings/SettingsTypes.ts:132` | 同类遗留"设置表单全部字段"孤立 JSDoc（内容已迁至 `SettingsFields.ts`），与 `CATALOG_KEYS` 的 JSDoc 粘连 | 删除 132-135 行孤立注释头 |

## 二、修复原则

与上一轮 web core/api 注释归位一致：**尽量归位（#1/#3/#4），无归属则删除（#2/#5/#6）**，不触碰任何运行时代码。删除前均 grep 确认原内容已在目标文件存在（"分栏清单"在 `SettingsTabs.ts`、"全部字段"在 `SettingsFields.ts`、`EMPTY_SNAPSHOT` 在 `UseSettingsSurfaceModel.ts`），避免误删有用文档。

## 三、验证收据

- `git diff -- <5 文件>` 过滤掉 `+/-` 注释行与空行后**无任何输出** ⇒ 28 行改动全部为注释/空行，**零代码逻辑变更**。
- `npm run typecheck`（五段：main/web/desktop/scripts/tests）✅ 全过。
- `npm run typecheck:web` ✅（0 error）。
- `npm run contracts:check` ✅（143 方法入参映射 / 12 枚举引用一致）。
- `npx vitest run tests/LaunchReadiness.test.ts tests/DevAddressContract.test.ts` ✅（2 文件 / 7 测试全过）。
- 精确状态机扫描 OidcFlow 残留孤立 JSDoc 已清零。

## 四、确认为非缺陷、未改动

- 三处低风险疑点（ContextForecast 空轮估值偏差有兜底 / SkillDiff LCS 依赖外部正文预算 / LocalDevUrls limit=0 默认不触发）——均有兜底或外部约束，非缺陷。
- 文件头大 JSDoc 后接正常注释声明（IdTokenVerifier/TuiTaskRunner 等）属合法文档布局，非错位。
- `scripts/*` 头注释里的 `/**`/`*/` 字面量引用（状态机初扫的 8 处"粘连"）经人工复核均为注释文字，非真实粘连；typecheck 全过佐证无语法问题。

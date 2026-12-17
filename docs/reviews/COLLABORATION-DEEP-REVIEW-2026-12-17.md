# Collaboration 模块专项深度 Review

- 日期：2026-12-17
- 范围：`collaboration` 全域（服务端域 / 前端 feature / 契约 / 测试）
- 方法：逐行精读（非抽样），共 60+ 文件；可疑点交叉引用核实
- 用户诉求：「collaboration 模块再逐行深挖一遍」→ 扩展为「每个模块深度 review」的本模块首发

---

## 一、覆盖清单

### 服务端 `src/apps/server/services/collaboration/`（20 文件 / 2089 行，全部逐行）
`Execution`(378) · `StateValidator`(171) · `PullRequests`(168) · `Budget`(167) · `Service`(154) · `SecretVault`(145) · `Access`(139) · `Webhooks`(138) · `Plans`(105) · `Organizations`(93) · `Repositories`(72) · `TeamGateway`(72) · `Store`(59) · `Repairs`(46) · `MeteredDeliveryModel`(33) · `PathPolicy`(32) · `References`(31) · `GitHubPushCredential`(30) · `GitHubDeliveryClient`(29) · `Input`(28)

### 前端 `web/src/ui/features/collaboration/`（16 文件 / 3544 行，全部逐行）
`Forms`(955) · `Workspace`(739) · `Settings`(374) · `CollabRepositories`(356) · `CollabFormKit`(285) · `CollabOverview`(201) · `CollabInspector`(157) · `Controller`(146) · `CollabPrimitives`(108) · `CollabHeader`(64) · `CollabStatus`(45) · `CollabLabels`(44) · `TeamDeliveryPortal`(30) · `Transport`(14) · `ViewState`(14) · `TaskDraft`(12)

### 契约与测试
- 契约 DTO 18 文件（270 行）+ 运行时转发层 17 文件
- 测试 5 份：`CollaborativeDelivery`(301) · `CollaborationGovernance`(141) · `CollaborationRemote`(109) · `CollaborationController`(34) · `GithubPushCredential`(15)

---

## 二、总体结论

**未发现 P0 / P1 / P2 级缺陷。** 这是全仓工程质量最高的模块之一：从协议边界输入校验、SQLite 事务串行化、多级独立账本、执行权限看门狗、到前端代际隔离，每一层都做了 fail-closed 设计，且注释如实标注安全边界（不夸大）。

---

## 三、发现分级

| 级别 | 项 | 位置 | 结论 |
|---|---|---|---|
| — | accept 并发竞态（疑点） | `Execution.accept():92-107` | **非缺陷**。经核实受三重保护：① `store.change` 的 `BEGIN IMMEDIATE` 事务串行化；② `DeliveryProject.operation()` 的 `operations` Set 串行化（`DeliveryProject.ts:236-241`）；③ 终态 `store.change` 内 snapshot 二次校验（:104）。并发 accept 最终只有一个能通过。 |
| — | 前端 21 处非空断言 | `CollaborationWorkspace.tsx` | **非缺陷**。全部在 `snapshot !== null` 守卫分支内（`data!` / `snapshot!`），属 TS 可选链窄化冗余。 |
| Info | 权限看门狗频率不一致 | `Execution.launch():187-190` vs `diagnose():117-133` | `diagnose()` 特意用指数退避（200ms→5s）并注释「每 200ms 全量读一次台账会把 CPU 打满」；而 `launch()` 仍固定 200ms 全量 `access.assert`。执行期为快速撤权可能有意为之，但两处策略不一致，值得统一评估。 |
| Info | `refreshedAt` Map 无界 | `Execution.ts:34` | 键为 order id（有界），archive 后不再 refresh，可忽略。 |
| Info | `CollaborationCharge.ts` 无运行时转发层 | `src/types/delivery/` | 契约层有该文件但转发层缺失；因无代码从该路径 import 且 typecheck 通过，不构成缺陷。 |

---

## 四、逐行确认的设计亮点

### 执行引擎（`CollaborationExecution`）
- **三阶段 accept**：先对全部候选 prepare project → 再对全部候选 validate → 最后逐个 accept → 终态 `store.change` 再次校验 snapshot。避免「第 2 个仓校验失败时第 1 个仓已不可变 accepted」的语义分裂（:89-107）。
- **权限双重看门狗**：`launch()` 200ms 轮询 + `diagnose()` 指数退避（最迟 5s 内撤权生效），撤权时 abort + stopChildren（:116-133, :187-190）。
- **fail-closed 错误处理**：执行失败时保留工作区与未结算费用，不伪造成功终态（:191-196 注释明确）。
- **只读快照边界**：Git/sqlite/orders 全部只读，报告哈希校验+索引回滚+有界锁等待（经 impact 域联动确认）。
- **诊断注入防御**：模型输出作为「不可信数据」注入 prompt，路径白名单拒绝绝对/穿越路径，证据截断 16000 字符（:135-146）。

### 账本（`CollaborationBudget` + `StateValidator`）
- 四级账户（组织/项目/订单/任务）独立额度，预留→结算→对账闭环，`settle()` 幂等且差额流水可审计。
- `StateValidator` 逆向重算：按 charge 状态聚合 reserved/spent，与账户余额逐笔核对（:89-106），账本损坏 fail-closed 且不改原始字节（测试 `Governance` / `CollaborativeDelivery` 覆盖）。
- 货币/时区在有账后锁定，价格版本唯一性校验，strict 模式拒绝非 bounded 能力。

### 鉴权与租户（`Access` / `Organizations` / `PathPolicy`）
- 令牌常量时间比较（`timingSafeEqual`），成员身份独立于 legacy serve token。
- 角色能力表 `granted()`：owner=`*`，admin/developer/reviewer/observer/budget 分权；邀请角色用显式 `INVITABLE_ROLES` 白名单（防新增角色误授 owner）。
- 目录权限 normalize 拒绝绝对/盘符/穿越/`.git`，glob 转义防正则注入。

### Webhook（`CollaborationWebhooks`）
- HMAC-SHA256 常量时间校验 + delivery id 幂等去重（operations 台账）。
- **事件仅作证据不作权威**：APPROVED 降级为 pending（留给主动 sync 权威拉取），CHANGES_REQUESTED 保守采纳；自动返修必须原交付授权该来源（:84-99, :126）。
- 密钥 AES-256-GCM 加密落盘、密钥/数据分离、原子替换；注释如实说明「非 DPAPI/Keychain 级机器绑定」。

### GitHub 集成（`PullRequests` / `GitHubDeliveryClient` / `GitHubPushCredential`）
- push/create/merge 分步显式授权；远程分支/目标分支/commit 三重校验防覆盖人工提交；PR 正文人工部分保留、机器部分用标记包裹替换。
- HTTP 层 `/repos/` 前缀白名单 + `redirect:'error'`（防 SSRF）+ 响应体 4MB 上限 + token 不入错误体。
- push token 走 askpass 环境变量，不进 argv、不落盘，临时目录用后即焚。

### 前端
- **代际隔离**：`current(generation)` 保证卸载/切换后的迟到响应不回填（Controller.ts:25-29, :143）。
- **版本单调**：轮询仅在 `version >= 当前` 时 patch，避免旧快照覆盖新状态（:27, :75）。
- **草稿保护**：轮询/快照刷新不覆盖未提交表单；提交携带「编辑开始时的版本」（测试 `Controller.test.ts` 覆盖）。
- **权限注入**：所有 `can(action)` 由 `snapshot.actions` 派生，展示层不含权限判断；敏感操作（停用仓库/删组织/合并）二次确认或 danger 样式。
- **可访问性**：WCAG 1.4.11 控件边界色、Esc 捕获阶段拦截只关本弹窗、打开后焦点交首字段。

---

## 五、测试覆盖收据

5 份测试覆盖：账本原子性/幂等/版本冲突、跨项目额度共享、模型失败保留资金+重启恢复、撤权中断执行、计划环检测/跨仓库约束、developer 注入检查拦截、损坏账本 fail-closed、损坏 SQLite 字节保留、网关拒绝 owner RPC/跨源/撤销令牌、GitHub token 隔离、双真实 Git 仓库全链路、自动返修复用工作区、目录越权阻断、webhook 签名/去重/陈旧 commit、PR 创建/合并响应丢失的对账。

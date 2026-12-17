# REQ-20261216-001 交付影响分析台需求规格

## 目标

为「任务交付中心 / 多仓库协作交付」增加只读的**交付影响分析**能力：给定提交范围，输出变更文件分类、契约/RPC/敏感路径风险、大改动告警、同仓库交付任务与跨仓库协作依赖影响，并生成不可变报告与可追溯豁免记录。分析不写用户工作区、不触发任务或 PR 操作、不读取文件正文。

## 范围

- 新增 RPC 域 `impact`：`impact.analyze` / `impact.get` / `impact.list` / `impact.dismiss`（4 方法，总数 143，域模块 23）。
- 报告持久化到 `ATTESTKERN_HOME/impact/<projectKey>/`：不可变报告、请求幂等索引、追加式豁免记录。
- 前端工作台新增「影响」面板，注册到面板/控制台/渲染器表，提供发起分析、报告列表、详情、告警/过期标记和豁免表单。
- 不纳入云端沙箱、自动合并、自动返修、PR 网络同步或跨机器分析。

## 需求条目

| 编号 | 需求 |
|---|---|
| IMP-01 | `impact.analyze` 接受 `base`（必填）与 `head`（缺省 HEAD），仅接受 40–64 位提交哈希或 `HEAD`；非法提交拒绝且不生成报告。 |
| IMP-02 | 分析只经当前工作区 `DeliveryGit.root()` 解析仓库根；传入不匹配的 `repo` 拒绝。 |
| IMP-03 | 分析只读：仅运行 `git rev-parse` / `diff --name-status --find-renames -z` / `status --porcelain` / `cat-file -t` / `merge-base --is-ancestor`，并禁用 Git 可选锁（`GIT_OPTIONAL_LOCKS=0`）；不写 index、不 checkout、不修改工作区。 |
| IMP-04 | 文件按固定优先级归类：契约、RPC/传输、桌面壳、前端、服务端、测试、文档、配置、其它。 |
| IMP-05 | 契约核心文件、RPC 传输面、敏感路径（`.env*`/凭据/密钥文件）、大范围改动（≥阈值）产生发现项；风险等级按单调规则汇总（high > medium > low）。生产代码/配置/API 或跨 ≥2 个应用根（`src/apps/<app>`、`web`、`desktop`、`src`、`packages`、`docs`、`tests`、`scripts`）的改动为 medium，其余 low。 |
| IMP-06 | 同仓库交付任务匹配同时支持：`outputs` 与变更路径重叠，或任务尝试 `artifact` / 订单候选 `commit` 落在 `base..head` 提交范围内；进入受影响对象并标记匹配方式（`changed-file` / `commit-range`）。 |
| IMP-07 | 跨仓库协作订单按当前仓库路径匹配协作仓库，任务合同文本匹配变更路径，沿依赖边（commit/contract/order）向下游传播；不执行 merge、不联网刷新；仓库未登记时告警 `missing-repository`。 |
| IMP-08 | 报告不可变（`wx` 独占写入 + `contentHash` 校验）；`requestId` 重放与相同语义快照（repo+base+head+orderId+planVersion+policyVersion）返回既有报告并标记 `deduplicated`；索引指向已损坏报告时 fail-closed 报错。 |
| IMP-09 | 报告读取时动态计算过期：仓库缺失、绑定订单缺失、订单计划版本变化、HEAD 移动分别标记对应原因，不改写报告。 |
| IMP-10 | 损坏/未知 schema/校验失败的报告：`get` fail-closed 报错并保留原字节；`list` 跳过并返回 `corrupt-report` 告警。 |
| IMP-11 | 豁免记录追加式存储；校验 `reportHash` 与 finding 存在；同一 finding 重复豁免返回既有记录。 |
| IMP-12 | 可调参数（最大变更文件数、大改动阈值、列表默认/最大条数、最大受影响对象数）集中来自 `app.json` 的 `server` 段；超限时显式失败不落报告。 |
| IMP-13 | 若传入 `orderId`，该订单须属于当前仓库/项目；属于其他项目的订单拒绝，找不到时记录 `missing-order` 告警；`planVersion` 不匹配时拒绝。 |
| IMP-14 | 报告列表按 `createdAt` 倒序并按 `limit` 截断（默认与上限来自配置）；摘要含 `stale`/`staleReason`。 |
| IMP-15 | 前端「影响」面板空/加载/错误/过期/发现项/豁免状态齐全；请求按代际与选择隔离，项目切换或卸载后迟到响应不得覆盖当前状态；豁免必须非空原因且失败保留当前视图。 |
| IMP-16 | 前端生成 `requestId` 使用兼容远程认证工作台的随机源（`getRandomValues`），默认输入不提供后端会拒绝的非法引用格式。 |
| SEC-01 | 报告只保存路径与结构化元数据，不写入文件正文或凭据；服务边界错误文本经 `SecretRedactor.redactText` 脱敏；文案走 `AppText.t()` / `t()` 且 en 词表覆盖。 |
| SEC-02 | 仓库根与 `repo` 核对、报告标识格式校验、finding 存在性校验、哈希校验全部 fail-closed。 |
| SEC-03 | 协作/交付只读读取不创建、不恢复、不改写工作区、索引、交付状态、协作 sqlite 或触发网络。 |
| SEC-04 | 报告读取/列表仅经项目目录与受校验 id，不允许路径穿越或覆盖既有报告文件。 |
| COMP-01 | 既有交付/协作行为、RPC 既有方法名与权限守卫保持不变；新域以独立 `impact` 模块注册，不改旧域契约。 |
| COMP-02 | 不要求已有 `orders.json`、`collaboration.sqlite` 或旧交付记录迁移；缺失/损坏依赖源不影响基础 Git 影响分析并给出告警。 |
| P-01 | 契约单源：新方法名使用 `RPC.impact.*` 常量，参数 schema 由生成器产出；状态/词表加入 contracts 值表并由 parity 门禁覆盖。 |

## 分析规则

1. Git：解析 `base`/`head` 为提交哈希，检查祖先关系；非祖先时仍生成报告但 `status = partial` 并附 `non-ancestor` 告警；工作区脏时附 `uncommitted-changes`；差异以 `-z` 取名字/状态/重命名旧路径（保留非 ASCII 与空白路径，不读取正文）。
2. 分类优先级：契约（`packages/contracts/**`）→ API/传输（`src/apps/server/modules|transport`、`ServerModule.ts`）→ 桌面（`desktop/**`）→ 前端（`web/**` 除 `web/test/**`）→ 服务端（`src/**`）→ 测试（`tests/`、`web/test/`、`*.test.*`/`*.spec.*`）→ 文档（`docs/`、`*.md`）→ 配置（`package.json`、锁文件、`tsconfig*.json`、`vite/vitest.config`、`contracts/src/config/app.json`）→ 其它。
3. 发现项：契约核心文件（`contracts` 已知清单 + 非 `index.ts` 的 `contracts/src/*.ts`）→ `contract-change` high；API 传输面 → `public-rpc-change` high；敏感路径 → `sensitive-path` high；大改动（`≥ impactLargeChangeThreshold`）→ `large-change` medium；跨仓库依赖 → `cross-repo-dependency` high。
4. 风险汇总：存在 high 发现项 → high；否则存在 medium 发现项/生产分类/配置/API/跨 ≥2 应用根 → medium；其余 low。
5. 同仓库交付：`outputs` 路径重叠（`changed-file`），或任务 `attempts[].artifact` / 订单 `candidate.commit` 位于 `base..head`（`commit-range`，附命中 `commit`）。只读读取 `orders.json`，严格解析，缺失/损坏分别返回 `missing`/`corrupt` 并记 `missing-delivery`/`corrupt-delivery` 告警。
6. 跨仓库协作：将 `collaboration.sqlite` 及其 WAL 复制到临时目录后只读打开（源目录不创建 `-wal/-shm` 等文件），按当前平台路径语义匹配启用的协作仓库；任务 `contract` 中反引号路径（无路径时用整段文本）与变更路径重叠则命中并只记录实际命中路径，沿任务 `dependencies` 向下游传播并继承上游命中路径；命中对象标记 `upstream-dependency` 与依赖边类型。源缺失/损坏记 `missing-collaboration`/`corrupt-collaboration` 告警且不阻断 Git 分析。
7. 过期（读取时动态）：仓库 `.git` 不存在 → `repository-missing`；绑定订单不存在 → `order-missing`；计划版本不同 → `order-changed`；当前 HEAD 与报告 `head` 不同 → `head-moved`（按此优先级返回首个原因）。
8. 存储：`reports/<id>.json` 以 `wx` 写入并 `fsync`，报告结构、词表取值、id 与 `contentHash` 全部校验；`requests.jsonl` 记录 `requestId`/`semanticKey`/`impactId`，写入/去重与索引追加在同一文件锁临界区且索引失败回滚报告文件，索引损坏或指向不一致记录 fail-closed；`dismissals.jsonl` 追加豁免记录（同报告同 finding 幂等）；写入/损坏保持原文件字节。临界区写锁竞争时在 `impactLockWaitMs` 内有界异步等待（不阻塞事件循环），超时仍显式失败并提示稍后重试。
9. 限制：变更文件数 > `impactMaxChangedFiles`、受影响对象数 > `impactMaxAffected`、列表 `limit` 超出 `1..impactListMaxLimit` 显式失败且不落报告；同一次分析内 `attempts[].artifact` / `candidate.commit` 的范围判定按 commit 去重复用（缓存不跨 analyze 调用保留），同一产物/候选提交只查询一次；分析入参（含 `repo`/`base`/`head`/`orderId`/`planVersion`）与当前项目绑定全部校验通过后，才允许命中既有 requestId 幂等返回。

## 数据与契约

- 词表/状态：`IMPACT_CATEGORY`、`IMPACT_FILE_CHANGE`、`IMPACT_FINDING_CODE`、`IMPACT_WARNING_CODE`（含 `missing-delivery`/`corrupt-delivery`/`missing-collaboration`/`corrupt-collaboration`）、`IMPACT_STALE_REASON`、`IMPACT_AFFECTED_SOURCE`、`IMPACT_AFFECTED_MATCH`（含 `commit-range`）、`IMPACT_REPORT_STATUS`（`complete`/`partial`）。
- 报告 DTO：`ImpactReport`（`schema:1`、`id`、`repo`、`base`、`head`、`orderId?`、`planVersion?`、`policyVersion`、`requestId`、`status`、`riskLevel`、`createdAt`、`durationMs`、`summary`、`files`、`findings`、`affected`、`warnings`、`contentHash`）。
- 接口：`impact.analyze { repo?, requestId, base, head?, orderId?, planVersion? } → { report, deduplicated }`；`impact.get { repo?, id } → { report, stale, staleReason?, currentHead?, dismissals }`；`impact.list { repo?, limit? } → { reports, warnings }`；`impact.dismiss { repo?, id, findingId, reason, reportHash } → { dismissal, dismissals }`。

## 验收

1. 真实临时 Git 仓库：分类、风险、契约/敏感路径发现项、无工作区改动、非法 ref 拒绝、幂等与语义去重、跨应用风险、仓库缺失 stale、错误脱敏。
2. 协作双仓库夹具：上游仓库改动命中下游任务并生成跨仓库 finding，读取协作 sqlite 不修改数据/文件；交付任务 `outputs` 与提交范围命中均可匹配。
3. 报告不可变、损坏 fail-closed 与列表告警、豁免追加与哈希校验、损坏报告索引 fail-closed。
4. 前端控制器迟到响应隔离、卸载丢弃、列表刷新不复用旧请求、选择切换（含豁免进行中）清理 busy 且不覆盖当前视图；面板在 jsdom 下渲染空/加载/错误/过期/告警本地化/依赖类型/豁免详情与按钮状态。
5. 文档计数与契约/状态/词表/文案门禁通过。

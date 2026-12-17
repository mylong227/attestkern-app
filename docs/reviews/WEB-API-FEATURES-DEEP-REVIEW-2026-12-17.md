# web core/api + features 逐行深度 review（模块 10）

日期：2026-12-17
范围：`web/src/core/api` 23 文件 / 1307 行 + `web/src/ui/features` 42 文件 / 4733 行（共 **65 文件 / 6040 行**，逐行精读无跳读）
额外精读：`web/src/core/ApiClient.ts`（300 行，传输本体 + 域组合根，是 core/api 的核心依赖）
交叉验证：`RpcTransport` 类型收口、契约层 RPC 常量（136 个被覆盖）、collaboration 子域（模块 1 已深挖，本轮复核无变化）、XSS 面扫描、副作用清理、web typecheck 门禁
HEAD：`2e5f486`（工作树仅含历轮修复项，本模块为纯 review，未改动任何源码）

---

## 一、结论

**未发现 P0/P1/P2 缺陷。**

前端 API 层与 feature 层的工程纪律与后端对齐：传输错误分类有归因、写操作普遍带 `confirm`/`requestId` 二次校验、控制器代际隔离严密、渲染全程无 innerHTML（零 XSS 面）、副作用全部有清理。发现 1 类系统性问题（W4 迁移遗留注释错位，12+ 文件）与 3 条 Info，均为非缺陷。

| 类别 | 数量 | 定性 |
|---|---|---|
| P0/P1/P2 | 0 | — |
| 系统性注释错位 | 12 文件末尾孤立 JSDoc + 多处方法注释错配 | Info（纯文档，误导维护者但不影响运行） |
| 其它 Info | 3 | 非缺陷 |

---

## 二、传输本体（ApiClient.ts，逐行精读要点）

- **`rpc()` 错误分类有序且保归因**：fetch 自身失败 → `network`（不再误导成"检查 API Key"）；响应先判"JSON-RPC error **对象**"（防 HTTP 500 兜底体 `{"error":"internal"}` 的字符串 error 被误读为协议错误，这是历史 bug 的修复）；再判 `res.ok === false`（401 单列 + 全局 notifier，其余 http-status）；最后 `data === undefined` → `bad-json`。顺序为"协议层 → 传输层"，逐级报真实原因。
- **401 全局通知**：缺省派发 `attestkern:auth-required` DOM 事件（供 App 挂授权横幅），经 `setAuthNotifier` 注入替换（非浏览器宿主 / 测试），core 不直接依赖 window。EventSource 不暴露状态码，故 401 提示只能由 RPC 路径触发——注释诚实说明这一限制。
- **鉴权头**：`buildHeaders()` 从 `authToken.resolve()` 取令牌，非空才附 `Authorization: Bearer`，使服务端令牌门禁开启后前端仍可通信。
- **`getPreviewPort()`**：解析 `/healthz` 的可选 `previewPort`，严格校验 `Number.isInteger && >0 && <=65535`，非法返回 null（而非把坏值传给 iframe）。端口是"绑定主端口后启动"的运行时事实，走探针而非新增 RPC（避免改协议面）——理由写在注释里。
- **`fetchMetrics()`**：Prometheus 文本轻量解析，`lastIndexOf(' ')` 取数值、`Number.isFinite` 过滤、跳过 `#` 注释行；label 正则 `key + '="([^"]*)"'` 的 key 为硬编码 `type`，无注入面。

## 三、core/api 23 域门面（逐文件精读要点）

- **统一形态**：每个 `*Api` 类持 `ApiTransport`（泛型箭头绑定 `this.rpc`），`this.rpc(RPC.x.y, params)` 字面量形态保留（`apiClientParity` 判据按字面量提取）。入参受 `RpcParamsOf` 按方法约束（传错字段名/类型 tsc 红），返回值由域方法泛型标注，`Promise<unknown>` 逐域清零。
- **写操作二次校验**：`DecisionApi.decisionExport/decisionConfigure`、`ContextApi.contextCompact`、`FleetApi.fleetApplyPatch` 均带 `confirm: true`（与服务端 confirm 闸门对齐）；`ImpactApi` 全方法用 `RpcParamsOf[typeof RPC.impact.*]` 精确约束；`DeliveryApi` 的 plan/accept/resolveFinding 等把 repo/id/version 显式入参。
- **结果强校验**：`ThreadsApi.runTurn()` 对返回做 5 项检查（undefined/null/非对象/`ok:false`/threadId 非字符串或空），防 `{ok:false,error}` 被当成功结果返回——这是前端少见的"不轻信 RPC 返回"的防御。
- **诚实口径**：`ConfigApi.modelAdapters` 注释"只回布尔与 env 名，不回凭据值"；`ObservabilityApi.doctorReport/auditQuery` 明确返回判别联合，`ok:false` 面板必须显示"未接线"不得渲染成"一切正常"/"审计无记录"；`MemoryApi.memoryFacts` 的 `supported=false` 如实隐藏。
- **订阅无泄漏**：`DeliveryApi.subscribe()` 返回取消函数，`notify()` 只按 `repo` 字符串扇出（本地 SSE 事件分发，非安全边界）。

## 四、features 42 文件（逐文件精读要点）

### 控制器（代际隔离，核心）
- **`ImpactController`**（164 行）：四重守卫 generation / selection / operation / listRequest。`dismiss` 带 `reportHash` 绑定报告快照防陈旧写；`inflight` 去重 + finally 清理；`load()` 四重条件校验（current + selection + selectedId + view.report.id）才提交。analyze 成功后详情与列表独立刷新，`Promise.all` 收口，不被旧选择覆盖。
- **`TaskCenterController`**（142 行）：单飞 operation 锁（`act()` 统一 generation + selection 守卫）；`order()` 版本单调防护（state.version > 传入 version 则拒绝，防旧版本覆盖新版本）；`planDirty` 保护未保存草稿不被 5s 轮询覆盖；subscribe 只刷新当前 repo；定时器与订阅在 mount 返回的 cleanup 中释放。
- **`CollaborationController`**（模块 1 已深挖，本轮复核）：21 处非空断言均在 snapshot 守卫后，请求代际隔离同型，无变化。

### 组件（渲染与交互）
- **零 XSS 面**：全 features 无 `dangerouslySetInnerHTML` / `.innerHTML`，所有服务端数据（含路径、日志、豁免原因、报告正文、诊断 JSON）均走 React 文本节点 / `<pre>` 渲染。
- **诚实展示**：`DeliveryUsageView` 区分"实际上报/未上报/未记录"，估算值与实测值分列，不把估算冒充实测；`ImpactReportDetail` 如实标注 stale / 告警 / 豁免记录；`LegacyDeliveryTab` 终态（accepted/archived）与 planDirty/running 的按钮禁用矩阵完整，破坏性归档有 Popconfirm。
- **评审安全**：`DeliveryFindings` 驳回/接受都要求非空依据，接受仅限 p3（高危只能驳回）；`DeliveryAttentionService.approve/answer` 提交前**重新 load 并校验 requestId 属于当前 repo 的会话绑定**，防跨项目/已结束的操作，`answer` 检查 `result.ok` 而非只看抛错。
- **有界性**：`DeliveryConversation` 只展示最近 500 条、运行时 2s 轮询；`DeliveryLog` 走 guarded resource loader；`ImpactController.load` 单报告拉取。

### 副作用清理
- `CollabFormKit` 的 Escape keydown 有 `removeEventListener`（capture 标志成对）；三个 Controller 的 `setInterval` 均在 mount cleanup 中 `clearInterval`；`TeamDeliveryPortal` 的 theme dataset 不清理属合理（卸载后保留主题）。

## 五、系统性发现：W4 迁移遗留注释错位（Info，非缺陷）

这是本模块最集中的现象，源于 W4 域拆分时把原 `ApiClient` 的方法搬到 `core/api/*Api.ts`，但**注释块未按方法同步搬移**：

- **12 个文件末尾有孤立 JSDoc**（JSDoc 后直到文件结束都没有方法体）：`ConfigApi:79`、`ContextApi:44`、`ControlApi:70`、`FleetApi:33`、`GovernanceApi:19`、`GraphApi:61`、`ObservabilityApi:99`、`ProofApi:40`、`SessionsApi:125`、`SkillsApi:36`、`ThreadsApi:125`、`VaultApi:42`。这些注释描述的是"下一个本应存在的方法"（如 SessionsApi 末尾"stage 整个文件"、ContextApi 末尾"凭证回合列表"），方法体实际已被移到别的域文件。
- **多处方法注释与实现语义不符**（注释来自另一个方法）：
  - `WorkspaceApi:24-28` "daemon 运行态"贴在 `addWorkspace` 上；`:82-88` "归入项目"贴在 `listFs` 上。
  - `ObservabilityApi:25` "厂商连通探测"贴在 `daemonStatus`；`:73-76` "保险库凭据名列表"贴在 `traceRead`；`:84-88` "全部会话存档列表"贴在 `quotaGet`。
  - `ConfigApi:59` "Token 消耗统计"贴在 `probeModels`；`:63` "工作区列表"贴在 `searchAll`。
  - `ControlApi:62` "检查点"贴在 `approvalTiers`；`:66` "智能体清单"贴在 `agentsList`。
  - `ReviewApi:25` "添加项目文件夹"贴在 `stageFile`。
  - `ContextApi:19-23` "治理台台账"贴在 `contextStudio`；`VaultApi:42-45` "trace 自省"贴在文件尾（孤立）。
- **影响**：纯文档问题——typecheck / 契约门禁全过，运行行为正确；误导点在于维护者按注释理解方法用途会得出错误结论（尤其"daemon 状态"实际是 `addWorkspace` 这种完全无关的配对）。建议作为独立清理项修（删除孤立注释、给错配方法补正确注释），但不在本轮 review 范围。

## 六、其它 Info（均非缺陷）

- **Info-A**：`TaskCenterController.plannedTasks()`（:72-75）`JSON.parse(this.state.planDraft)` 无 try-catch。已核实 `planDraft` 的全部写入来自控制器内部 `JSON.stringify`（初始 `'[]'`，add/remove/editTask 均 stringify），无原始 JSON 编辑 UI、无外部注入点，输入恒为合法 JSON——非缺陷。
- **Info-B**：`ImpactReportDetail` 的 `reasons` state 按 finding.id 存输入，报告切换时不重置。但 `ImpactTab` 给详情组件加了 `key={view.report.id}`，切换报告会重挂载清空，且豁免后输入框消失——非缺陷。
- **Info-C**：`DeliveryApi.notify()` 直接信任事件里的 `repo` 字符串扇出。该值来自服务端本地 SSE 推送（可信通道），非不可信外部输入——非缺陷。

## 七、门禁

- 本模块为纯 review，未改动任何源码；工作树改动均为历轮修复项（web 源码零改动）。
- `npm run typecheck:web` ✅（tsc -p web/tsconfig.json --noEmit，0 error）。
- 136 个 `RPC.*` 常量被 core/api 覆盖；契约层 `RpcParamsOf` 保证入参形状（typecheck 通过即证明常量存在）。
- XSS 面扫描：features 全域无 `dangerouslySetInnerHTML` / `.innerHTML`。
- 副作用扫描：3 个定时器 + 1 个 keydown 监听全部有配对清理。

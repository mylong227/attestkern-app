# decision / proof / fleet 子域深度 Review — 2026-12-17

> 范围：`src/apps/server/services/decision`（9 文件 / 1647 行）、`services/proof`（5 文件 / 934 行）、`services/fleet`（6 文件 / 900 行）。
> 本次为逐行精读 + 装配路径交叉验证（非模式扫描）；共读 20 文件 / 3481 行。
> 交叉验证文件：`core/ServerServices.ts`（装配）、`core/AgentRuntimeHost.ts`（FleetToolPort 接线）、`modules/{Decision,Proof,Fleet}Module.ts`（RPC 边界）。
> 基线：HEAD `2e5f486`，工作树除 `docs/reviews/` 外干净。

## 结论

**未发现 P0 / P1 / P2 级缺陷。**

这三个子域是"证据 / 审计 / 可复核"链路：decision 把执行前决策投影成 AAT 并独立复核原始链，proof 把单回合做成离线可验证凭证，fleet 把子代理派生事实做成只读台账 + 可单独取消的令牌。三者共同的设计纪律是**诚实口径**：未签名就不冒充已验证、未接线就 warn 不 pass、未上报字段留 undefined 不填 0、fail-closed 证据不全就拒绝导出。记录 3 条 Info 级观察，均不触及安全边界。

---

## 一、decision 子域（9 文件）— 决策账本 / AAT 证据

### DecisionLedgerService.ts（371 行）— 门面与编排
- **判别失败全覆盖**：空会话 → `no_session`；事件流读取异常 → `aat_unavailable`；AAT 构建异常也收敛为 `aat_unavailable`；无 audit 事件 → 空视图（不是"没有决策"的绿灯）。三个 public 方法全部返回判别失败，不抛裸异常。
- **导出门禁严格**：`exportOf` 结构复核 `status !== pass` 拒绝、共形复核 `status === fail` 拒绝，8 MB 上限超出报 `export_too_large`（不静默截断）。
- **去路径友好字符**：`filenameOf` 把 threadId 非 `[a-zA-Z0-9_-]` 字符替换为 `_` 并截 48 字符，防下载文件名注入。
- **MAX_ROWS 截断**只影响列表展示，导出仍覆盖全会话（除非超 8 MB）——边界声明与 `truncated` 字段一致。
- `detailOf` 三条查找（row / aat / raw）任一缺失即 `recordNotFound`，避免半截详情。

### DecisionAat.ts（203 行）— AAT 投影器 ★核心
- **原始链独立复核**：`verifyAuditChain` 逐条验 `prevHash` 连续 + `hash = SHA-256(JCS({prevHash, record}))`，注释明确"不能只验 AAT——AAT 是从 audit 重新投影并新生成链，改了原始事件再 build 仍可能自洽，原始链必须独立复算"。这是本子域最关键的诚实设计。
- **确定性**：`idFactoryOf(sessionId)` 每次 build 新建闭包（注释警示复用会 ID 漂移）；`lastTimestampOf` 取最后一条有效事件时间作 `session_end` 固定锚，不依赖 `Date.now()`（除完全无时间戳时兜底），保证同一事件流导出字节稳定。
- **形状守卫**：`auditPayloadOf` 严格收窄 payload（record 必须对象、hash 必须 string、prevHash 允许 null），JCS 规范化失败 → `AUDIT_CHAIN_SHAPE` 而非抛错。
- 遇错 `break` 只报第一条问题（UI 展示用），`ok:false` 判定正确。

### DecisionLedgerViews.ts（308 行）— 会话视图与复核
- **结构复核六项**：auditChain / aatChain / sequence / session / authorization / principal；缺 principal 只 `warn`（"不影响链，但不能回答谁授权"），不冒充 fail 也不冒充 pass。
- **共形复核六项**：units / digest / threshold / riskScore / model / aboveThreshold，按内核问题码精确映射；`checkedDecisions === 0` → `not_applicable`（不是通过）。
- **空态不伪造绿色**：审计未开 `disabled`、已开无记录 `empty`，`conformal.status = not_run`；`boundaryOf()` 固定声明 `signed:false / trustLevel:'L0' / argsIncluded:false / draft:'AAT-09-subset'`——诚实边界写进数据。
- **覆盖声明**：`coverage.partial = rows.length > 0 && recorded.size < slices.length`，明确"链完整 ≠ 覆盖完整"（中途开关审计的情况）。

### DecisionLedgerRows.ts（124 行）— 行分类
- `dispositionOf` 判定表完整处理 `require_approval` × (rejected / approved / executed) 的四象限，注释明确"不把 require_approval 一律当未执行"；`noRule` 区分 defaultApplied='deny' 与 executed。
- `basisOf` 优先级：共形 > 人工 > unavailable > default > rule > unknown；deny 且 evaluatorId 含 `rule` 才归 rule，否则 unknown（不猜）。

### DecisionAat / Access / Detail / Types
- `DecisionLedgerAccess.auditEntriesOf`：payload/record 双重对象守卫；`callIdOf` 拒绝空串。
- `DecisionDetail.authorizationOf`：`reused = count > 1`，把"单次授权被复用"作为可见字段而非隐藏。
- `DecisionSettingsService.configure`：principal 200 字上限，写盘成功后才 `onChanged()` 失效 Agent 缓存（注释点明"不失效会设置已保存但下一回合仍用旧审计开关"）。
- `DecisionSettingsStore.save`：临时文件 + rename 原子写 + 0600；损坏 load 回退"关闭、无主体"。

---

## 二、proof 子域（5 文件）— 执行凭证 / 离线复核

### ProofService.ts（460 行）— 凭证构建与六项复核 ★核心
- **诚实边界写入类型**：未配置 signer ⇒ 状态恒 `structural`，SIGNATURE 检查 `warn`（"结构自洽，未签名，复核方无法确认签发方身份"）；配置了但签名失败 ⇒ `fail` + `SIGNATURE_FAILED`，不冒充已签名。
- **六项复核**：eventCount / eventRoot（Merkle 根重算比对）/ session / toolSurface / auditChain / signature。Merkle 根不一致文案明确"事件流可能被增删或改序"。
- **AUDIT_CHAIN 只认本地 app HMAC 链**，文案"这不等于内核回执链"，不冒充内核证据。
- **导出边界**：2 MB 上限报 `export_too_large`；`safeTools()` 任何异常退化空表（"凭证不该因工具注册表抖动整体失败"）；`changedFilesOf` 每次新建 RegExp 避免 `g` 标志 lastIndex 跨事件污染。
- `checkOf` 问题码 undefined 时不写字段，保证 JSON 往返一致。

### ProofVerifier.ts（192 行）— 离线复核器
- **外部 JSON 三重守卫**：`byteSizeOf`（循环引用/不可序列化 → undefined → bundleInvalid）→ 2 MB 上限 → `looksLikeBundle`（version===1 + sessions 数组）。复核器抛错收敛 `bundle_invalid`。
- **verdict 语义分层**：`ok` 只是结构结论；`signatureChecked:false` 时 UI 不得显示"已验证"；`commitmentChecked:false` 时 `COMMITMENT_UNVERIFIED` 原样透传。
- `innerBundleOf` 兼容 `{bundle, signature}` 已签名包与裸包；外部未知 kid 不会被本机 trust store"洗白"（`UNPROVEN_ORIGIN`）。

### ProofSignerService.ts（119 行）— 本机 Ed25519 自签
- 密钥落 `~/.attestkern/receipt-signing-key.pem`（用户级，非工作区），首次生成临时文件 + fsync + rename 原子写 0600；损坏密钥隔离 `.corrupt-<ts>` 后重建（注释诚实"旧回执将无法验签，这是唯一可行动的自愈路径"）。
- 注释明确"本机自签信任根，不是外部 CA；UI 必须写已签名（本机信任根），不能写可信/已验证"。

### ProofTurnSlicer.ts（70 行）
- 按 `user` 事件切回合（合成 user 也算真实边界）；开头无 user 的片段单独成系统回合（`systemTurn:true`，displayIndex=0 不占用户轮次）；切片只存下标区间不复制事件。

---

## 三、fleet 子域（6 文件）— 子代理编队台账 / 取消令牌

### FleetRegistry.ts（154 行）— 只读台账
- 三源聚合：父事件流解析 + patch 工件目录 stat + 子会话轨迹存在性（模块层注入）。
- **`attachLiveChild`**：运行中车道在 `tool_result` 落盘前由内核共享父子树补 `childSessionId`，注释明确"查不到原样返回，绝不猜测、也不把未登记读成没有子会话"。
- **`attachPatchBytes` 安全边界**：patchPath 来自模型可见的工具输出（不可信），做了目录白名单 `.attestkern/subagent-patches/` + 拒 `..` 词法检查（见 Info-2）。

### FleetLaneParser.ts（246 行）— 事件流解析
- **逐字段 fail-soft**：解析口径与内核文案耦合，单行解析不出只丢该字段，绝不抛错打断整个快照（内核升级文案变化时降级为"字段未上报"）。
- **状态映射诚实**：`truncated` / `aborted` 后缀优先于 `ok`；`unverified` 原样透传不得读成通过；`writesUnrecoverable`（fail-closed）/`writesForbidden`（copy 降级）独立标记。
- 运行中车道步数/token/改动一律 undefined（"内核只在结果回传时上报，不填 0 冒充"）。

### FleetPatchReader.ts（137 行）— 补丁读取
- **完整路径边界**：只接受 `<workspace>/.attestkern/subagent-patches/` 下相对路径；拒绝对路径/`..`/目录；`realpathSync` 后再次确认仍在 patch 目录内（防 symlink/junction 逃逸）；只读普通文件 512 KB；NUL 字节拒收。是三子域里路径守卫最严谨的一处。

### FleetPatchApplier.ts（120 行）— 补丁应用
- **必须显式确认**（`confirm:true`）；复用 Reader 读取校验；truncated 补丁拒绝应用；先 `git apply --check` 预检冲突再 `git apply` 写入；60s 超时 + 2 MB stderr 上限；失败把 stderr 原文带回不静默。

### FleetControlRegistry.ts（167 行）— 取消令牌
- `begin/finish` 成对（finally 注销防表泄漏）；父信号联动 + 独立 AbortController；`cancel` 未知/已结束返回 `call_not_found`。
- `FleetToolPort` 包装 `execute`，只在 `subagent` 调用注入可单独取消的 signal，其余原样委托；保留父信号传播。装配在 `AgentRuntimeHost.ts` 三处（:247 / :308 / :463）确认已接线。

### FleetSnapshot.ts（76 行）— 类型定义
- `error` 字段明确：事件流不可读时 `nodes:[]` + error，UI 必须显示错误而非"没有子代理"。

---

## 四、观察项汇总（全部 Info，非缺陷）

| 编号 | 位置 | 观察 | 判定 |
| --- | --- | --- | --- |
| Info-1 | `ProofService.exportOf`（:120 / :122） | 一次导出调用两次 `loadTurn`（`buildOf` 内部一次、自身一次），两次之间若事件流被并发回合改写，证书基于前次事件、bundle 基于后次事件，可能不同源。 | 复核端 `AuditBundles.verify` 会重算 Merkle 根比对暴露不一致；凭证通常在空闲会话生成、窗口极窄；建议改为复用同一次加载结果以彻底消除，非当前缺陷。 |
| Info-2 | `FleetRegistry.attachPatchBytes`（:115-122） | patchPath 只做词法白名单 + 拒 `..`，未做 realpath 校验，与 `FleetPatchReader` 的完整 realpath 守卫策略不统一；若补丁目录内有 symlink 指向外部，stat 可能跟随。 | 该函数**只暴露文件字节数、不读内容**，信息泄露面积极小；真正读内容的 `FleetPatchReader` 已完整守卫；非边界突破，属策略一致性建议。 |
| Info-3 | `ProofSignerService`（:88-91） | 损坏密钥重建分支直接 `writeFileSync(path, pem)` 写目标文件，未走首次生成的临时文件 + fsync + rename 原子写。 | 崩溃窗口留下半截 PEM，但下次启动会再次触发重建路径自愈；非数据丢失，属原子性策略一致性建议。 |

---

## 五、门禁

- 本模块为纯 review，未改动任何源码；HEAD `2e5f486` 下 `npm run typecheck` 此前已全通过（web / desktop / scripts / tests 四段 0 error），无需重跑。

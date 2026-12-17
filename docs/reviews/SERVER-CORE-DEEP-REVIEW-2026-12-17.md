# Server 核心服务层深度 Review — 2026-12-17

> 范围：`src/apps/server/services`（顶层 35 文件 / 6377 行）、`src/apps/server/transport`（6 文件 / 2197 行）、`src/apps/server/core`（11 文件 / 2949 行）。
> 本次为逐行精读（非模式扫描）；共读 52 文件 / 11523 行。已排除前序报告覆盖的 delivery / impact / collaboration 子目录主体。
> 基线：HEAD `2e5f486`，工作树除 `docs/reviews/` 外干净。

## 结论

**未发现 P0 / P1 / P2 级缺陷。**

记录 1 个 Low（沿用全仓 review 的 `ImpactService` 缓存键观察，本模块复核确认仍在）与若干 Info 级观察/非缺陷澄清。安全边界（鉴权、路径守卫、凭据打码、SSRF、子进程环境隔离）整体实现扎实，多处体现"诚实口径 + fail-closed + 有界"的工程纪律。

---

## 一、安全边界（重点核查，全部通过）

### ServerAuthGuard（`transport/ServerAuthGuard.ts`）
- **绑定裁决**：`assertBindSafe` 默认只绑回环；非回环无令牌直接拒绝启动；非回环还强制要求 `BEHIND_TLS_PROXY=1`，否则拒绝明文 HTTP。把"无鉴权 RCE 入口暴露局域网"的路径从源头封死。
- **常时令牌比较**：`matches` 用 `timingSafeEqual`，且先比长度再比内容。
- **凭据多通道**：Authorization 头 / `?token=`（SSE EventSource 无法带头）/ HttpOnly+SameSite=Strict cookie 三条路等价校验。
- **跨源防线**：`originAllowed` 校验浏览器 Origin 与 Host 同源，并阻止回环绑定被 DNS 名称重绑定（回环部署下目标 host 必须是回环名）。CLI 无 Origin 视为非浏览器客户端。
- **健康探针脱敏**：`verify` 对 PUBLIC_PATHS（`/healthz` `/readyz`）放行，但 `HttpServer.serveHealth` 中 `previewPort` 只在 `guard.authorized(request)` 为真时下发——避免匿名请求借公开探针读到无令牌预览源地址（DNS rebinding 第一步）。设计闭合。

### HttpServer（`transport/HttpServer.ts`）
- 异步路由统一 catch，写失败吞 `response.on('error')`，避免 Node 22 下 unhandledRejection 终止进程。
- `/files` 下载走 `SafeFs.safeResolve` + `createReadStream` + `pipeline`（不整文件入内存），越界/缺失 403/404 区分。
- 静态服务 `normalize(join(root, rel))` + `relative` 前缀判定防穿越；`index.html` 下发 `X-Frame-Options: DENY` + CSP `frame-ancestors 'none'` 防点击劫持；`?token=` 经 `redactUrlToken` 后落日志。
- `readBody` 有 `maxBodyBytes` 上限，超限即 destroy + reject。
- 企业鉴权 `enterpriseSessionAllowed`：HMAC-SHA256(serveToken, subject) 签名 cookie + `timingSafeEqual` + `subjectAllowed`，数据面（`/events` `/files`）在 `--auth-required` 下要求 IdP 会话而非仅 serve token。闭合。

### PreviewServer（`transport/PreviewServer.ts`）
- 独立回环端口 + 跨源设计：iframe 用与 UI 不同的回环主机名，cookie host-only + SameSite=Strict，预览页拿不到 UI 会话，无法同源调 `/rpc`。
- `sourceAllowed` 以 Host 为准防 DNS rebinding（无令牌时唯一边界），有 Origin 时要求回环。
- 路径解析先 `hasDotSegment` 拒点文件（`.well-known` 例外），再对每个候选走 `SafeFs.safeStat`（词法 + realpath 双判）拒 symlink/junction 逃逸；超大文件 413。`dotfiles:false` + 无目录列表。闭合。

### SafeFs / RepoPathGuard（`services/`）
- `SafeFs` 是内核 `WorkspaceSafeFs` 的文案适配层，路径边界/realpath/大小/短读全部下沉内核，应用不维护第二份逻辑。`messageOf` 把机读码映射为 UI 文案。
- `RepoPathGuard.resolve`：拒空串、控制字符（防补丁头/命令行注入）、绝对/盘符路径、`..` 穿越（分隔符边界 `relative` + 起点判断），getter 注入支持运行时切工作区。被 `DiffReview` / `DiffCommentStore` 复用。

### 插件权限（`PluginHostPermissions.ts` / `PluginHost.ts`）
- 默认只授非危险权限；`net.connect`（出网）与 `env.read`（可读 API Key）显式移出默认白名单，需 `ATTESTKERN_PLUGIN_PERMISSIONS` 显式授予。
- 注释诚实声明边界：插件在本进程 `import()` 执行，PermissionGate 只约束宿主 API，插件可直接 `import('node:fs')`/`fetch` 绕过——"插件=完全信任代码"，白名单不是沙箱。**这是准确的风险披露，非缺陷。**
- `PluginHost.ensure` 用缓存的在飞 Promise 合流，避免并发读半加载系统；`setReservedRpcProvider` 惰性注入防同名覆盖内置方法。

### ProviderProbe / ModelCatalogService（SSRF 与凭据）
- 所有出网请求（`/models`、`chat/completions`）先过 `SsrfGuard.assertNotSsrf(baseUrl, ssrfPolicy)`；策略随活动配置注入（用户 `ssrfPolicy` 生效，云元数据地址必拦）。
- Key 只进 header，不进 URL/日志；探测结果只回打码状态 + 模型清单。
- `resolveOverride` 的 `modelDirty` 判定：配置未变时返回 undefined 让运行时继续用启动装配的装饰链（重试/熔断/成本预算），避免 UI 打开设置页就把熔断/预算绕过。`cacheProbe` 缓存上限 64 条。

---

## 二、持久化与配置（复核通过）

### ServerConfigStore / UserLevelConfigStore / ConfigPersistKeys
- **写路径唯一**：全部落用户级 `~/.attestkern/attestkern.json`，项目级只读；分层加载（用户级→项目级→profile→bundle→env）修复了"命令行能用、Web UI 不能用"的历史缺陷。
- **凭据打码**：`get()` 对 `apiKey`/`providerKeys` 一律 `maskKey`；`fileConfig()` 用 `trust:{grant:false}` 保证"UI 读一次配置"不会让未信任工作区的 approval/sandbox/baseUrl/mcpServers 重新出现。
- **提交顺序**：`update` 先构造候选 → 落盘成功才提交内存（S22），失败回滚 `overrides`/`clearedKeys`；`modelConfigDirty` 只在落盘成功后置脏。`applyProviderKeyPatch` 合并基取过滤后的 `fileConfig()` + `localState()`，避免未信任工作区借 UI 写操作把 providerKeys 复制进用户级。
- 凭据/本机运行态/其余设置三个写通道合并写同一文件、互不覆盖；模块化配置段用 `SECTION_REPLACE_KEYS` 整段替换（避免深合并残留导致"清空嵌套项失效"）。

### QuotaService / QuotaPlans / QuotaStore
- 档位由代表模型自动识别（有序规则表，轻量词优先于旗舰词），非用户手选，消除"两处真相"。
- `update` 补上非正数校验（历史缺陷：0 会静默落盘）；命中率按 token 加权、脏 payload 整条忽略、`cached>prompt` 钳制——避免 NaN 毒化 UI。
- `QuotaStore` 容错宽松（读失败回退默认值），写失败抛错（用户改了设置必须可见）。

### AuditExporter / AuditSink / DigestAlgorithm
- `AuditSink` 是内核 receipts 的转发门面。导出器无状态，`csvCell` 做 RFC4180 转义；合规报告 `integrityHash` 覆盖筛选后事件 JSON。
- 注释诚实区分两种完整性：`integrityHash` 只是导出快照摘要（检不出源日志中间删改），`chain` 才是逐条链式校验，要求消费方以 `chain.ok` 为准。**口径准确。**

---

## 三、文件系统 / 搜索 / 上下文（有界性核查通过）

- `FsExplorer.readAttachments`：单文件 20MB + 单次 50 个 + 总量 32MB 三重闸（先 stat 再读），类型白名单；`sanitizeFolderName` 拒分隔符/盘符/前导点/非法字符。
- `WorkspaceTree.list/readFile`：`WorkspaceGuard.resolveSafe`（分隔符边界 + realpath）防 symlink 逃逸；节点预算 5000、深度上限 8；读文件复用 `SafeFs` 在读取层生效上限（10MB 日志不整块入内存）。
- `WorkspaceSearchService` / `WorkspaceContentSearch` / `NativeResearchFs`：深度/访问条目/命中数三重上限，二进制嗅探（前 8KiB NUL）、单文件 2MB 上限；原生不可用回退纯 JS（undefined=回退信号），两侧由 parity 测试钉住。
- `ContextUsageService`：优先实测快照，脏快照结构校验（六类键齐全 + 数值非负）；缓存统计同源分因（token 与信号取自同一条事件），不编数（时间戳倒序/非法即不给间隔信号）。三条取数路径（实测/估算/空）用 `source` 明确标注，不混为一谈。

---

## 四、核心编排（复核通过）

- **AppServer.handle**：分发顺序 内置模块→插件→404；重复注册启动即抛错；统一 `validateRpcParams`（-32602）与错误码分类。
- **ServerEventBridge**：审批/提问两类挂起都有超时兜底（审批 deny / 提问 fail-soft），且定时器**刻意不 unref**（保证兜底真的触发）；客户端全断开经宽限期（10s，可配）后一次性收尾，避免刷新饿死挂起卡片；`QuestionAnswers.parse` 严格校验答案与本次提问同构（题 id 归属、选项标签合法、单选约束、custom 限长）——防向模型上下文注入任意文本。
- **AgentRuntimeHost**：异步装配代际守卫（跨 await 配置切换即丢弃重装）；退役 Agent 表保留在跑实例供 `turns.abort` 找到取消令牌（修"Stop 静默失效"）；审批档位三级优先级（内存覆盖 > autoApprove > 落盘），落盘档跨重启生效；`bypassSupervisorKernel` 是全服务唯一放宽点，只在 auto 档生效且有清晰理由。
- **GraphRunRegistry**：有界保留（淘汰即 abort 后台运行）+ 续跑 runId 唯一性闸门（防双 runner 并发写同一日志）；`turns.abort` 连带中止图运行。
- **TurnOrchestration**：单飞锁防同会话并发回合覆盖写；`alignRuntimeWorkspace` 逐回合留痕 + 分叉即重基（修"显示 ≠ 实际运行根"家族）；`getThread` 用纯读替代 `replay`（避免跨会话广播）。
- **ServerServices.switchWorkspace**：走 `ConfigRebase.forWorkspace` 保留声明段（防"切项目丢失系统提示"）；早退判据同时看显示根与运行时根；新工作区 `allowWorkspaceSkills:false` 保持信任闸。

---

## 五、发现与观察

### Low-1（沿用全仓 review，本模块复核确认）：`ImpactService.project()` 缓存键不一致
- **位置**：`services/impact/ImpactService.ts:98` vs `:102` / `:122`。
- **问题**：catch 分支查缓存用 `this.projects.get(this.keyOf(resolve(workspace)))`，而正常写入用 `this.keyOf(root)`（`root = git.root()`）。当 workspace 非 git 根（`root !== resolve(workspace)`）且仓库临时失效时，回退查询会因键不同而 miss。
- **影响**：仅在"workspace 指向子目录 + 仓库临时不可读"双重条件下，缓存回退失效并重新抛错；不影响正常路径。
- **建议**：catch 分支用与写入一致的键（保存 `keyOf(root)` 的映射或按 workspace 反查），或明确注释这是"仅同根可回退"的有意取舍。

### Info-1：`WorkspaceChanges.gitFilePatch` 未复用 `RepoPathGuard`
- 同模块的 `DiffReview` / `DiffCommentStore` 都经 guard.resolve 校路径，`changes.list` 的 `fileParam` 直接进 git。经实测（`git status --porcelain -- ../x` / `git diff HEAD -- ../x` 均报 `is outside repository`，exit 128），git 子进程本身以 `--` 分隔 + 越界 pathspec 拒绝提供了等价边界，`resolve(ws, fileParam)` 只在 git 报 `??` 时读文件，故**非缺陷**。仅记录策略不统一（若未来 git 调用方式变化，此处缺少显式 guard 这一层保险）。

### Info-2：`AgentRuntimeHost.invalidateGraph()` 未 dispose 图端口运行时
- `invalidateAgent()` 对空闲实例会 `runtime.dispose()`，但 `invalidateGraph()` 仅清 `portsCache`/`portsPromise` 并自增代际，`assembleGraphPorts()` 创建的 runtime 无引用可 dispose（`SubagentPorts.portsOf` 只投影端口，不持有 runtime）。
- 影响面：配置变更/切工作区后下一次 `graphPorts()` 会新建运行时；旧运行时若有 MCP worker / 定时器是否已由内核自行回收取决于 `Runtime.createRuntime` 实现（vendored 内核，未在应用源码内）。属低概率资源累积观察，**需运行时取证确认，不据此判缺陷**。

### Info-3：`ApprovalTierCatalog.of` 未知档 fail-soft 回退"默认"
- 未知审批值回退 `tiers[0]`（rules/默认）而非 fail-closed 拒绝。因档位来自后端配置/UI 且 `configFile.save` 有枚举校验，属可接受降级；记录以备权限场景审计口径一致性核对。

### Info-4：`FsExplorer.sanitizeFolderName` 未拦 Windows 保留名
- `CON` / `PRN` / `NUL` / `COM1` 等保留名未被过滤，但 `mkdir` 会失败并抛错回 UI（fail-closed，无越权写），非安全缺陷。

---

## 六、核实为非缺陷的疑点

- **`ServerAuthGuard.verify` 对 PUBLIC_PATHS 先放行再判 Origin**：有意为之（健康探针须免鉴权/免 Origin 供编排器调用），且敏感字段 `previewPort` 另经 `authorized()` 二次把关，不构成绕过。
- **`FsExplorer` 不做工作区越界检查**：面向用户主动选择的绝对路径（FilePicker），安全由类型白名单 + 三重大小上限兜底，类注释已明确分工（工作区内走 `WorkspaceTree`/`SafeFs`）。
- **`respondApproval` 未知 id 静默**：`settle` 对未知 id 无副作用，重复响应幂等；审批只有 allow/deny 两态，非 allow 一律 deny，符合 fail-closed。
- **`RULES_DEFAULT` 用 `RuleApproval` 而非恒 allow**：档位承诺"删除等危险命令仍拒绝"，回退实现是真规则审批，与启动路径共用 `BUILTIN_APPROVAL_RULES`，非缺陷。

---

*本报告为逐模块深度 review 的第 4 部分。前序：collaboration / delivery / host 控制平面。*

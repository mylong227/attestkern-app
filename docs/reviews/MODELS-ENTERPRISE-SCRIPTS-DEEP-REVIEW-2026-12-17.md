# models / enterprise+license+tui / scripts 逐行深度 review（模块 11）

日期：2026-12-17
范围（共 **163 文件 / 20,779 行**，逐行精读无跳读）：
- `web/src/ui/models` 104 文件 / 11,484 行（含 `settings/` 子域；另 `web/src/types` 2 文件由类型契约层覆盖）
- `enterprise+license+tui` 21 文件 / 2,728 行（`src/apps/enterprise` 5、`src/apps/license` 3、`src/apps/tui` 3、`src/host/contracts/ports/{enterprise,license,tui}` 10）+ `LicenseCommand.ts`
- `scripts` 19 文件 / 4,264 行（构建/门禁/代码生成/租约）
- `web/src/ui/i18n` 18 文件 / 3,559 行（本轮顺带覆盖，属上一轮规划里的 enterprise+i18n+license+tui 组）

方法：自主逐行精读安全敏感文件（OIDC/License/TUI/构建脚本）+ 103 文件 models 子域并行逐行审查 + 6 类风险模式全量扫描（JSON.parse / innerHTML / eval / catch 空吞 / 非空断言 / 定时器 / localStorage / atob）。

---

## 一、结论

**未发现 P0/P1/P2 级缺陷。** 三个范围的安全边界、fail-closed、有界性、原子写、并发租约均扎实，与全仓前 10 个模块的工程质量一致。

| 类别 | 数量 | 定性 |
|---|---|---|
| P0/P1/P2 | 0 | — |
| 文档级遗留（注释错位/粘连/滞后） | 6 | Info，纯注释，零运行影响 |
| 低风险疑点（非缺陷倾向） | 3 | 有兜底/外部约束/默认不触发 |

## 二、enterprise+license+tui（安全敏感，逐行要点）

- **OIDC 客户端（`OidcClient.ts`）**：授权码流 + PKCE(S256) + RS256 JWKS 验签，fail-closed。`verifyIdTokenClaims` 对 `exp` 缺字段/字符串一律拒（历史 P1 已修，注释留痕）；`parseIssuer` 尾斜杠归一；`writeAuthState` 中间态含 client_secret/verifier，按 `0600` 落盘且 chmod 失败不阻断（Windows 兼容）。`EnterpriseAuth`：JWKS 5s 超时 + 1h 缓存 + 在飞 Promise 合流（失败清空重试），`authenticate` 全路径 try/catch 吞异常返回 null；`subjectAllowed` 环境白名单把"能过 IdP"与"能驱动 agent"分开。
- **jose 校验器（`JoseIdTokenVerifier.ts`）**：算法白名单显式排除 `none`/`HS*`（算法混淆入口）；16KB 令牌上限；JWKS URL 强制 https（本地环回例外）；**nonce 自校验**（jose 的 jwtVerify 传 nonce 会被静默忽略，注释记录了判据当场抓出的问题）；多受众 azp 校验；异常信息不回显 token。
- **双实现差分**：`LegacyOidcFlow`（自研，回退资产）与 `OpenIdClientFlow`（openid-client，生产默认）同端口，discovery issuer 严格校验/https 强制等差分逐条记录在注释；换码交叉校验 discovery 与 Configuration 一致，防静默换端点。
- **License 链**：`LicenseEngine` Ed25519 验签 + 机器指纹绑定 + 防未来签发 + 过期降级 core 而非停摆，四类拒因可机读码；`canonicalPayload` 固定键序避免键序漂移导致验签假失败；`LicenseSource` 先 stat 后读（64KiB 上限）、半配置（有文本无公钥）也算未配置、全程不抛异常；`FeatureEntitlements` 未知功能 fail-closed 拒绝 + 每次拒绝留痕。
- **TUI**：`TuiAgentBridge` 用 queue+notify 实现异步事件流，任务收尾 `finally` 唤醒消费者防挂死；`Interactive` 同时监听 readline `close` 与 `question`（历史 P2：只听 question 会在 EOF 永久挂住）；所有载荷走 `textOf/jsonOf` 兜底，无注入面。

## 三、scripts（构建/门禁/租约，逐行要点）

- **WorkspaceLease**：`mkdir` 原子抢锁 + fencing token 水位单调 + TTL 心跳 + rename 接管陈旧锁 + 只删 token 匹配锁；`readOwnerAt` 的 JSON.parse 有 try/catch，写失败按 mtime 兜底；心跳 `unref`。
- **BuildDist**：先编译到 `dist.next` 再原子换名（失败回滚 + 退出，不退化逐文件覆盖），构建/测试共享租约防 dist 换入窗口；`rename` 对 EPERM/EBUSY 有界重试。
- **VendorKernel**：pack 到 `.tmp` 暂存后才替换 vendor tgz（历史 P1：先清 vendor 再 pack 会打断仓库）；files 守卫、integrity 同步、worktree 清理失败不掩盖主结果。
- **Smoke**：整段收进 try/finally（历史 P2：横幅等待在 try 外导致 serve 子进程 + 临时目录双泄漏）；全局 deadline、横幅等待超时 + 子进程 exit 双保险清定时器。
- **LaunchReadiness / KernelSurface / KernelShadowScan / CheckKernelBoundary**：就绪分类 fail-closed（无状态码按 down、非本程序健康体按 foreign 立即停）、对接面生成物"实际导入 ⊆ 内核 exports 承诺清单"、再导出桶穿透扫描影子副本——均有判据钉死，注释中可见多轮历史审计痕迹。
- **GenerateRpcClient** 的 `new Function` 是构建期解析自有 `OVERRIDES.ts` 字面量（非运行时/非外部输入），注入等价助手求值，安全。

## 四、models 104 文件（子代理逐行审查 + 主代理交叉验证）

- **JSON.parse 全部受保护**：`CompactionNote.ts:116`（与 `atob` 135 同在 115-119 try 内）、`ComposerDraftStore.ts:86`、`ComposerHistory.ts:93` 均在 try-catch 内，脏数据 fail-soft。
- **localStorage 读写全有 try-catch**：`ChatModePreference`/`SessionsScope`/`ThemePreference`/`ComposerDraftStore`/`ComposerHistory`，隐私模式/quota 超限静默降级内存态。
- **非空断言全在守卫分支内**：`BlockHeightIndex.ts:123/146`（`n=clamp(count,keys.length)`）、`StreamWindow.ts:151`（`n=keys.length` 且 n===0 早返回）、`ContextFingerprint.ts:43`（length===0 分支）、`WorkspacePath.ts:22`（正则保证盘符长度≥2）等，均安全。
- **定时器全有清理路径**：`HoverTips`/`SessionSearch`/`SettingsModel`（含 disposed 标志）/``StreamThrottle`/`TextRevealer` 均有 dispose/clear 配对。
- **正则线性、无嵌套量词 ReDoS、无无限循环**。

低风险疑点（均非缺陷）：`ContextForecast.ts:58` 空轮稀疏 perTurn 有 `?? 0` 兜底仅估值偏差；`SkillDiff.ts:23` LCS O(n·m) 依赖技能正文预算外部约束；`LocalDevUrls.ts:58` `limit=0` 仍返回 1 条（默认 6）。

## 五、发现并已修复的文档级遗留（6 处）

见 `MODELS-ENTERPRISE-SCRIPTS-FIX-REPORT-2026-12-17.md`。均为注释错位/粘连/滞后，纯注释改动。

## 六、门禁

- 本模块 review + 修复后：`npm run typecheck`（五段全过）、`npm run contracts:check`（143 方法一致）、相关 vitest（LaunchReadiness/DevAddressContract 7 测试全过）。
- 修复 diff 过滤注释/空行后零输出 ⇒ 零代码逻辑变更。

# 长期运行产品架构定型与升级实施计划

- 状态：W1–W3 自动化基线已收据；W4–W12 实现与全量验证已收据（仍有下列真机/发布验收缺口，不能视为整包发行完成）
- 编制日期：2026-12-18
- 适用范围：`src/` 后端宿主、`web/` 工作台、`desktop/` Electron 壳、`packages/contracts/`、测试与发布工具
- 架构总览：[ARCHITECTURE.md](ARCHITECTURE.md)
- 历史整改：[CR-2026-12-13-ARCH-REMEDIATION-PLAN.md](CR-2026-12-13-ARCH-REMEDIATION-PLAN.md)
- 计划性质：本文是长期定型计划，不代替需求文档、ADR 或每次交付的实现记录。每批实际落地后回填状态、提交号与独立验证收据，不把计划项当成已完成能力。

> 2026-12-25 后续实测收据（真实桌面/浏览器 GUI、安装包与升级尝试、W8–W11 补验及外部缺口）见 [ACCEPTANCE-2026-12-25-W4-W12.md](ACCEPTANCE-2026-12-25-W4-W12.md)；下方 2026-12-25 段为较早提交的收据。

## 2026-12-25 验收增量（本轮实测；不改变下方历史收据）

**可复现的代码修复**（提交 `ee8c1c6`，已推送至 `origin/main`；不以文档提交把当日总体验收标成完成）：

- `packages/contracts/src/collaboration/CollaborationCommandValidationError.ts` 去掉 TypeScript 参数属性，改为显式只读字段和赋值。此前由当前工作树重新生成的 `dist` 在普通 Node 下连 `--version` 都无法启动（`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`）；去掉参数属性后，`npm run build` 成功，普通 `node dist/src/apps/cli/exec.js --version` 输出 `attestkern 0.1.0`；带该错误校验对象的 scoped 校验/协议/模块回归通过。
- `scripts/Smoke.ts` 收尾先 `kill` 再删除临时工作区，Windows 下子进程持有 SQLite/日志句柄会因过早删除报 EPERM，把全部判据通过的真实冒烟退化为失败。改为先等待 serve 退出（有界 15 秒），再带重试清理；退出等待或删除失败都计入失败。重跑 `npm run smoke` 退出 0、14 条判据全过（bootstrap 一次性交换、HttpOnly Cookie、HTTP/RPC 错误结构、原生内核）。这是冒烟收尾修复，不是桌面 GUI 验收。
- 上游依赖同步按远端 `main` 的 alpha.66 内核安装；没有改 `package.json` / `package-lock.json`，也没有把制作测试签名证书所用的临时材料送入版本库。

**本轮实际执行结果**：

| 验证入口 | 结果 | 事实边界 |
| --- | --- | --- |
| `npm run build` / `npm run web:build` | 成功（根 `dist` 原子换入；Vite 16.95 s） | 属于当前源码构建，不是旧 `dist` / `web/dist` 复用 |
| `npm run typecheck` | 成功（后端、web、desktop、scripts、tests、contracts 六份） | 类型/静态门禁不等于运行时或发行验收 |
| `npm run verify:static` | 成功（模块图 973 文件 / 5115 导入、内核边界、发布元数据、文档链接、类型、未用出口） | 静态层 |
| `npm run verify:fast` | 成功（fast-backend 25、fast-web 20、fast-contracts 8） | 快速层；不计为完整浏览器/交付验收 |
| `npm run verify:upgrade` | PASS：schema 1→3，应用 2 个迁移，dry-run 不改库，备份/恢复校验 true，未来 schema 拒绝 true | 针对真实 SQLite 的存储层升级/回滚；不是已安装旧版→新版发行版升级 |
| 定向 W4/W6/W8 恢复测试 | 5 文件 18 条通过（存储恢复/备份拒绝、操作账本未知结果 `needs_reconciliation`、交付命令回执损坏隔离回退、outbox 损坏阻断与重试坐标） | 未覆盖真实 GitHub/webhook 外部副作用在进程崩溃后的对账；不声称 W8 全部完成 |
| 真实 Chrome/CDP 回归（`ATTESTKERN_REQUIRE_BROWSER=1 ATTESTKERN_REQUIRE_NATIVE=1`，E2E、E2E CDP、W9BundleBudget 三个文件） | 7 条通过（其中 Chrome 用例 2 条，使用 stub 后端与真实 Chrome headless） | 不等于真实模型/真实服务器全流程，也不是桌面 Electron 窗口；预算 helper 用例不等于真实构建体积实测 |
| 原生内核定向用例 | 10 条通过（含真实仓库树的原生/JS 文件遍历与路径搜索边界） | 不替代 GUI、W9 真机启动/长会话或 W10/W11 |
| 当前构建的真实 serve + 真实 Chrome（隔离 workspace/profile 的临时探针） | React 工作台真实挂载（标题 `AttestKernel 工作台`，root 有子节点）；`HttpOnly` 会话 Cookie 对页面 JS 不可见；scoped `collaboration.snapshot` 返回真实快照；旧 `delivery.collaboration` 返回 `method_not_found`；截图 1264×709 / 59,967 字节（headless） | 真实后端和真实 Chrome，但为无头且只验证认证/挂载/scoped RPC，不是可交互桌面或 W9 真机性能；探针在忽略目录，不冒称随仓回归 |
| `npm --prefix desktop run test` | 58 条通过 | 是桌面逻辑/替身测试，不是 GUI 窗口/安装版启动 |
| `npm --prefix desktop run smoke -- --workspace <隔离目录>` / Electron 直接启动 | 未通过：退出 `-2147483645`、`-36861`，日志有 Crashpad `not connected`，未产生 `ATTESTKERN_SMOKE_OUT` 报告 | 本会话中 Electron 未进入可验证的 GUI 冒烟；不能记桌面 GUI 通过，也不把它断言为生产缺陷 |
| `npm --prefix desktop run stage`、`npm --prefix desktop run dist:ci`（隔离自签测试证书） | stage 成功；electron-builder 产出 `win-unpacked`，载荷门禁 `VerifyPackage` 通过（513.5 MB / 15,613 文件，build 对齐 `ee8c1c6`）；但命令最终失败，**未生成完整安装包** | 中间 `AttestKernel-Setup-0.6.0-alpha.5.exe` 仅 556,672 字节且 `NotSigned`，不是可用发行包；NSIS 生成卸载器步骤失败，手工以 `RunAsInvoker` 重跑 exit 2 且无 `__uninstaller.exe`。无签名重试同样失败，最小 NSIS 对照 exe 在此环境也 exit 2/挂起，故不据此改坏仓内 NSIS/契约或声称安装已测 |
| 测试自签签名链（隔离临时 PFX，未装信任根） | `AttestKernel.exe`、侧车 `node.exe`、原生 CLI 均实际签上并带 RFC3161 时间戳；`Get-AuthenticodeSignature` 为 `UnknownError`（自签链非本机信任根）、发布者 `CN=AttestKernel Development, O=AttestKernel`；`desktop signing:check` 硬门禁失败列出上述三项不受信及安装包未签名 | 只证明签名工具链路可跑，不代表可信发行签名；没有安装/升级/回滚/卸载验收，不能称签名安装包通过 |

**截至本轮仍不能宣称通过的验收**：

1. **桌面与安装发行**：真实 Electron 桌面窗口/托盘/快捷键/卸载器、真实 NSIS 完成安装、已安装旧发行版→当前发行版升级/数据迁移/失败回滚、升级后的真实桌面工作台均无通过证据。现有失败停在本会话的 Electron/NSIS 执行环境；未以修改产品去绕过。
2. **正式签名**：没有可用公信发布者证书（代码签名私钥/云签名账户由发布方持有），本轮只验证自签测试链；正式 `signing:check` 未通过，不消除 SmartScreen，不能把测试证书或 `UnknownError` 写成发行签名。
3. **W8 余项**：本轮的存储/操作/回执/outbox 真实 SQLite 用例通过，但真实 GitHub PR/webhook 外部副作用未知结果的恢复仍无端到端证据；不宣称 W8 完成。
4. **W9–W11 声明能力**：本轮未取得 Windows 真机冷/热启动、长会话真实性能、真实构建的 bundle 预算实测；W10 `DiagnosticsReportBuilder` 的 `otlp` 仍为 `disabled` 无真实导出链路，W11 插件隔离/不可信插件的真正执行边界仍未被本轮验收覆盖。不能据头部历史“已收据”文字推导这些完成。
5. **CI**：推送后 GitHub API 查到本提交对应 Actions run `51702877827` 结论为 `failure`（未取得可信失败步骤归因），不宣称 CI 绿或与远端源码/制品完全重装同步。未执行且明确不要求 24 小时浸泡，不把短时有界验证写成 soak 通过。

以下为历史记录，保留原文；其中较早的“通过”不得覆盖上述未取得证据的范围。

## 实施进度

| 工作包 | 状态 | 已交付 | 仍需验收 |
| --- | --- | --- | --- |
| W2 浏览器与桌面认证会话 | 自动化完成（2026-12-18） | fragment 一次性 bootstrap、opaque HttpOnly 会话、查询令牌拒绝、SSE Cookie、daemon 受控传递、Electron 主进程 header 注入、真实 `serve` 冒烟 | 真实桌面 GUI 冒烟与发布安装包验收尚未执行，不能记为发行完成 |
| W1 工作区所有权与会话租约 | 自动化完成（2026-12-18） | 工作区单 owner、read-only 白名单、跨进程会话单飞、fencing/心跳、切换先取新锁、构造/关闭释放、真实子进程与崩溃接管判据 | 真实桌面与 CLI 双进程发行验收尚未执行；CLI 写入代理留后续项 |
| W3 结构化错误、关联 ID 与请求生命周期 | 核心与领域迁移自动化完成（2026-12-18） | 契约错误目录、`AppError`、HTTP/JSON-RPC/WS/嵌入统一错误数据、requestId/traceId/traceparent、超时/断连信号、客户端结构化消费、子进程 trace 字段；工作区、会话、交付、协作、影响分析等 RPC 运行域全部迁移到稳定错误码，并以静态门禁只允许启动边界保留裸 `Error` | 143 方法显式超时/取消策略随 W5 schema 生成；持久化操作 ID 与结果未知核对随 W6 完成，不能记为 W3 整包完成 |

2026-12-18 验证收据：`npm run verify` 全链通过；前后端判据 278 文件 / 1314 用例通过，桌面 58 条通过，真实 `serve` 冒烟验证 fragment bootstrap、一次性交换、Cookie RPC、原生内核加载、`X-Request-Id`/`X-Trace-Id` 回传与结构化 `method_not_found`，并新增 W3 的 HTTP/嵌入错误 parity、超时/断连生命周期、受控子进程 trace 字段与 RPC 运行域裸 `Error` 白名单门禁。上述结果不等于真实桌面 GUI、签名安装包或发行后升级验收。

### 2026-12-24 W11 模型凭据 DPAPI 托管、更新排队与失败关闭

- **W11 模型凭据宿主 Vault 回退（提交 `ae0f48e`）**：`SecretProvider.openHost` 成为真实后端的单一装配口：Windows 的 DPAPI 仍优先，显式注入的既有 `VaultPort` 经 `VaultSecretBackend` 回退；未注入 Vault 时不在凭据层自建。`ModelCredentialStore.openOsDpapi`、`ServerServices`、`CliServerCmds` 与 `CliBuildConfig` 共用此入口；CLI serve 在模型装配前只建一次 Vault 并同时交给保险库 RPC 与模型凭据边界。`AppServerOptions.managedSecrets`/`AttestKernelInput.managedSecrets` 供宿主注入已完成的安全提供器，`AttestKernelInput.vault` 同时注入保险库 RPC 与回退。关闭时释放句柄、关闭托管提供器的两个后端；禁用模型覆盖时仍关闭交管提供器但不读取、不写引用；构造/启动失败和正常退出按各自所有者清理。新增 `tests/W11VaultCredentialIntegration.test.ts`：真实 `CryptoVault` + `JsonFileKv` 的 AES-256-GCM 密文（iv:cipher:tag，非明文/原始密钥）、真实嵌入宿主 loopback 模型调用携带解密后的 Bearer、重启后由全新 Vault 解密、篡改认证密文后结构化 `unavailable` 且零匿名请求、恢复密文后可读，以及撤销配置后真实删除 KV 密文；内部明文句柄最终为 0。`W11ModelCredentialIntegration.test.ts` 与 `W11SecretProvider.test.ts` 在最终源码相邻回归 22 条通过。真实 `dist` CLI 子进程（显式 opt-in，仅 Windows）从真正 DPAPI 封存的设置读取模型引用，CLI serve 通过 OS→Vault 回退真实提取仅存在 Vault 中的模型密钥，环回端点收到正确 Bearer；释放 RPC 与 `/readyz` 后父进程通过控制通道发 shutdown 并关闭 stdin，子进程完成 11/11 关闭阶段并自然退出 0，未遗留子进程。上述真实 Vault 定向套件 3 条通过；实际源码收据为 `verify:static` 六步通过、`verify:fast` 后端 25 / Web 20 / contracts 8 共 53 条通过。真实 Vault 覆盖是 CryptoVault/JsonFileKv 与宿主回退，不是外部 Vault 服务或新的云托管；Windows 上新写入的自动引用仍优先写入 DPAPI，Vault 是既有引用的回退；`EnvVault` 仅作真实进程会话回退，不是持久加密；保留内核将设置字段 DPAPI 封存的行为，kv 的键是 Vault 条目名而非明文字段。最终 `npm run build` 的原子换入在运行进程的 Windows `EPERM` 下失败（旧 `dist` 保留，唯一差异是 `ServerServices.js` 一行注释）；生产 CLI 实测使用的是成功构建的同码 `dist`（该差异不改变可执行语义），不宣称最终重建原子换入通过。推送后 GitHub `commits/main` 为 `ae0f48e8bd3db0cf290240f54a1bd764b50c2b68`，对应 Actions run `51554685561` 为 `completed/failure`，jobs API 返回 0，失败原因未辨；未将本地静态、定向或 fast 结果冒充远端 CI 成功。整目标仍未完成：插件隔离、完整 W8 恢复/旧聚合移除、W9 真实设备探针及桌面打包等仍待验收；用户已取消 24 小时浸泡项，不将其作为工作或验收项。
- **真实托管与重启读取（提交 `637955c`、`8d29626`）**：Windows DPAPI 真实密文存储只在生成与读取路径可用时启用；模型顶层与厂商 Key 经 `SecretProvider` 短期句柄解析，配置和 API 视图只保留或打码引用，不让密文或引用充当 Bearer。验证包括真实临时 DPAPI 文件读写/重启/删除不可达密文、损坏校验失败回滚、并发更新按序提交、保存失败后旧引用仍可解密而本次新建密文清理、真实 loopback 模型流式回合、`/models` 管理引用探测及本次 doctor 后的统一探针失败分类；请求确含解密后 Bearer，释放后的参与者句柄计数为 0，状态与错误不含明文、引用或底层解析文本。实现边界：模型 Key 的这份接线不等于 OIDC、webhook SecretVault、GitHub 或插件隔离已完成；Vault 回退、嵌入方禁用模型覆盖时的兼容路径和真实公网厂商尚未逐项验收。
- **配置更新顺序与回滚（提交 `f5e6bd1`）**：`ServerConfigStore.update` 串行执行异步 DPAPI 准备与持久化；候选提交时重新合入同步工作区变更，`persist()` 失败恢复先前覆盖与清除状态并丢弃本次新建引用。真实 DPAPI 回归覆盖并发更新、同步保存抛错以及准备期间新增工作区的留痕；不声称跨进程写锁或故障注入覆盖所有磁盘断电情形。
- **探测不可用凭据的 fail-closed 与 doctor 迁移（提交 `a6da6dd`、`718d569`）**：缺失、损坏、无凭据宿主或后端失败的模型引用返回结构化不可用状态，不查询匿名端点、不让整个厂商列表或 `cacheProbe` 失败丢项、不泄漏引用。doctor `--probe-model` 改走真实分层且经 DPAPI 解密的配置与已配置厂商覆盖，通过一次性句柄真实 GET `/models`，成功后释放；损坏密文返回结构化失败，恢复后仍可探测。针对性执行真实 DPAPI 回归、普通引导、探针边界与文案门禁；官方 `verify:static`、`verify:integration` 与 `verify:process` 在该批之后的 `a6da6dd` 实际跑过并通过（doctor 是随后提交，最终定向套件及 `verify:fast` 另过，未在 `718d569` 重跑整条 process）；`release:check:strict` 已通过，单锁迁移的提交为 `42d690f`/`5713134`。**仍未完成/未取得收据**：公网真实厂商、完整 `verify:web`/正式桌面 GUI/签名安装包、GitHub CI 的成功结果（最近 public verify runs 报 failure 且匿名 jobs 0，根因未定）、以及当前在途 24 小时浸泡的最终结果（未到时或未产出报告前不记通过）。本批文档不是发行完成或 W4–W12 全量验收声明。
- **W11 OIDC CLI 登录中间态迁移（提交 `7c393b8`）**：`auth login`/`auth callback` 改为通过 `SecretProvider` 将完整 state、PKCE verifier、nonce 和可选 client_secret 存成 Windows DPAPI 保护的一枚凭据，旧 `auth-state.json` 在新登录写入前 fail-closed 退役；加载后立即释放句柄，回调成功清除受保护条目，损坏/过期/缺失时拒绝且不再请求 token 端点。验证：真实 Windows PowerShell DPAPI 密文文件、真实 `openid-client` discovery/JWKS/token 交互、RS256 签名 `id_token` 的 PKCE S256、nonce、state 防重放检查及篡改/过期负例；`tests/W11ModelCredentialIntegration.test.ts` 11 条 + OIDC/SecretProvider/OS store 邻接 18 条实跑通过；`verify:upgrade`、`verify:static`、`verify:fast` 在相应改动后通过。上述只验收 CLI 中间态存储，不代表 Enterprise OIDC 全部消费方（如 web/服务端会话、token/JWKS 等）已完成迁移；真实外部 IdP、完整 web/桌面 GUI、签名安装包和 GH CI 仍未验收。本地 24h soak 进程仍在运行，尚无完成报告，不作通过声明。该收据推送后仅文档再提交，不改变实际源码验证范围。
- **W11 GitHub 协作凭据迁移（提交 `6d12ed9`）**：协作服务的 `github.connect` 不再把 token 只留在宿主内存，而是经 `SecretProvider` 写入独立 Windows DPAPI 文件 `credentials/github-connections.json`；协作 SQLite 仅保存宿主校验的 `githubcred.…` 不可变引用，`DeliveryService` 在同一宿主项目作用域间共享该凭据存储。PR 同步、发布及合并只在一次性句柄有效期内解析 token（API 请求和 push 凭据均在句柄作用域内）；删除连接、替换引用、存储失败、密文缺失/损坏分别校验且不泄漏 token/引用，暂时后端失败不破坏可恢复绑定。真实回归使用 Windows DPAPI、真实 SQLite 重启与真实 Git 仓库/协作服务，检查连接的认证头、重启后持久绑定、断开无请求、损坏无请求与恢复后可同步；本轮新增 2 条通过，邻近真实 OIDC/模型/SecretProvider 共 31 条通过；`verify:static`、`verify:fast` 重跑通过（一次并发运行中的模块图超时单独重跑全层后通过），`typecheck:backend`/`typecheck:web`/`typecheck:tests`、`arch:modules` 通过。范围仍是 GitHub REST/PR+push 凭据；GitHub webhook 签名秘密、Enterprise OIDC 会话/令牌、真实外部 GitHub 副作用与重放恢复、不可信插件隔离、完整 GUI/签名安装仍未完成，不作整目标验收。24h 浸泡按用户最新指示不再作为后续工作或验收项。
- **W11 GitHub Webhook 签名密钥迁移（提交 `e53b91c`）**：`webhook.configure`/`webhook.disable` 异步暂存、替换、撤销 `WebhookSecretStore` 中的真实 Windows DPAPI 密钥；协作 SQLite 新增 `collaboration_webhook_credentials`，只保存宿主校验的 `webhookcred.…` 不透明引用。`DeliveryService` 在宿主项目作用域间共享同一个 webhook 密钥库，独立的 `credentials/webhook-signing-secrets.json` 不依赖 GitHub API 登录；旧旁置密钥文件 `CollaborationSecretVault` 及仅覆盖该旧格式的 `CollaborationSecretVaultJson` 测试删除，不再是生产或测试路径。签名与轮换哈希在一次性 `SecretProvider` 句柄中验证，成功/消费者抛错后立即释放；配置写入串行、台账提交失败恢复旧绑定并清理未发布密文，后端写失败不改变旧台账；真实 DPAPI 损坏保留可恢复绑定并 fail-closed，缺失启用新配置不会静默顶替；仓库远端身份变化/停用时撤销旧绑定。`tests/W11WebhookCredentialIntegration.test.ts` 2 条真实 DPAPI 回归（经量子服务/环回 HTTP/真实 HMAC、重启后签名、错误密钥、损坏恢复、轮换、禁用）与 `W11GitHubCredentialIntegration.test.ts` 2 条、`CollaborationGovernance.test.ts` 10 条末次共同运行 **14 条通过**；`verify:static` 六静态步骤、`verify:fast` 三层 13 文件 53 条在最终代码状态重跑通过。`CollaborativeDelivery.test.ts` 全跑 13/14、自动修复用例在重负载下达到既有 120 秒测试轮询上限，单独重跑通过，其他场景不因此记为全绿。**未完成边界**：Vault 回退宿主装配与实际外部 Vault、Enterprise OIDC 服务端会话/令牌、插件隔离沙箱、真实 GitHub 外发副作用恢复/旧协作聚合删除、完整 GUI/签名包与可用远端 CI；已有旧旁置 Webhook 文件不做自动迁移，需重新配置签名密钥。这不是整目标验收声明。
- **推送与 CI 实际状态**：源码与验证收据提交 `5db60e7` 已推送；`git rev-parse HEAD`、`origin/main` 与 GitHub `commits/main` API 当时均为 `5db60e77e9a9a0352b88f47d3e7ad8054d005cee`。该提交对应 Actions run `51536411410` 为 `completed / failure`，原因未定；本地静态与定向验证不替代远端 CI 成功结果。本行仅记录当次观测，后续文档收据会另提交，不改变源码验证范围。

### 2026-12-24 W8 移除旧协作聚合 RPC，成员网关与 Web 改用独立 scoped 方法

- **删除的兼容面（实现提交 `7283bd6`，GitHub API 实测已推送到 `main`）**：删除旧 `delivery.collaboration` 方法注册、`DeliveryModule` 唯一旧路由和 RPC 清单/参数/协议中的条目；`DeliveryModuleDependencies` 只保留 `project`。移除 `CollaborationService.dispatch`、`CollaborationInput.command` 与 `CollaborationCommandValidator.legacy` 三个旧入站。独立方法仍为 33 个，内部语义 `op` 仅用于审计与分发，不作为客户端字段；RPC 方法总数与文档/快照同步为 **181**。协议快照有意以 `--allow-breaking` 再生，不声称与旧聚合协议兼容。
- **成员与 Web 接线**：成员 `POST /api` 只接受 `{ method, params }` 并由同一 scoped 校验和权限入口处理；旧 `op`、未知方法或原型名被拒绝。Web `DeliveryTab`/Controller/传输改用 `COLLAB_RPC` 中的独立方法；控制器只发送方法 schema 接受的上下文字段。控制器发现的 scoped 入参/校验缺口一并补齐：必填 `id` 与 `snapshot` 字段参与运行时校验与字段清单，可选的 `version` 仅对声明它的方法开放（含 `team.start/stop`），并保持 `orderVersion` 等已声明字段。`GenerateRpcClient` 对协作方法直接读取生成的 `RPC_PARAM_SCHEMAS`，减少手写入参漂移面。
- **真实回归与边界**：重新生成 RPC 方法、参数、类型化客户端和协议快照，`contracts:check`、六份 TypeScript 类型检查、`verify:static`（模块图/kernel/release/docs/typecheck/未使用出口）与 `verify:fast`（后端 25、Web 20、契约 8）通过。真实多仓库协作套件 14 条（含双仓库执行/验收/重启、修复、撤销与目录权限）以及真实 DPAPI GitHub/Webhook 套件共 4 条通过；修改的是测试夹具的调用入口（`tests/helpers/scopedCollaboration.ts` 仅用于测试把语义夹具迁移到对应 scoped 方法），没有用伪造外部请求代替真实 Git、SQLite、DPAPI 或环回。定向 scoped validator/状态/协议派发/Web 传输共 38 条通过；旧聚合在真实 dispatcher 上被证实为 `method_not_found`。**未做**完整桌面 Electron/签名安装包或实际浏览器 GUI 端到端、发行后外部实例升级、以及 24 小时浸泡；本批不关闭 W8 的持久化/外部重放恢复等全部验收，也不等于 W4–W12 整包完成。

### 2026-12-23 W4 显式保留清理与 W6 操作幂等键工作区隔离

- **W4 保留清理（提交 `57d7ef9`）**：`SqliteDatabase.prune` 已有终态操作事件、过期幂等键、已发布 outbox 的保留策略，前轮 `StorageRuntime.prune()` 只有接口没有运维入口；真实 SQLite 探针显示 `OperationsRepository.start` 插入幂等键从未写 `expires_at`，所以过期键清理永远清不到。现新操作的幂等键写入 30 天 `expires_at`；`StorageMaintenance.prune()` 作为显式运维操作在存在 live workspace owner 时拒绝（复用现有 owner 扫描与结构化冲突错误），否则通过 `StorageRuntime.prune()` 清理并返回计数；`StorageCommand` 的 `storage prune [--home]` 及帮助已接线。`StorageRuntime` 的只读实例不执行 prune；运行中/未终态操作、未发布 outbox、审计记录、对象引用不触碰；不增加定时 GC 或自动清理。清理后过期幂等键依赖仍保留的 `operations` 行(workspace/kind/key 唯一)继续拒绝重放，旧键不会因删除幂等行而获得新操作。验证：`tests/StorageRecoveryContract.test.ts` 5 条通过，其中新增真实 SQLite 清理、重开校验与持有 owner 拒绝/释放后执行、备份后完整性通过 1 条；`tests/UpgradeSoak.test.ts` 3 条、既有四份存储恢复契约全部通过。
- **W6 跨工作区幂等键冲突（提交 `39664ae`）**：真实双 workspace SQLite 探针确认，`OperationsRepository.start` 以 `operation:${kind}` + key 为主键查 `idempotency_keys`，在 workspace 身份校验后没有按 workspace 查现有记录；同一 kind、同一 key、同一 input 在第二个 workspace 直接命中第一工作区的操作（`created:false`），不同 input 则错误 conflict。现在新幂等键 scope 为 `operation:<workspaceId>:<kind>`，并新增私有 `findIdempotency` 先查新 scope，再保留旧 `operation:<kind>` 的兼容查找，但要求 JOIN `operations` 核对 `workspace_id`；旧行只允许归属 workspace 重放，不向另一 workspace 暴露、不阻止另一 workspace 创建。输入摘要校验、幂等键有效期、已入队事件/outbox、读隔离不变。验证：`tests/OperationsLedgerContract.test.ts` 新增真实同一 key/input 跨工作区、双 workspace changed-digest conflict、旧 scope 行归属方重放、第二个 workspace 使用同名旧 key 不串读共 **6 条全部通过**；与 `StorageRecoveryContract.test.ts` 5 条、`UpgradeSoak.test.ts` 3 条定向回归合计 **14 条通过**。
- **时序回归与收口（提交 `c050bf6` 后本批）**：`npm run verify:layers` 跑到 `process-backend` 时，`CollaborativeDelivery.test.ts` 的真实双仓库用例在 120 秒轮询限时内未结束（其余 42 条通过）；单独重跑原用例 93/136 秒通过，证实为真实 Git 场景执行时间压力而非业务失败；将测试的 `ready` 轮询上限改为可配置默认 240 秒（仅测试，不改生产状态机/超时），提交 `4ec1c51`。最终 `npm run verify:static` 通过（六工程 typecheck、docs、knip、模块图、内核边界；W12 单锁迁移仍按设计 DEFER），`npm run verify:fast` 三层 **13 文件 / 53 条**通过（backend 9/25、web 3/20、contracts 1/8）。本轮定向执行存储/操作/升级 soak 14 条、影响报告相关 23 条与 AppText 覆盖等通过；未重跑最终全量 suite、process/web/desktop-official 或 24h soak。
- **仍未完成的外部/长期验收**：W12 单根 `package-lock.json` 单锁迁移与干净副本 `npm ci`/打包未执行，`release:check:strict` 仍 DEFER；真实 GitHub CI 工作流未在远端运行、真实桌面 GUI/签名安装包未验收；24 小时浸泡未运行；W11 的 SecretProvider 宿主注入、OS 凭据库/全消费方（模型/OIDC/webhook/GitHub）迁移与不可信插件隔离沙箱未完成；W8 真实 GitHub PR/webhook 外部副作用恢复与旧 `delivery.collaboration` 聚合删除未完成；W9 的真实设备冷/热启动与长会话性能预算探针未完成。文档中的全量历史收据不代表这些项本轮已完成。

### 2026-12-23 W12 快速分层门禁与 Node 运行方式恢复正常

- 本地 Node 24.22 按仓库脚本运行 `npm run verify:static` 时，`RunVerificationLayer.ts` 导入带参数属性的 `ReleasePackageSet.ts`，被 Node 默认 strip-only TypeScript 处理拒绝；同一 runner 的分层命令和 CI 也没有显式启用 transform-types。现所有调用 `RunVerificationLayer.ts` 的 npm 脚本、夜间与官方验证工作流统一传 `--experimental-transform-types`，与仓库其它 `.ts` 脚本运行方式一致；未改 runner 的业务逻辑、分层目录和超时。
- 修复 transform 后可执行 `fast` 层，并暴露三条被遮蔽的自动化回归：`ContextCompactionService` 新增的“事件序号无效或已到上限，未写入压缩游标。”缺英文分片；`ImpactReportStore.dismissalOf` 仍抛裸 `Error`；三个工作区 junction 边界判据夹具在缺符号链接能力时直接跳过且没有强制开关。已补英文词条、把持久豁免损坏统一为本文件既有的 `AppError('internal', effect='none', 影响报告豁免记录损坏)`、并给三个夹具加 `ATTESTKERN_REQUIRE_SYMLINKS=1` 牙（缺能力时抛原错，不伪造通过）。`RequireSwitches` 门禁同时收紧为 `requireEnv` 调用必须带字面量 `ATTESTKERN_REQUIRE_*` 名称，避免任意同名布尔辅助调用免责；`skipUnlessRequired` 既有语义和未知能力回落保持。
- 验证：`npm run verify:static` 通过（release-static 仍因 W12 单锁迁移未完成按设计 DEFER）；`npm run verify:fast` 三层 13 个测试文件 / 53 条通过（后端 9 文件 25 条、web 3 文件 20 条、契约 1 文件 8 条）；`npm run verify:integration` 通过（integration-core 6 文件 22 条、integration-delivery 3 文件 30 条、生成物校验 1 步）；`npm run verify:soak` 100 周期真实 SQLite 重开/恢复通过、`npm run verify:upgrade` schema 1→3 升级/备份恢复/未来 schema 拒绝通过；`npm run verify:layers` 的执行到 process-backend 时 6 文件中 `CollaborativeDelivery.test.ts` 的双仓库真实 Git 用例在 120 秒限时内未完成（其余 42 条通过），单独重跑该用例 93 秒通过，属时限内不稳定，不能算整层通过。定向 `WorkspaceChangesJunctionBoundary`、`WorkspaceSearchJunctionBoundary`、`WorkspaceTreeJunctionBoundary` 共 8 条通过，`ATTESTKERN_REQUIRE_SYMLINKS=1` 下同一批 8 条也通过（Windows 创建 junction 可用时不会跳过）。未运行 24 小时浸泡、桌面 GUI/安装包或 GitHub CI。

### 2026-12-23 W10 厂商探测请求拒绝重定向，不绕过 SSRF 边界

- `ProviderProbe.fetchModelsEndpoint`（GET `/models`）与 `probeViaChat`（POST chat）原先只对初始目标调用 `SsrfGuard.assertNotSsrf`，随后 `fetch` 采用默认跟随重定向；真实本地 HTTP 服务探针：初始 `127.0.0.1` 洞过而一个直接请求 `http://localhost:<port>/private` 被判禁止时，307 重定向仍被跟随，`fetchModelsEndpoint` 及 `probeProvider` 返回重定向目标里的模型数据。`probeViaChat` 的三次重试同样可被每个 307/308 转往不可直达的目标。现在两处实际传输调用都显式 `redirect: 'error'`，与既有 `GitHubDeliveryClient` 相同；被拒重定向不再请求目标，GET 仍抛既有的结构化 `unavailable`，chat 保持三次 POST 尝试并保留 `网络不可达` 结构化失败。校验仅在发送前进行，不宣称有通用 DNS 重绑定或连接层防护。
- 新增 `tests/ProviderProbeRedirectBoundary.test.ts` 2 条通过：用真实本地 HTTP GET/POST 与 307 响应验证直接目标被 SSRF 禁止时，两个探测入口和 `probeProvider` 都不会命中 `/private`，只对被放行的原源站发请求，未泄漏上游标记或 Key，模型端点拒绝重定向不算有效清单；受控 transport 验证 GET 及每个 POST 重试都传 `redirect: 'error'`、结构化失败保留且不请求被禁止目标。与 `tests/ProviderProbeResponseShape.test.ts` 4 条合计 **6 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只改该探测器的请求重定向选项及真实/受控传输回归，不改 SSRF 地址与域名策略、模型响应形状净化、重试次数、超时、CLI/UI、内核适配器或其它网络客户端；未做真实公网、DNS 重绑定、跨主机自动重定向或发行端到端实测。并行在途配置、关联服务及移除测试文件在任务开始时已被前轮外部提交一起纳入，本任务保留现状，不覆盖额外修改。

### 2026-12-23 W10 长寿命凭据句柄分段定时不在溢出时提前失效

- `SecretHandle` 接受任意正有限 TTL 并将整个 TTL 直接交给 `setTimeout`。真实 Node 探针：30 天（2,592,000,000ms）触发 `TimeoutOverflowWarning`，超过 32 位上限会被 Node 静默钳成约 1ms；定时回调并不在 2^31−1ms 上限处重排，存在定时器提前清掉仍应有效句柄的路径。现在用私有 `#scheduleExpiry` 把剩余时长拆为不超过 2,147,483,647ms 的段，段到期仍按注入时钟判断未到期才继续；普通 TTL 保持原剩余时长调度，每段使用 `unref`，取消或释放后回调与下一次调度失效，惰性 `use/metadata` 到期检查与无效 TTL 拒绝保持原样。
- 新增 `tests/SecretHandleLongLifetime.test.ts` 3 条通过，以受控定时器避免实际等待数天，验证 30 天 TTL 首段封顶、第二段余量及在真实 `SecretProvider` 中到期前可用／到点释放并移除登记；验证上限本身、加 1ms 与多段长寿命段长均为正的有限上界且只在原到期点释放；验证手动 `dispose` 清除其真实 pending timer，过时回调不能二次释放或续排。与 `tests/W11SecretProvider.test.ts` 11 条合计 **14 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只修短期句柄的定时调度，不改 TTL 校验、密钥明文私有字段、后端路由/脱敏、消费回调或审计/配置；未实测数天墙钟或真实 OS/Vault 后端长期驻留（使用可控计时器与内存后端）。实现修改及三个并行在途文件随后被工作区外的提交 `8fc4efafb5782e3db3f1de6f8565232d9c6e1e56` 一并提交（该提交非本任务按文件提交，未改动其内容）；本任务只追加回归与收据，不改写该外部历史。

### 2026-12-23 W10 仓库路径守卫保留工作区内以点开头的合法文件

- `RepoPathGuard.resolve` 原在 `relative(workspace, absolute)` 后检查 `rel.startsWith('..')` 来拒绝父目录，但工作区内 `..draft.txt`、`...keep.txt`、`..notes/inner.txt` 的规范相对路径也以两枚点开头。真实临时目录探针确认：这些合法文件都被报 `forbidden`／`路径越出仓库范围`，导致对应的 diff 审查 stage 和行内评论被阻断；实际父目录仍应拒绝。现在只把 `..` 本身或 `../`、`..\` 开头视为父目录段，保留绝对路径、盘符和空结果的检查以及既有报错契约。
- 新增 `tests/PathGuardLeadingDots.test.ts` 1 条通过：真实工作区根和兄弟目录中验证 `..draft.txt`、`...keep.txt`、`..notes/` 两种分隔形式合法、原位点段规范化的结果、实际父目录和相邻兄弟路径被拒、绝对路径仍校验失败；经真实 `DiffReview.stageFile` 仅 stage `..draft.txt` 而不动兄弟目录，且 `DiffCommentStore.add/list` 保留合法点开头路径和备注。与 `tests/DiffCommentStoreValidation.test.ts` 3 条、`tests/DiffReviewHunkOperations.test.ts` 3 条合计 **7 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只修正此仓库内相对路径守卫的父段判定，不更改命令执行、Git 路径语义、真实链接解析、SQLite/JSON 评论读写、其它文件 API 或 UI。验证限于 Windows 绝对工作区下临时目录真实 Git 服务和评论存储，未做跨平台非 ASCII 或符号链接验收；并行在途配置、关联服务及移除测试文件未暂存、未提交、未覆盖。

### 2026-12-23 W10 审计 CSV 特殊字段的裸回车不再破坏记录边界

- `AuditExporter.csvCell` 的既有 CSV 转义只检查双引号、逗号和 LF，漏了裸 CR；实际格式化器探针确认 `actor: "ret\rurn"` 会不经引用直接落进 CSV，使 RFC 4180 字符读取器看到一条记录内的裸 CR。同一单元格的裸 CR 与 LF 混排时也会命中 LF 而被引用，因此原先只有含裸 CR 但没有 LF 的单元格失真。现在将 CR 纳入仅 CSV 的引用条件（JSON/TSV、四列布局、既有逗号／引号／LF 转义及字段值保持），不改写单元格，也不改变记录分隔符。
- 新增 `tests/AuditExporterCsvBoundary.test.ts` 2 条通过：以小型 RFC 4180 字符读取器回放实际 `formatAudit('csv')`，对裸 CR、CRLF、LF、逗号、双引号、组合特殊值、制表符及首尾／单独换行验证回车只在引用单元格内、仍有表头加一行一记录且字段原值保留；JSON/TSV 参考输出与现有行为一致。以真实 `AuditSink` 写入含裸 CR 的 actor、关闭重开读取并按类型/会话过滤导出，核对特殊字段随正确事件保留、选中记录完整且不混入其他会话。与 `tests/AuditExporterLimitSummaryBoundary.test.ts` 3 条、`tests/AuditReviewFix.test.ts` 4 条合计 **9 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：仅修复审计 CSV 导出的回车引用规则并增加回归，不修改 CSV 记录换行、JSON/TSV 导出、审计写入/链验证、查询过滤或 UI；未做 Excel 实机导入、真实大文件导出或端到端验收。上一轮 GitHub 字节上限提交本轮已重试推送成功，`ls-remote` 核对远端 `main` 与当时本地 HEAD 一致。并行在途配置、关联服务及移除测试文件未暂存、未提交、未覆盖。

### 2026-12-23 W10 GitHub 交付响应流在四百万 UTF-8 字节处截停

- `GitHubDeliveryClient.call` 原先仅把可能缺少准确 `content-length` 的整段 `Response.text()` 读完后才按 JS 字符串 `length` 判断四百万上限。真实 `Response` 探针复现：150 万个中文的响应体为 4,500,014 字节、仅 1,500,014 个 UTF-16 代码单元，仍通过上限并进入 JSON 解析；分块超量响应在最终判断前已被全部读取，未取消读取流。现在以该上限作私有 `MAX_RESPONSE_BYTES`，在字符解码前累计流分片的 `byteLength`；超限即取消 reader 并返回既有 `internal`、`effect:none`、不可重试的 `GitHub response too large`（不携带上游正文），取消失败不替换该错误；读完成按 UTF-8 分片解码并拼回原文本，清除 reader 锁。声明的超限 `content-length` 在读取正文前取消响应体；恰好等于上限的合法 JSON 保持可读（原先按 `>` 的边界保留），现有空响应返回 `{}`、格式错误及 HTTP 状态映射保留。
- 新增 `tests/GitHubDeliveryResponseBounds.test.ts` 3 条通过：以真实 `Response`/流验证 4,500,014 字节的中文 JSON 不再绕过、1.5MB ASCII 内容与恰好 4,000,000 UTF-8 字节的 JSON 可读；验证分片超限只取消一次且取消 reject 不改变固定错误；验证声明超限不增加客户端取片且会被取消、坏 JSON 不含上游正文标记、空响应保持 `{}`。与 `tests/CollaborationRemote.test.ts` 3 条、`tests/CollaborativeDelivery.test.ts` 14 条合计 **20 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只修该 GitHub adapter 的响应体读取/取消与字节计数，不改分页次数、GitHub API 协议、Token 使用、协作业务状态或内核；真实 HTTP 网络传输、畸形 `content-length`、编码炸弹和端到端发布未实测。超限时此前已收到的响应头及流预取仍可能存在，取消/释放不等同于撤销对端已发送的字节。

### 2026-12-23 W10 trace 自省并发加载不覆盖已投影的新帧

- `SessionTraceService.load` 原先每个并发调用各自 `await events()`，再写入各自的 `TraceCell` 并 `install`；`install` 仅在首次按 id 建立投影器，之后保留旧闭包，所以后返回的旧 cell 不仅可能成为之后加载的起点，还不会更换已存在的投影器。真实服务探针可复现：已预热会话同时发起两笔刷新，后启动的已读到 tool 帧并完成，先启动但较晚返回的加载把 user 旧快照写入 cell；此后 `read` 仍读 tool 闭包，与 cell 分叉，下一次普通刷新无法纠正。冷启动两个加载也能因子完成顺序导致投影陈旧（旧结果最后返回才被投影，但新结果已进另一 cell）。现在同会话尚未完成的整次加载共享一个 Promise，调用不再重复读档且只有该次加载的结果能安装；完成后清掉本次登记，下一次新调用正常重读，因此后一次完成的新帧拥有最高优先级。失败/不存在仍按 0、结构化读取结果不变，失败后可重读，其他会话独立且与最多 16 个缓存会话的容量/淘汰顺序保持。
- 新增 `tests/SessionTraceConcurrentLoads.test.ts` 3 条通过：以可控的异步事件源对真实服务验证冷启动合并、完成后可刷新、之后的下一次刷新能够替换先前投影且 `limit`/`kind` 仍生效；验证失败由同一批调用共享且只记一次、不登记缓存，下一次同会话成功恢复；验证不存在的会话不落缓存、不同会话不合并、按完成次序保持有上限的缓存淘汰。与 `tests/RuntimeObservabilityW10.test.ts` 20 条合计 **23 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过（实跑记录见本轮提交）；未重跑全量套件。
- 边界：只改 `SessionTraceService` 的同会话进行中加载共享与释放，不改内核 `ReadonlyTraceReader`、只读投影或事件存储/失效入口、其他会话隔离和容量常量。未实现由外部写入触发的 trace 失效、跨实例协调或 HTTP/CLI 端到端验收；普通刷新只在下一次调用开始时取得新数据，不是实时订阅。并行在途配置、关联服务及移除测试文件未暂存、未提交、未覆盖。

### 2026-12-23 W10 旧版交付台账结构损坏按内部证据损坏错误上报

- `DeliveryRepository` 的旧 JSON 取证口径原先只区分 JSON 语法损坏和可恢复备份；真实仓库探针写入结构非法的快照时，`DeliveryStoredState` 的字段校验抛 `validation_failed`，经构造和已启动实例的命令路径直接外泄为可定位的行内校验文案（如空验证命令、非法并发、非法交付单标识）；其他损坏则保持既有内部错误。现在统一经私有 `ledgerFailure` 将 `validation_failed` 且 `effect:none` 的已落盘形状拒绝归一为内部 `Malformed persisted delivery ledger`（`effect:none`），无 AppError 的拒绝同为结构化内部错误；JSON 语法及 DTO/回执解析、底层 I/O/失败传播和有效备份恢复语义保留。快照仍然只读验证；拒绝时原字节留存，有效备份仍与已修复的未损坏主文件同样可恢复并隔离原证据，不执行变更回调。
- 新增 `tests/DeliveryLedgerShapeErrors.test.ts` 2 条通过：真实 `DeliveryRepository` 快照变异覆盖根/订单数组对象及空项、负序号、非法标识、空验证命令/清单、非法并发、空任务/计划项和带标记的错误字段，经失败构造和已启动仓库命令入口只接受现有结构化内部损坏错误，主文件原字节未改、不触发回调、无有效备份时不留隔离件；验证有效备份恢复保留主文件原字节与备份并仍可读，合法的回放回执若含坏项仍保留 `Malformed delivery command receipts`。与 `tests/DeliveryLedgerJsonBoundary.test.ts` 2 条、`tests/DeliveryCommandReceipts.test.ts` 2 条合计 **6 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：仅修改旧版 `DeliveryRepository` 的读取错误归类和回归；不更改 SQLite 路径、落盘格式、备份策略、正常命令校验/入口、锁/恢复流程或 UI。此轮对真实仓库模块做了定向/结构探针，未做进程崩溃注入、并发锁实测或端到端验收；并行在途配置、关联服务与移除测试文件未暂存、未提交、未覆盖。

### 2026-12-23 W10 会话读档缓存并发失效不回填旧帧

- `SessionEventsCache` 原先在未命中时直接 `await loader()`，读回后无条件写缓存；失效仅删当前缓存条目，没有约束已经起飞的异步读。真实模块的受控探针复现：旧读尚未返回时，回退/压缩/检查点回滚等调用方 `invalidateEventsCache`，新读得到新历史后，旧读返回会把旧帧重新写回，下一次读取仍拿到回退前的事件；同一会话并发冷读也各自调用 loader。现在以待定读 Promise 合并同一会话的并发未命中，只有当前登记的读回才可登记缓存（并冻结快照）；单会话失效清除对应条目及待定项，全局失效清理所有待定项，读引申的失效由后续新读重新加载。旧调用仍拿到自己读到的快照，但它不能覆盖新结果；失败/拒绝的读不缓存，后续可重试。
- 新增 `tests/SessionEventsCacheInvalidation.test.ts` 3 条通过：以手工等待的 Promise 确定性地复现单会话失效后「旧慢读晚于新读返回」，核对新旧调用各自的结果、下一次命中保持新帧、不误清无关联会话；复现全局失效和失败重试；核对并发冷读共用一个冻结结果、TTL 到期后刷新以及命中刷新 LRU 的 4 条容量边界。与 `SessionEventsCache.test.ts` 3 条、`ThreadPageLimitBounds.test.ts` 3 条、`ThreadGetDefaultLimit.test.ts` 2 条合计 **11 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只修 `SessionEventsCache` 的待定读记账、失效与缓存登记，不改事件读写/回退/压缩持久化、回合编排或失效调用点、TTL/容量配置、UI 或内核。旧调用已取得的历史快照不回滚；合并只限同一模块实例的同一会话，未做多进程一致性、真实 HTTP/桌面时序或端到端验收。并行在途配置、关联服务及移除测试文件未暂存、未提交、未覆盖。

### 2026-12-23 W10 变更清单按 NUL 保留真实 Git 路径与重命名统计

- `WorkspaceChanges` 原先解析默认的换行分隔 Git 输出，并去掉路径两端引号、把 ` -> ` 后段直接当实际目标。真实临时仓库复现：`core.quotePath` 默认开启时，中文已修改文件的列表路径是带引号的八进制转义串，删除的新增统计与 numstat 不匹配；中文未跟踪文件的路径同样失真，嵌套计数为零；已暂存重命名的增删数落到原路径或丢失，中文重命名显示为转义串。现整仓清单用 Git 的 `status --porcelain -z -uall` 与 `diff --numstat -z HEAD`，由私有解析器直接读取 NUL 字段；状态记录按 Git 的原路径下一字段规则跳过重命名/复制源，目标文件名保持原样（不 trim、不拆箭头、不解引号），numstat 对源路径后置字段按目标路径登记。原有链接边界、未跟踪行数、单文件预览、已跟踪 diff、非 Git 会话回退及输出字段不变。
- 新增 `tests/WorkspaceChangesGitNames.test.ts` 2 条通过：在真实 Git 临时仓库中确认旧格式确有八进制带引号路径；通过公开 `list` 验证中文已修改/已删除/嵌套未跟踪文件的字面路径与真实增删统计、原始已跟踪 diff 返回和只读性；验证暂存重命名（纯重命名、重命名加修改及 Unicode 名称）只保留目标路径并正确匹配 numstat 增删。与 `WorkspaceChangesUntrackedLineCount.test.ts` 1 条、`WorkspaceChangesJunctionBoundary.test.ts` 3 条、`WorkspaceTurnDiffParsing.test.ts` 3 条合计 **9 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只改 `WorkspaceChanges` 的 Git 清单取数与解析，不改变单文件预览取数方式、未跟踪计数公式、缓存/刷新策略、链接边界、内核、共享协议或 UI；未做浏览器/桌面端到端、其他 Git 版本或跨平台实测，也不声称覆盖任意异常 NUL 输出。并行在途配置、关联服务及移除测试文件未暂存、未提交、未覆盖。

### 2026-12-23 W10 未跟踪新文件的预览行数不再多计末尾换行

- `WorkspaceChanges.countLines` 原先直接以 `readFileSync(...).split('\n').length` 统计预览行数，把行结束符后的空串也算作一行。真实临时 Git 仓库对比：空文件的未跟踪预览显示 `additions: 1`，Git `numstat` 是 `0`；以单个 `\n` 结尾的单行、两行和多行文件都各多计一行，CRLF 文件也同样多计末尾一行。现在空文本记 0，非空文本先按 `\n` 分段，存在末尾 `\n` 时只扣掉该分隔符后的空分段；文件内空行、仅空白字符行、带与不带终止换行、混合 CRLF/LF 的真实行数保留。仍沿用原 2 MiB 预览上限，读不到或超限回退 0；不改变预览正文或统计格式。
- 新增 `tests/WorkspaceChangesUntrackedLineCount.test.ts` 1 条通过：在真实临时 Git 仓库中通过公开 `WorkspaceChanges.list` 逐项验证空文件、仅换行、单行/多行有无终止换行、CRLF、混合换行、内部空行、连续空行与空白行，并与把新文件加入索引后实际 `git diff --numstat HEAD` 的增删数对照；确认未跟踪预览正文形态、未修改的已跟踪文件不进清单、已修改已跟踪文件保持原统计，以及暂存后新文件变为 `A` 且计数保持正确。与 `WorkspaceChangesJunctionBoundary.test.ts` 3 条、`WorkspaceTurnDiffParsing.test.ts` 3 条合计 **7 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只修 `countLines` 的未跟踪/新增文件行数分支，不改变 Git `numstat` 解析、已跟踪差异、会话 `turn_diff` 回退、2 MiB 上限、链接隔离、排序/状态或 UI；未做浏览器/桌面端到端或跨平台实测。并行在途配置、关联服务及移除测试文件未暂存、未提交、未覆盖。

### 2026-12-23 W10 严格协作命令校验仅解析真实操作 schema

- `CollaborationCommandValidator` 原先用普通对象直接按调用方 `op` 查 `schemas`，并只在 `legacy` 判 `undefined`，未核对自有键。真实输入 `{op:'constructor'}` 等导致 `schemas[op]` 命中继承函数，随后在 `schemas[op].fields` 抛未包装 `TypeError`，穿过协作边界而非稳定校验错误。现新增私有 `schemaOf`，只在整个自有 schema 表中查找；`legacy`、`operation` 与发布字段元数据均采用该入口。原型同名操作统一判为未知操作，真实 `CollaborationInput.command` / `CollaborationService.dispatch` 返回带 `validation_failed`、`effect: none`、不可重试的 `AppError`，没有状态变更；普通合法 legacy create/plan、scoped start 及其规范化字段、严格多余／缺失字段检查与 `fieldsOf` 对正常方法的规则不变。
- 新增 `tests/CollaborationCommandPrototypeKeys.test.ts` 3 条通过：直接验证 `constructor`、`toString`、`valueOf`、`hasOwnProperty`、`__proto__` 作为操作名均被原始校验器和真实应用适配层拒绝、稳定文案不泄漏输入，内置对象原型不受影响；合法旧 create/plan、scoped 命令及 `fieldsOf` 正常行为保留，未知或非字符串方法名安全拒绝；真实 `CollaborationService` 与 SQLite `CollaborationStore` 验证拒绝后存储字节不变，并仍可获取合法快照。与 `CollaborationScopedStateContract.test.ts` 3 条、`CollaborationGovernance.test.ts` 9 条、`ContractsParity.test.ts` 8 条合计 **23 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只修共享契约校验器的 schema 自有键查询，不改命令 schema、权限、业务执行、HTTP/WS/RPC 传输、生成契约或 UI；未声称覆盖所有非法操作字段、浏览器/桌面端到端或发行验收。并行在途配置、关联服务及移除测试文件未暂存、未提交、未覆盖。

### 2026-12-23 W10 手动压缩写回前验证事件序号

- `ContextCompactionService` 原先直接以当前最大 `seq + 1` 写压缩游标：真实 `JsonlStorage` 写入后再 `load` 复现，最大安全整数加一得到不安全且会被存储校验拒绝的游标；`Infinity` 经 JSON 写为 `null`，同样无法重载；无 `seq` 的旧存档混合时又生成会与旧记录冲突的序号。现在先检查现有带编号事件是否为安全非负整数，有编号时只写 `max + 1`；到达 `Number.MAX_SAFE_INTEGER` 或遇到小数、负数、非有限、越界及非数值序号时返回 `compaction_failed`，不写盘并释放会话锁；全为缺省的旧存档保留不带序号的游标，实际内核 `SessionRecorder` 可在后续追加时继续编号。普通压缩结果、摘要与游标编码、锁及保存失败处理不变。
- 新增 `tests/ContextCompactionSequenceBounds.test.ts` 3 条通过：以真实 `JsonlStorage` 验证正数、零起点与混合旧事件的下一序号、保存重开和摘要解码；验证全缺省旧存档不加伪造序号且真实 `SessionRecorder` 可继续存储；逐个验证小数、负数、不安全/越界/非有限与字符串序号不触发保存、不改旧文件，原日志仍可读且锁释放。与 `ControlCompaction.test.ts` 3 条、`ControlContext.test.ts` 7 条合计 **13 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只修手动压缩生成游标序号及写回前拒绝，不改内核记录器/事件工厂、`JsonlStorage` 校验与锁协议、自动压缩算法、其他事件写入路径或 UI。测试未启动完整服务、浏览器/桌面或发行验收；不声称阻止所有其他路径造出坏存档。并行在途配置、关联服务及移除测试文件未暂存、未提交、未覆盖。

### 2026-12-23 W10 生命周期组件就绪摘要保留原型同名探针

- `LifecycleController.snapshot` 原先把已注册组件的探针结果直接赋值给普通 `readinessComponents` 对象；真实 `registerComponent('__proto__', …)` 后，`__proto__` 只有对原型访问器的赋值，不是自有布尔项，摘要与 JSON 缺失该组件。`DiagnosticsReportBuilder.readonlyFlags` 同样按普通属性复制，进一步丢失诊断报告中的该键。现两处均以自有可枚举数据属性写入布尔结果，保留普通对象形状、组件插入次序、真实 bool 值及失败／抛错探针的 `false`，不泄漏探针异常文本；`snapshot` 仍只读，没有改状态机、draining/拒绝闸门、注册覆盖或探针判定。
- 新增 `tests/LifecycleComponentPrototypeKeys.test.ts` 3 条通过：直接验证真实 `LifecycleController` 对 `__proto__`／`constructor`／`toString`／`hasOwnProperty`／`valueOf`／普通名的布尔自有项、JSON 往返及失败探针降级；真实 `DiagnosticsReportBuilder` 的报告摘要与生命周期摘要保留相同键、顺序和值；真实 `DiagnosticsService` 读取临时日志目录，确认报告中的自有 `__proto__` 标志为正确布尔值、其他键不受影响、摘要脱敏且生成过程不改变生命周期状态或错误缓冲。与 `RuntimeObservabilityW10.test.ts`、`DiagnosticsLabelRedaction.test.ts`、`ErrorLifecycle.test.ts` 合计 4 文件 / **32 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只修快照与诊断摘要的组件标志物化，不改探针来源、注册名政策、状态机、诊断文本脱敏算法、真实日志轮转、RPC schema 或 UI。测试未启动完整服务、桌面端或浏览器端到端；并行在途配置、关联服务及移除测试文件未暂存、未提交、未覆盖。

### 2026-12-23 W10 图运行节点以自有项登记并仅由台账写回进度

- `GraphRunRegistry.begin` 原先把工作流步骤 ID 直接赋给普通 `nodes` 对象。用真实 `WorkflowDef` 复现：合法的步骤 ID `__proto__` 因原型访问器不会被建为自有键，`describe` 丢掉该待执行步骤，JSON 也不回报；`constructor` 等虽被覆盖为节点对象，进度回调仍用普通属性查找。现以自有可枚举数据属性登记各节点，保留普通对象形状、步骤次序与 JSON 输出；新增 `updateNode`，只在对应运行中确认节点是自有项后写入进度，`GraphsModule` 的实际进度回调委托给它，不再对 `update.id` 直接索引。未知继承名及未知运行不会写节点或污染 `Object.prototype`；起终通知文本、运行保留/释放、取消 handle 与续跑重入拒绝保持不变。
- 新增 `tests/GraphRunRegistryPrototypeKeys.test.ts` 3 条通过：核对 `__proto__` 与多个原型同名步骤实际建为自有 pending 项、JSON 往返与状态投影不丢失；验证未知及继承名更新无效，所有登记项可写状态/步数/耗时/错误。第三条通过 `graphsModuleFor().register` 的真实注册和回调路径，用 `vi.spyOn(WorkflowRunner.prototype, 'run')` 替身运行器，捕获实际传入的 `onNodeUpdate`，确认进度写入对应节点、完成事件及取消/续跑/释放约束。与 `ControlRoom.test.ts` 9 条、`CheckModuleGraph.test.ts` 2 条、`ServerModulesParity.test.ts` 3 条合计 **17 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只改图运行台账与进度结果的接线，不改工作流 runner、DAG 校验/调度、存档格式、图存储、前端渲染或 RPC schema；测试替身不执行工作流或模型，不声称完整图执行、浏览器/桌面端到端或发行验收。并行在途配置、关联服务及移除测试文件未暂存、未提交、未覆盖。

### 2026-12-23 W10 审计导出阻止原型键毒化分型计数并规范小数尾条数

- `AuditExporter` 原先把外部审计事件类型作为普通对象的属性累加、尾部截取也直接传小数。用真实 `AuditSink` 临时 JSONL 写入并关开复核复现：`constructor`/`toString`/`hasOwnProperty`/`valueOf` 的分型计数变成“继承函数字符串 + 1”，`__proto__` 的计数不生成自有项且 JSON 序列化丢失；`queryAudit({limit: 0.9})` 因 `slice(-0.9)` 变成 `slice(0)`，返回整批而非最新一条。现在用 `Map` 累加再生成普通自有 `byType` 数值计数；正有限小数向下取整且至少取最新一条。缺省/零/负数/非有限 `limit` 保留原不分页行为，类型/会话/操作者/时间区间过滤、事件顺序、报告完整性与摘要哈希契约不变。
- 新增 `tests/AuditExporterLimitSummaryBoundary.test.ts` 3 条通过：直接构造含原型同名类型并核对自有数值计数、空报告、摘要哈希/时间与 JSON 往返；核对微小/正常小数、缺省与异常尾条数、多条件过滤、时间范围、报告摘要与三种导出格式只保留规定尾部。另以真实哈希链 `AuditSink` 写入 7 条、关闭后重开读取，确认链校验仍通过，原型同名类型计数和异常限制再次成立。与 `ContractsParity.test.ts` 8 条、`ServerModulesParity.test.ts` 3 条合计 **14 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只改导出器的分型摘要生成和尾条数规范化，不改审计写入、哈希链、事件校验、RPC schema/参数解析、浏览器筛选 UI 或合规消费方；不声称审计导出可替代 `chain` 源日志完整性校验，也未做真实浏览器/桌面端到端或非 Node 环境实测。并行在途配置、关联服务及移除测试文件未暂存、未提交、未覆盖。

### 2026-12-23 W10 变更预览与未跟踪行数不再读取越界软链或 junction 的目标内容

- `WorkspaceChanges` 已有 `RepoPathGuard` 只校验词法路径（拒绝 `..`、绝对路径、控制字符）。用真实 Git 临时仓库和 Windows 文件/junction 链接复现：未跟踪链接 `link.txt` 与 `linkdir/private.txt` 的 `changes.list({path})` 返回外部目标正文拼成的新增补丁；整仓列表也读取目标统计行数，受保护的 2 MiB 限读读取的是跟踪/新增文件而非越界目标。现在 `gitFilePatch` 仅对工作区内未跟踪文件读取尺寸和构造预览；`toChangeStat` 仅对通过边界的未跟踪文件统计行数，越界链接仍由 Git 报告为未跟踪且增删记 0。整仓清单可能仍含由本地链接名构成的词法条目，但不展开外部真实落点、不将目标正文或字节数置入预览。已有界读取、普通未跟踪/嵌套文件、仓库内规范化路径、已跟踪 `git diff HEAD` 及非 Git 会话回退保持不变。
- 新增 `tests/WorkspaceChangesJunctionBoundary.test.ts` 3 条通过，实际构造 Git 仓库、外部文件链接、外部目录 junction 与普通嵌套未跟踪文件，验证越界链接单文件补丁为空、整仓无外部正文/绝对路径、链接增删为零而界内文件正常计数；显式越界/控制字符请求仍返回空补丁，合法点段规范化仍工作；跟踪文件后直接改动保持正常。与 `WorkspaceTurnDiffParsing.test.ts` 3 条、`WorkspaceSearchJunctionBoundary.test.ts` 3 条、`SearchResultLimitBounds.test.ts` 3 条合计 **12 条通过**。另以真实临时树探针确认普通未跟踪补丁及 JS/原生 `WorkspaceContentSearch` 不输出该外部文件。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5026 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只修改 `WorkspaceChanges.ts` 的未跟踪读取/行数分支，保留 Git 清单的路径与状态报告，不隐藏链接目录名条目；未改 `RepoPathGuard`、内容搜索、内核或链接归属，也不声称防 TOCTOU、防外部目标重命名、跨操作系统实测或浏览器/桌面端到端验收。并行在途配置、关联服务及移除测试文件未暂存、未提交、未覆盖。

### 2026-12-23 W10 新建文件夹拒绝改写为另一路径并拦截 Windows 保留名变体

- `FsExplorer.mkdir` 原先把文件夹名当文本清洗：实测真实 `fs.mkdir` 将 `foo/bar` 静默建成 `foobar`、`a:b` 建成 `ab`、`.hidden` 建成 `hidden`、`name ` 建为 `name`、`CON .txt` 被当成普通目录接受，路径式名称会生成调用方未请求的不同子目录。现在只对首尾空白做与其他路径入口一致的归一；内部路径分隔符、保留的 Windows 非法字符（`<>:"|?*`）、ASCII 控制字符、点号名称、结尾点号、超过 255 字符的名称，以及忽略大小写、首个点后忽略空格和扩展名的 `CON`/`PRN`/`AUX`/`NUL`/`COM1`–`COM9`/`LPT1`–`LPT9` 设备名一律在调用文件系统 `mkdir` 前以现有 `非法的文件夹名称` 文案拒绝。合法名称保持原名，父目录检查、已存在冲突与其他 `FsExplorer` 行为不变。
- 新增 `tests/FsExplorerFolderNameBoundary.test.ts` 3 条通过：以真实临时目录调用 `FsExplorer.mkdir`，核实多种路径/控制字符/设备名变体/尾点/超长及已有名称均失败且不产生重定向目录；合法名（含普通空格、隐藏目录前导点、内部点、合法 Unicode 与 255 字符上界）创建后路径即所请求子项；文案和父目录/无名称错误保持。与 `AppTextCoverage.test.ts` 3 条合计 **6 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5025 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只修 `fs.mkdir` 的名字验证边界，不声称拒绝所有 NTFS 设备命名空间或其它 Windows 文件系统非法形态，也不更改路径 schema、目录浏览器、附件读取、任意绝对路径创建 API、权限或桌面/浏览器端到端验收；非 Windows 路径不变量由同一服务层回归验证，未在其它操作系统运行。并行在途的配置、关联服务和移除测试文件保持未暂存、未提交。

### 2026-12-23 W10 会话分页规范化小数、零区间与异常页大小，防止 RPC 空页及直接切片绕过上限

- `ThreadPage.slice` 原先对正数直接 `Math.floor(limit)`：小数落在 `(0,1)` 时 `end - 0` 传进数组切片，有更早事件却返回 `items: []`、`hasMore: true`、无 `oldestId`，真实 `TurnOrchestration.getThread` 对 `0.1`／`0.5`／`0.9` 同样返回空页。直接切片对 `NaN` 因比较为假而落入无分页并取回整段，负无穷亦全量解锁；`Infinity`、极大有限数靠上限未超界。现独立处理：`undefined` 与零（含 `-0`）保留调用方显式不分页兼容；正数向下取整且至少一条，并限制到 `MAX_LIMIT`；负数、±Infinity 与 `NaN` 大小最多取 `MAX_LIMIT`，不再把 `NaN` 交给 `Array.slice` 变成 0；RPC 既有非法数值缺省 `defaultPageLimit` 的选择、合法值和 `before` 游标语义不变。
- 新增 `tests/ThreadPageLimitBounds.test.ts` 3 条通过：真实 `ThreadPage.slice` 覆盖小数值、原始分页空当、越界和异常输入、显式不分页和合法游标；真实 `TurnOrchestration.getThread` 证明小数返回至少一条且有可读游标、非法值回既有 500 条默认、大值夹到运行时上限，保留与上一页相接的候选顺序。与既有 `ThreadGetDefaultLimit.test.ts` 2 条、`SessionExecutionIsolation.test.ts` 6 条合计 **11 条通过**。生产 Node 实跑另核对配置上限 1000 时异常输入的夹紧；测试环境实测 `MAX_LIMIT` 为 100，登记用例不硬编码该值。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5025 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：这是本地服务分页切片和真实编排方法的边界，不修改 RPC schema、协议解析、UI 下拉/浏览器加载更多、`before` ID 校验规则或持久化；未测真实桌面界面、并发事件更新或端到端验收。并行在途配置、关联服务和移除测试文件保持未暂存、未提交。

### 2026-12-23 W10 工作区路径搜索剪枝越界 junction 且原生命中经同界校验

- `WorkspaceSearchService.searchFiles` 原先把原生 `fs.search_paths` 命中直接映射返回，JS 回退则用 `statSync` 跟随符号链接进入目录、未对命中的相对路径做真实落点检查。以真实临时 Windows junction 与原生件复现：工作区外文件名及其路径会从 JS BFS 与原生搜索同时出现在 `files`，而 `WorkspaceTree` 已拒绝同一越界路径。现在每次搜索以 `WorkspaceGuard` 验证命中；原生列表有任一项越界时不截断过滤，而改用带守卫的 JS 遍历以避免原生已按旧命中上限截断后返回空；`scanFiles` 在入队目录及加入命中前用同一词法/真实路径守卫剪枝，内部文件和内部别名仍可用。普通树结果、排序、命中上限与混合聊天/内容组不变。
- 新增 `tests/WorkspaceSearchJunctionBoundary.test.ts` 3 条通过（真实临时工作区、junction 及可用的原生件；跳过规则为 `skipUnlessRequired` 且本机原生用例实际通过）。核实两层越界目录均被剪枝、内部别名和非匹配外部内容不参与命中、全量及有限上限下均无泄漏；原生列表实际含越界项时原生服务与 JS 结果逐项一致；模拟原生结果耗尽于越界项时回退遍历仍返回界内命中。与 `FsResearchParity.test.ts` 5 条（含真实仓库树与原生路径搜索差分）、`WorkspaceTreeJunctionBoundary.test.ts` 2 条、`SearchResultLimitBounds.test.ts` 3 条、`WorkspaceContentSearch.test.ts` 4 条合计 **17 条通过**。另用直接越界文件链接和内部回链探针确认排除越界、保留内部命中。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5025 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只覆盖路径搜索服务与既有原生命中结果，不改 Rust 原生内核、`WorkspaceGuard`、目录树、其它搜索入口、`WorkspaceContentSearch` 或链接所有权；验证限于本机 Windows junction 与现有原生件，不声称不跟随链接目标、TOCTOU 原子隔离、权限异常/其它平台链接或桌面端到端。并行在途的配置、关联服务及移除测试文件保持未暂存、未提交。

### 2026-12-23 W10 接入配置模板、凭据映射与探测投影隔离原型同名键

- `ProviderConfigService` 与 `ModelCatalogService` 原先把接入配置 ID 直接用于模板表、凭据表、探测表索引或普通赋值。通过真实临时用户配置与 `ModelCatalogService` 实测：`constructor`／`toString` 实例的探测状态被读成 `Object.prototype.err` 等继承字段，未保存打码 Key 也会带入继承函数；真实 `ServerConfigStore` 持久化的 `__proto__` Key 不进入配置投影，删除该实例也无法清掉其原样保留的凭据。现在模板查询、模板化凭据、探测状态、活动凭据及实例探测/解析读取都只接受自有项；新增实例的凭据键、打码映射和探测状态用自有可枚举数据属性写入，保持原有配置段形状与普通实例语义。
- 新回归 `tests/ProviderConfigPrototypeKeys.test.ts` 4 条通过：验证仅模板表自有项可被接受；新增/删除原型同名实例时保留其他凭据、删除目标键；`projectConfigs` 只投影自有打码字符串与探测模型，未上报实例仍为待检测；`ModelCatalogService.probe/resolveOverride` 只用自有保存的 Key（包括 `__proto__`），不把继承函数传给探测，保留环境凭据回落。以真实 `ServerConfigStore` 持久化 JSON 另做集成探针验证打码输出和启用/删除；与 `ProviderConfigRoundtrip.test.ts` 9 条、`ServerConfigStorePersist.test.ts` 7 条、`ModelEffortPrototypeKeys.test.ts` 4 条合计 **24 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5024 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：只修已提交前的两个清洁服务文件，未纳入并行在途的 `ServerConfigStore.ts` 等改动；探测测试使用替身，未验证真实厂商响应、真实请求鉴权或桌面/浏览器端到端。新增实例仍沿用现有 ID 格式校验，不改 schema、配置读写存储/DPAPI 或权限路由。

### 2026-12-23 W10 推理档位标签隔离原型键，未知档位保留原文字符串

- `ComposerOptions.reasoningLabel`／`reasoning()`／`ladder()` 共用 `tierLabelOf(level)`，原先用 `REASONING_LABEL_KEYS[level]` 直接索引；当后端或缓存出现原型同名的未知档位 `constructor`、`toString`、`hasOwnProperty`、`valueOf`、`__proto__` 时，`reasoningLabel` 返回继承函数或对象，`reasoning`／`ladder` 的标签也可能变成函数或对象，违反标签是字符串、未知档位原样展示的口径。现在只在标签表自有键且对应值为字符串时取翻译词条，否则保留原档位字符串；已有正常档位、兜底四档与顺序不变。
- 新增 `web/test/ComposerOptionsPrototypeLabel.test.ts` 2 条通过，用真实 `ComposerOptions` 覆盖 `Object.getOwnPropertyNames(Object.prototype)` 全部同名未知档位的标签类型、`reasoning()` 与 `ladder()` 排布，及已知／普通未知档位文本保持；与上轮 `ComposerOptionsPrototypeKeys.test.ts` 3 条、`ComposerOptionsLadder.test.ts` 19 条、`ModelEffortPrototypeKeys.test.ts` 4 条合计 **28 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5024 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：这是纯前端标签投影与协议存储路径的回归，不验证真实浏览器渲染、读屏播报、真实厂商返回或桌面端到端；未改后端模型目录、`i18n` 词条表、schema、权限或路由。

### 2026-12-23 W10 模型推理档位表保留原型同名键，前端只按自有数组取值

- `ModelEffortTable.mapFor/mapForModels` 原先用普通赋值写模型档位表；合法自定义模型名 `__proto__` 会触发原型访问器、既不生成自有键也不进入序列化结果。真实 `ModelCatalogService` 配置该模型后，`active.models` 仍含它，但 JSON 往返的 `effortsByModel` 缺少该键。前端 `ComposerOptions.effortsFor` 又直接把 `effortsByModel?.[model]` 当档位集合：对缺失的 `constructor`、`toString` 等模型会返回继承函数而非后端厂商档位，对 `hasOwnProperty` 等返回错误值。现在服务端两处入口以自有可枚举数据属性保存四档引用，前端只在自有键上取数组值，缺失或非数组值回落厂商档位；普通模型、共享四档集合与配置协议不变。
- 新增 `tests/ModelEffortPrototypeKeys.test.ts` 4 条（真实 `ModelCatalogService` 与 `ModelEffortTable`；mixed catalog 用显式隔离 loopback 策略并以 `vi.spyOn(globalThis,'fetch')` 只替身 `/models` 响应，不解析 DNS 或发真实请求）通过；`web/test/ComposerOptionsPrototypeKeys.test.ts` 3 条通过，核对 JSON 往返后的自有 `__proto__` 条目、继承值隔离、空数组优先和坏自有值回落。连同既有 `ModelEffortTable.test.ts` 10 条、`ModelProbeCacheBounds.test.ts` 2 条、`web/test/ComposerOptionsLadder.test.ts` 19 条，共 **38 条通过**。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5024 导入/25 域）、`kernel:check`、`check:exports` 通过；未重跑全量套件。
- 边界：以上是服务投影与纯前端逻辑及 stubbed 传输验证，未验证真实厂商目录返回、浏览器渲染/弹窗或桌面端到端；未改预设 schema、模型适配器、权限/路由或其它档位入口。上轮 Unicode 摘录修复的本地提交仍为前置提交，是否已推送以本轮收尾的远端核对为准。

### 2026-12-23 W10 会话内容搜索用原文坐标摘录命中，Unicode 大小写展开不丢片段

- `SessionContentSearch` 原先在小写化文本里 `indexOf` 后，直接把该下标交给原文 `slice`。默认小写转换会改变 UTF-16 长度：实测 `İ` 重复 60 次后接 `needle`，小写命中下标为 120，而原文仅 66 长度，命中的 `snippet`／`excerpt` 都退化成 `…`；短文本也可能被错剪或虚构省略号。现在匹配仍在小写文本进行并保持查询长度及计数规则，新增 `originalMatch` 按原文字母序列累计每个码点的小写长度，把命中映射回原文范围，再由原范围摘录。如实保留原文拼写、大小写与邻接字符；计数和匹配口径不变。
- 新增 `tests/SessionContentSearchUnicode.test.ts` 4 条通过，用真实 `SessionContentSearch` 与事件输入复现并覆盖 `İ` 前缀后的 ASCII 命中、含展开字符的查询、短内容不虚构省略号、`ΟΣ` 与 astral 码点、多事件计数与摘录；与 `SessionSearch.test.ts` 7 条、`SearchResultLimitBounds.test.ts` 3 条合计 14 条通过。边界限于服务摘录投影，未改 UI 高亮、RPC schema、索引/存储或搜索访问权限；摘录半径仍为 UTF-16 码元窗口，未声明全部 Unicode 文本分段或桌面端到端验收。

### 2026-12-23 W10 会话标题与拖拽名次以自有键落盘，并隔离侧车读取的继承值

- `SessionSidecars` 与 `SessionArchive` 原先把合法原型同名会话 ID 直接赋值/索引。实测真实归档列出未设标题的 `constructor`、`toString`、`__proto__` 会把继承函数或对象当作 `label`；`rename('__proto__', …)` 看似成功却没有写入该键，清空标题/名次也可能丢失真实自有值。`SessionRanking.parse/densify` 的同名项和 `SessionSidecars.readIdList` 读取 `ids` 同样不隔离原型。现在标题、归档/置顶 ID 与名次以自有可枚举数据属性写入（保持 JSON 形状），标题、排序名次和 ID 读取仅取自有有效值，未知/继承项不充当记录；`__proto__` 可精确改名、清空、拖拽后重读，未提交但已登记项仍保序。此改动针对旧 JSON 侧车读写，不涉及原生/UI 端到端、并发写入协议或其它持久源。
- 新回归 `tests/SessionArchiveOwnSidecars.test.ts` 以真实临时归档、侧车 JSON、排序与改名路径覆盖未设标题、回读、保留邻项、跨边界名次、`__proto__` 自有值清除和旧 v1/v2 解析；与既有侧车形状及配额邻居测试组合运行。仅改会话服务侧车边界，不改外壳、协议或并发锁契约。
- 验证：新增 4 条通过；与 `SessionSidecarsShape.test.ts` 2 条、`QuotaPrototypeKeyUsage.test.ts` 3 条合计 9 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5024 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件；并行在途配置/移除文件未纳入提交。

### 2026-12-23 W10 会话模式存储仅读自有键，原型同名 ID 的写入与清除确实落盘

- `SessionModeStore` 的旧 JSON 分支原先把请求带来的 `threadId`/会话 ID 直接用作普通对象索引与赋值。实测 `modes.get('constructor')` 把继承函数交给模式投影；`modes.set('__proto__', {goal,planMode:true})` 看似返回目标模式，重新读取却为空；`mode.clear('constructor')` 因读到继承值而把不存在的会话写成 `{}` 文件，且同名真实条目需要自有的安全读写/清理。现在旧 JSON 读取仅认自有键，写入用 `Object.defineProperty` 建可枚举自有数据属性，删除只操作自有项；SQLite 分支不改，自有 `__proto__` 模式与普通邻居仍可合并更新/清除。
- 用真实 `SessionModeStore` 驱动临时旧 JSON 与真实 `StorageRuntime` SQLite：核对未存原型名不读继承对象、清除不创建文件；设置后重开实例逐项可读且磁盘只含预期自有键，逐个清除不伤其它模式；已有 `__proto__` 自有模式可取得、局部合并、清空字段删除；null/字符串等坏旧条目仍回空，保留未修改旧条目。边界是单实例同步旧 JSON 分支和 SQLite 键值适配，不包含旧文件并发写、模式 RPC 鉴权/ID 规则、前端或完整 W10 验收；普通记录的数据形状语义保持。
- 验证：新增 `tests/SessionModePrototypeKeys.test.ts` 3 条通过；与 `WorkspaceMetadataJsonBoundary.test.ts` 2 条、`WorkspaceMetadataMigrationContract.test.ts` 1 条合计 6 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5024 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件。

### 2026-12-23 W10 配额模型的用量只读自有数值，原型同名行不再产生非数或缺失字段

- `QuotaService.status` 原先用 `used.byModel[name] ?? 0` 读单模型用量。真实 `SessionArchive.dailyUsage` 会把 `constructor`、`__proto__` 等模型名作为自有键正常接受，而厂商模型目录名可出现 `toString` 等与 `Object.prototype` 同名的项；直接索引会取得继承函数或对象，令这些行出现缺失 `used`、`used:{}` 或 `remainingPercent: NaN`（JSON 成 `null`），违反 `quota.get` 数值结果契约。现在私有 `ownUsageOf` 先确认自有属性，再从属性描述符读取数据值，仅接受有限非负数，否则按零用量；不调用可能抛错的 getter，也不沿原型链取用量。普通数值、汇总口径、日预算与倍率保持原逻辑。
- 用真实 `QuotaStore` 和临时 `.attestkern/sessions` 归档驱动 `SessionArchive` 与 `QuotaService`：核对合法的 `constructor`／`hasOwnProperty`／`__proto__` 档案用量进入各自行，未见用量的目录名 `toString`／`valueOf`／`isPrototypeOf` 为零且显示满额，每行 `used` 与 `remainingPercent` 有限，整体合计不变；另核对注入用量无自有键、原型继承值与 getter 不会充当用量，有效自有数值与隐藏数据属性保持可用。仅覆盖配额输出投影，未改会话扫描/缓存、配额持久化、协议 schema 或前端渲染，不声称真实厂商模型名、完整 W10 或桌面端到端验收。
- 验证：新增 `tests/QuotaPrototypeKeyUsage.test.ts` 3 条通过；与 `QuotaBudgetBounds.test.ts` 2 条、`SessionTokenUsage.test.ts` 5 条合计 10 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5024 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件。

### 2026-12-23 W10 诊断配置标签先脱敏全文再截断，跨边界的密钥不泄露前缀

- `DiagnosticsService.safeLabel` 与 `DiagnosticsMaterial.safeLabel` 原先把原始配置标签截到 80 字符后才脱敏。`SecretRedactor` 对 `sk-` 形态密钥要求至少 16 个后缀字符；实测把它放在标签第 76 字符后，服务报告与真实 `DiagnosticsMaterial.collect` 均返回 `_sk-a` 开头片段，而全文本来能识别并替换。与此同时服务出口的最终文本脱敏无法重识残缺凭据。现在两处统一先清洗、对完整标签脱敏，再截到原有 80 字符并过滤非展示字符；厂商名称同受保护，原有正常值与输出上界保留。
- 验证用真实 `DiagnosticsService.generate` 与 `DiagnosticsMaterial.collect` 加载 schema-valid `attestkern.json`：对模型标签和厂商键中跨越 80 边界或完整的 `sk-` 形态值，整份报告不含密钥原文或 `sk-` 前缀；有效键状态、普通模型名与长标签的上界保持不变。未改内核 `SecretRedactor`、配置读取/schema、API/CLI 调用方或其它诊断字段；未声称所有配置键、未知形态凭据、桌面 UI 或完整 W10 验收。
- 验证：新增 `tests/DiagnosticsLabelRedaction.test.ts` 3 条通过；与 `DiagnosticsCommand.test.ts` 3 条、`RuntimeObservabilityW10.test.ts` 20 条（含真实嵌入 `/diagnostics` 认证、脱敏与日志）合计 26 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5024 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件。

### 2026-12-23 W10 厂商探测校验 /models 响应形状且逐项隔离坏模型条目

- `ProviderProbe.fetchModelsEndpoint` 原先把厂商响应强转为 `{data?: 条目[]}` 后直接调用 `(body?.data ?? []).map`。实测 HTTP 200 返回 `{data:{...}}`、字符串、数字、布尔或顶层数组时，`probeProvider` 把内部 `TypeError` 当成实测失败文本，既不回退 chat 探测也不给出正常预设清单；spec-shaped 数据的恶意 `id` getter 也会让整次探测失败。现在 response.json 失败仍安全返回 undefined，新增私有 `extractModelIds`：仅认非数组对象上的数组 `data`，跳过空值／原始值／数组条目，只保留字符串 `id`，单一坏 getter 不阻断其它有效条目。达到已有 60 条上限立即停止遍历，不再为整个响应额外构建等长 map 数组；无效或空清单继续走原 chat 探测与既有结构化失败口径。
- 用真实 `ProviderProbe` 与显式隔离 loopback 策略、`vi.spyOn(globalThis, 'fetch')` 全量替换传输（不解析 DNS、不建立真实连接）复现并核对：六种错误响应体均进入 `/chat/completions` 回退并成功用预设模型；混合合法/非法条目保序过滤并准确截在 60，不走 chat；抛错 id getter 只跳过该条且合法邻项返回；坏 JSON、空清单、404、401 的原有回退与失败结构保留。仅改 /models 响应解析边界，未改 SSRF、端点 URL、重试、鉴权、厂商 chat 协议或真实网络/CLI/桌面验收；response.json 生成恶意代理对象、非数组代理与其他探测入口仍如实未覆盖。
- 验证：新增 `tests/ProviderProbeResponseShape.test.ts` 4 条通过；与 `ModelProbeCacheBounds.test.ts` 2 条、`W11SecretProvider.test.ts` 11 条合计 17 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5024 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件。

### 2026-12-23 W10 内核健康桥的故障摘要不逃出边界并脱敏凭据

- `KernelHealthBridge.sectionOf` 宣称分区探针异常只降级对应分区，但 catch 原先直接取 `error.message` 或 `String(error)`；实测抛出带抛错 message getter 的 `Error`、抛错 `toString` 的对象或抛错字段的外来对象会让整个 `report()` 抛错，拖垮其它分区。正常错误文本又未经脱敏直接进入 problem detail，实测包含 Bearer / API Key 原文。现在私有 `failureSummary` 只接受 Error、字符串或标量安全转换，异常读取退回固定占位，不调用不可信对象的字符串化钩子；先脱敏、去控制字符再截到 320 字符，并保留分区名与码。
- 验证用真实 `KernelHealthBridge`：对抛错 message getter、toString 对象与外来 getter 核对报告不抛出、各分区仍有序、budget/sandbox/context 降级并保留 `HEALTH_SECTION_FAILED`、sessions/plugins 正常；覆盖含 Bearer 与 API Key 的错误、控制字符、超长错误及无法转成文字的异常，确认报告序列化不含原文、detail 有界且保留正常诊断文本。另验证正常 probe、预算明细、语义召回开启/生效/缺席的原有状态语义不变。未修改探针自身、`AppError` 或全局错误格式；不保证所有诊断端点/渠道的脱敏、完整 W10 或真实浏览器/桌面验收。
- 验证：新增 `tests/KernelHealthBridgeFailureBoundary.test.ts` 4 条通过；与 `KernelHealthBridge.test.ts` 4 条、`ContextUsageAccounting.test.ts` 4 条合计 12 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5024 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件。

### 2026-12-23 W10 内联 Hunk stage/revert 用有效 Git whitespace 模式且失败不残留新文件意向

- `DiffReview.stageHunk` 与 `revertHunk` 把 `--whitespace=nofix` 交给真实 Git；实测 Git 2.29.1 对合法单 hunk `<path>` 均报 `unrecognized whitespace option 'nofix'`，UI 的 hunk stage/丢弃无法工作。现改为有效 `--whitespace=nowarn`（仍不修改补丁行尾空格）；真实修改 hunk 与新增文件 hunk 现能分别写入索引/还原工作树。另 `stageHunk(isNew=true)` 原先先执行 `git add -N` 再校验 hunk，缺少 `@@`、不适用或无效新文件补丁会留下 ` A` 意向条目。现在先构造并校验补丁；仅对未跟踪文件 (`??`) 建立意向，并记录本次是否新建，`apply` 失败只清除该意向，保留其它既有暂存改动与工作区文件内容。清理失败附注原错误而不掩盖。
- 用隔离临时 `git init` 仓库与真实 `DiffReview`、`RepoPathGuard` 验证：跨两个 hunk 仅 stage 第一块，索引和缓存 diff 含新增的空格原文；revert 第二块后工作树回到与已 stage 第一块一致的内容，未修改其它文件；新文件正确标记 `A`、索引内容逐字含尾部空格；非法头、不适用补丁均不产生或残留 `A` 意向且保留此前单独 stage 的修改。仅覆盖 Windows Git 2.29.1 的真实局部操作，不改 Git 命令常量、其它 git 调用、补丁头规则或原生/UI/RPC 端到端验收；不承诺冲突/锁竞争或所有 Git 版本/行尾设置行为。
- 验证：新增 `tests/DiffReviewHunkOperations.test.ts` 3 条通过；与 `DiffCommentStoreValidation.test.ts` 3 条、`WorkspaceMetadataMigrationContract.test.ts` 1 条合计 7 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5023 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件；非本轮的在途配置与工作区移除改动保持原样。

### 2026-12-22 W10 工作区树列举按真实路径剪枝，屏蔽越界软链和 junction

- `WorkspaceTree.list` 原先只对起点调用 `WorkspaceGuard.resolveSafe`，之后把原生扫描结果直接返回，或让 JS 递归用 `stat` 跟随子目录链接。实测工作区内 junction 指向外部目录时，JS 与原生两条路径都会展示外部文件名，而 `exists` 和 `readFile` 已拒绝同一路径。现在为当前根创建同一 `WorkspaceGuard`，原生树逐节点核对词法边界与 realpath（被拒目录连同其子项剪掉），JS `scan` 在跟随目录前过滤并只对保留节点计入预算；普通文件、排序、深度和内部真实目标仍保持原行为。
- 用隔离临时工作区、真实 junction 与真实原生 `NativeResearchFs`（本机可用，相关用例实际执行）验证根与嵌套子目录起点、内部别名保留、外部直连/嵌套链接均不泄露名字、遍历不跟随越界目录且 `exists`/安全读取继续拒绝。边界：这是列举投影的越界遏制，不删除链接、不宣称 TOCTOU 原子隔离、不覆盖外部重解析点权限失败或原生库在所有平台的符号链接行为；`WorkspaceTree.list` 与现有读取 API 的正常路径契约不变。本次未修改原生内核或第三方依赖。
- 验证：新增 `tests/WorkspaceTreeJunctionBoundary.test.ts` 2 条通过；与 `WorkspaceTreeExists.test.ts` 1 条、`FsResearchParity.test.ts` 5 条（含真实仓库树原生差分）合计 8 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5023 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件。本轮还有并行提交 `6880a3b` 改 `.gitignore`，以及既有在途的服务配置改动，均非本轮提交内容。

### 2026-12-22 W8/W10 非 Git 变更回放仅解析文件头区并保留删除文件身份

- `WorkspaceChanges.collectTurnDiff` 原先逐行把任何 `+++ ` 前缀都当作新文件头，并继续给所有 `+`/`-` 行计数。实测新增内容 `+++ nested heading` 被拆成虚假文件 `nested heading`，原文件 `notes.md` 的明细与 patch 查询为空；删除文件的标准 `--- a/obsolete.txt` / `+++ /dev/null` 被列成 `/dev/null`，按真实路径查不到 patch。现在跟踪文件头与 hunk 区域，仅在 hunk 外解析 `---`/`+++` 头并保留 `@@` 边界；hunk 中形似头部的增删正文留在原文件、对应行数正确计数。删除文件用旧路径索引并保留原始 patch，仍能按真实路径取回；同时非法或缺失的非字符串 `turn_diff.payload.diff` 直接跳过，不把类型错误带进回放。
- 用隔离临时目录、真实 `WorkspaceChanges.list` 与受控 `turn_diff` 事件验证：嵌套伪头及多 hunk 的列表计数与 patch 内容、正常新增／删除文件的路径和片段、`/dev/null` 查询不回错配、非字符串载荷不阻断有效邻近事件；回归确认回放不修改工作区文件。仅修非 Git 回放解析，不改 Git 命令、真实仓库状态、UI 渲染、重命名／二进制／转义路径或完整 unified-diff 语法，不声称覆盖跨线程大历史性能或完整 W8/W10 验收。
- 验证：新增 `tests/WorkspaceTurnDiffParsing.test.ts` 3 条通过；相邻 `SessionWorkspaceAssignerShape.test.ts` 3 条、`WorkspaceTreeExists.test.ts` 1 条合计 7 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5023 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件。注：并行在途的 `tests/WorkspaceRemove.test.ts` 额外用例此次运行有一个失败（可移植配置当前根与展开后列表并存），不属于本次改动；保持该文件现有工作树内容不动。

### 2026-12-22 W10 结构化日志预检失败不抛出且统一计入丢弃写入

- `RuntimeLogWriter.log` 原先只把 `rotateIfNeeded` 和 `appendFileSync` 纳入 catch；注入的 `now()` 返回 `NaN`、`±Infinity` 或超日期范围时在 `new Date(now).toISOString()` 抛出 `RangeError`，恶意字段 getter、枚举代理或不可字符串化的字段值也会在预检阶段直接抛错，与“单次写入失败不向调用方抛错，日志不能拖垮业务”的接口承诺相违。现在 `log` 将完整的私有 `write` 路径包在唯一错误边界内：预检失败返回 `{ written:false, rotated:false, reason:'write-failed' }` 并递增 `droppedWrites`；落盘异常继续经同一返回口径，现有成功写入、轮转规则、脱敏、字段计数、参数上界与统计接口不变。
- 测试用隔离临时目录与真实 `RuntimeLogWriter`：注入非有限及越界时间与会抛错的时钟，核对不抛出、稳定失败结果、每次丢弃计数、无活跃文件写盘，再恢复正常时钟核对单条有效 JSONL 与统计；对会抛错的 getter、代理和不安全字符串化字段核对整条失败而不泄漏异常文本、不写入半条记录且后续合法写入正常。此次只修同步写入器的抛出边界，不宣称日志落盘原子性、并发/跨进程保留配额、所有调用点的字段构造异常兜底、真实磁盘 full、进程崩溃或完整 W10 验收。
- 验证：新增 `tests/RuntimeLogWriterFailureBoundary.test.ts` 2 条通过；与 `RuntimeObservabilityW10.test.ts` 20 条合计 22 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5023 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件。

### 2026-12-22 W10 搜索命中上限统一归一化，杜绝非有限上限和超界结果

- `WorkspaceContentSearch.search` 原先把外部 `limit` 仅 floor 并夹到下限 1，没有执行其文档与配置的命中上限；实测默认上限 20 时传 `Infinity` 或 `NaN` 会返回全部 25 个匹配文件且 `truncated=false`，传 100 同样返回 25。`SessionContentSearch.searchOf` 将 `NaN` 直接传入 `slice(0, capped)`，结果为空却仍标截断。`WorkspaceSearchService.search` 的 `NaN` 上限使 `searchFiles` 比较条件失效并返回所有命中，文件/聊天与传给内容扫描的 limit 也可能不一致。现三处将 limit 归一为有限整数：`NaN` 回落到各自缺省上限（20／8／内容搜索配置上限），±Infinity 分别钳到上限／下限，越界、负数、零与小数均夹到有效范围；两处内容搜索现在不会超过配置上限，`search.all` 的同一有限整数上限传给文件、聊天及两类内容扫描。调用方省略或传有限正整数的原有语义不变。
- 定向测试用临时真实文件与真实 `RuntimeConfig`／内容搜索上限，分别通过三类服务覆盖省略、NaN、Infinity、超大值、小数、零与负数，检查实际返回数、截断标记、去重与匹配内容，并验证两种内容扫描收到的同一上限以及原有 WorkspaceContentSearch、SessionSearch 和真实 native JS parity 不回归。边界：这是服务层对 `limit` 归一与输出条数的修复；不改变无效 RPC 入参（如字符串或 null）的宽容默认行为、不新增联网、不改内核路径遍历上限、不保证扫描耗时、不覆盖真实浏览器/桌面或以其他非数字对象作为 limit 的情形，也不等同于完整 W10 验收。
- 验证：新增 `tests/SearchResultLimitBounds.test.ts` 3 条通过；与 `WorkspaceContentSearch.test.ts` 4 条、`SessionSearch.test.ts` 7 条、`FsResearchParity.test.ts` 5 条合计 19 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5023 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件。

### 2026-12-22 W10 工作区切换写盘失败后恢复运行时配置并失效缓存

- `ServerServices.switchWorkspace` 在重基并 `ConfigFactory.build` 出新配置后，先覆盖 `options.config` 并失效 Agent/图缓存，再让 `commitWorkspaceSwitch` 落盘。底层 Round 57 已能回滚列表与当前根，但上层 catch 原先只尝试回切所有权：实测提交写盘失败后，配置存储仍报旧根，运行时 `options.config.workspaceRoot` 和新建沙箱却停在新根，且因 `isWorkspaceSwitchNoop` 还会跳过重试。现在提交前保留旧配置引用，catch 经私有 `rollbackWorkspaceSwitch` 恢复同一旧配置、再次失效 Agent 与图缓存，再尽力回切所有权；补偿异常不覆盖原写盘错误，不改变成功切换、所有权租约与配置存储既有语义。
- 新增真实临时目录回归，以真实 `ServerConfigStore`、`ConfigFactory.build`/`ConfigRebase` 和 `SandboxManager` 走切换路径，注入提交失败核对运行时根、配置存储当前根/列表/可读摘要、磁盘原字节及旧所有权根均回到原状；再次切换可成功写入并读回新根和列表。另覆盖所有权回切的异常隔离：原持久化错误保留，不阻断旧配置恢复和两次失效，并明确此时租约归属可能仍在新根，需要外部重启/所有权恢复。测试的运行时失效协作者及预热不计；不声称覆盖整机 `AppServer`、真实磁盘只读权限、断电/并发崩溃、`removeWorkspace` 二次写盘失败或完整 W10 验收。
- 验证：新增 `tests/WorkspaceSwitchRollback.test.ts` 2 条通过；与 `WorkspaceRemove.test.ts` 5 条、`ServerConfigWorkspaceRollback.test.ts` 2 条合计 9 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5023 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件；本次只覆盖本地工作区切换提交失败后的上层运行时恢复，不代表完整 W10 验收。

### 2026-12-22 W10 模型厂商启用探测复用有界缓存，淘汰与相邻投影不再被绕过

- `ModelCatalogService.cacheProbe`（配置启用厂商的探测入口）原先把 `probeProvider` 的结果直接写进 `probeCache` Map，绕过了 `probe()` 使用的 `rememberProbe` 容量与 FIFO 淘汰逻辑。实测配置上限为 64，连续启用 70 个不同 id 后缓存仍有 70 条；若继续由这条入口写入，进程内缓存可无界增长，后续目录投影也会遍历超出上限的条目。现 `cacheProbe` 也委托同一个 `rememberProbe`，探测结果仍写入、先入条目超界即淘汰，已缓存项更新不增加大小或改变插入顺序；`probe()` 与 `catalog()` 的接口和语义不变。
- 测试使用真实 `RuntimeConfig.server.probeCacheMax`、`ModelCatalogService` 与无 Key 的 `probeProvider` 非网络路径（只记录失败状态与预设回退模型，不发起真实网络请求），验证触发配置上限后最早条目被逐出、最近条目仍可由 `catalog()` 的配置投影观察，重复探测不扩容，新增项只逐出最旧未触碰条目；另用既有模型档位和模板接入配置真实往返套件确认未被改坏。此次仅补齐模型探测内存上界路径，不宣称覆盖所有服务/全局 Map、真实厂商网络探测、24 小时浸泡、真实桌面验收或完整 W10 资源约束。
- 验证：新增 `tests/ModelProbeCacheBounds.test.ts` 2 条通过；与 `ModelEffortTable.test.ts` 10 条、`ProviderConfigRoundtrip.test.ts` 9 条合计 21 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5023 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件；本次只覆盖本地模型探测缓存的容量边界，不代表完整 W10 验收。

### 2026-12-22 W8 旧自动化迁移只在合法区间导入并保持重复 ID 幂等

- `ServerAutomations.migrateLegacyFile` 原先只检查旧条目的 `intervalMinutes` 是 number，未校验创建任务已有的整数与 5–1440 范围。旧文件中的负数、零、小数或超上限值会被写入 `routines.json`，随后 `RoutineScheduler` 加载时当成无效条目丢弃并记录 `routine.store.invalid_entries`；由于迁移总览按筛选后的原始条目数报告且随后改名旧文件，仍会显示已迁移，实际部分任务消失。现在导入筛选沿用 `create` 的整数与 5–1440 分钟边界；不合法旧条目保留在原 `.migrated` 文件中不被调度或消费，合法邻居及 `lastRun` 偏移保留。`known` 集合在每成功导入一条后登记该 ID，重复 ID 仅导入首次出现者，迁移日志统计实际追加数量而非原数组长度，避免重复 `add` 覆盖与误导性计数；已存在的同 scope 条目仍保持既有按 id 跳过。
- 实测隔离临时家目录，分别注入负数、零、小数、低于下界、超过上界和 JSON 超出有限数范围的旧区间，并核对 `routines.json` 只落合法邻居、实际 DTO 和调度器不出现被拒条目、合法邻居上次运行时间仍生效以及 `.migrated` 证据存在。重复 `legacy-dup` 只保留首条并按该 ID 幂等重启，后续删除只移除目标且邻接任务保留。此次不改调度器/内核、新建任务校验或其他旧字段的迁移规则，不声称清理历史损坏 `routines.json`、保证任意跨作用域名称冲突下迁移原子完成或完成 W8 全部升级验收。
- 验证：新增 `tests/ServerAutomationsLegacyBounds.test.ts` 2 条通过；与 `ServerAutomations.test.ts` 3 条、`ServerAutomationToggleAtomicity.test.ts` 2 条合计 7 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5023 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件；仅覆盖本地旧自动化迁移的区间筛选与批内重复 ID，不代表真实用户旧配置升级或完整 W8 验收。

### 2026-12-22 W10 server 配置工作区添加/移除/切换在写盘失败时回滚内存状态

- `ServerConfigStore.addWorkspace`、`removeWorkspace`、`commitWorkspaceSwitch` 原先先改 `overrides` 再 `persist()`。用户级配置被外部持有或写入失败时，调用抛错但内存仍有新增目录／删掉的目录／未持久化的新当前工作区，`workspace()`、`config.get` 与 UI 和磁盘不一致。现在三者统一经私有 `commitWorkspaceOverrides` 暂存候选覆盖，`persist()` 成功才保留；失败恢复先前 `overrides` 并原样重抛，不吞错、不改写现有配置字节，也不改持久化布局或工作区路径归一规则。
- 实测隔离临时家目录与真实 `~/.attestkern/attestkern.json`：先在 Windows 上以只读权限触发真实 `EPERM` 写入失败，再以注入的 `persist()` 失败断言在无平台权限依赖下三种动作均恢复内存列表与当前工作区、`config.get` 反映原始值且文件保留原字节；恢复可写／写入成功后动作正常持久化，重启读取保留新增目录并确认已移除目录不再出现。说明：第二个测试中 `commitWorkspaceSwitch` 落盘的根状态在 `config.get` 与重开时读取受现有分层回退影响，本用例断言既有可观察重开列表与移除持久性，不宣称新增了项目级配置优先级行为。此次不更改 `config.update`、`persist` 内部顺序、内核配置写入或并发锁，不涵盖断电中断、权限模拟之外的磁盘 I/O 失败或完整 W10 验收。
- 验证：新增 `tests/ServerConfigWorkspaceRollback.test.ts` 2 条通过；与 `ServerConfigStorePersist.test.ts` 7 条、`WorkspaceRemove.test.ts` 5 条、`RuntimeRootConfigIsolation.test.ts` 4 条合计 18 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5023 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件；仅覆盖本地工作区配置动作失败回滚及正常重新持久化，不代表真实桌面 UI、发行验收或完整 W10 完成。

### 2026-12-22 W8 server 自动化启停改为单次原位写入，冲突失败不再先删掉任务

- `ServerAutomations.setEnabled` 原先把「去掉再写回」当作 Routine 只读字段的变通：`scheduler.remove` 先独立落盘删除，随后 `scheduler.add` 再读盘写回。若持久库已存在另一 scope 的同名任务，第二次 add 的跨作用域冲突会把第一条 server 任务留在“已删除但未写回”的状态，接口抛错的同时 `automations.list` 丢失该任务。现直接调用一次 `scheduler.add({ ...routine, enabled })`，由调度器既有锁内同作用域覆盖语义原位更新；冲突在同一把锁内先检查再写，失败时两类任务及其行为都保留，不再存在删除与重加之间的半更新。
- 实测（临时 `routines.json`，无真实定时器启动）：先落好同名 server／daemon 两条任务，用真实 `ServerAutomations.setEnabled` 触发跨作用域冲突；修复前失败后磁盘只剩 daemon 任务，修复后抛出既有 `Routine name exists in another scope` 错误，原文件字节不变、两条任务仍可读且 server 仍启用。正常通路的启停通过真实 `RoutineScheduler` 持久化后回读，`enabled` 正确更新，`lastRun`／`lastRunAt` 保留，禁用后不到期、重新启用按原上次运行时间计算到期且不会重置计时。此次不改迁移、调度器内核、RPC 模块或其他删除逻辑；不宣称验证了崩溃中断、并发写入压力或真实 daemon 调度端到端。
- 验证：新增 `tests/ServerAutomationToggleAtomicity.test.ts` 2 条通过；与 `ServerAutomations.test.ts` 3 条、`RuntimeObservabilityW10.test.ts` 20 条合计 25 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5023 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件；本次只覆盖本地 server 自动化启停的持久状态一致性，不代表真实桌面调度、发行验收或完整 W8 完成。

### 2026-12-22 W6 HTML 嵌入审计复核脚本对畸形报告 fail-closed 且不裸抛

- `AUDIT_VERIFIER_SCRIPT` 原先把 `report.records || []` 和可选 `summary`／`coverage`／`redaction` 当作可信形状：解码后的报告为顶层 `null`、记录项为 `null`，或缺少 `records`／`summary`／`source` 时，可在浏览器复核按钮里裸抛 TypeError，或静默按空链判为「链完整」。现按 `AuditReportVerifier` 的容器形状边界校验顶层报告、完整性、摘要、来源、覆盖、脱敏与每条链记录；缺字段、容器为 `null`／数组／标量均显示既有不可信徽标与 `malformed` 结论，不回显报告内容，不把空壳或坏记录判成已证明。成功文案仍只代表载荷链完整，不等于真实浏览器页面验收或文件级自指纹复核。
- 内嵌规范序列化器 `canon` 补上与内核 `Jcs` 对齐的嵌套深度上限（64 层）、非有限数字拒绝与非法 JSON 值拒绝；记录或脱敏摘要不能规范重算时返回 `malformed`，不裸抛、不静默改写。保留 SHA-256、键序、字符串转义与链公式，`AuditCanonicalJcsGolden` 的既有规范矩阵仍逐字节一致；正常真实 `AuditReportBuilder` 生成并经 `AuditHtmlRenderer` 渲染的载荷、记录篡改的 `hash` 判定、坏语法 `bad-json`、缺失载荷 `missing-payload` 及原有 `schema`／`algorithm`／`genesis`／`prev`／`count`／`redaction`／`head`／`summary`／`coverage` 判定保持；未更改 Node 复核器或报告渲染结构。
- 验证：新增 `tests/AuditEmbeddedVerifierShapeBoundary.test.ts` 2 条通过；以真实 HTML 渲染输出抽取载荷与脚本，在模拟 DOM 中执行内嵌脚本并断言徽标、文案、点击重跑与 Node `verify` 结论；另实际调用脚本的规范函数对照 `Jcs` 验证 64／65 层与 `Infinity`／数组 `undefined` 边界。与 `AuditCanonicalJcsGolden.test.ts` 4 条、`AuditReportShapeBoundary.test.ts` 2 条、`AuditReportPayloadJsonBoundary.test.ts` 2 条合计 10 条通过；`AppTextCoverage.test.ts` 3 条也通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5023 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量；未在真实浏览器／邮件预览、真实离线交付或完整 W6 取证验收中执行，本次仅覆盖本地嵌入脚本的畸形载荷形状与规范序列化边界。

### 2026-12-22 W6 审计报告复核拒绝畸形解码形状并返回稳定结论

- 审计报告读取器只对 `records` 数组和 `integrity` 存在性做入口检查，后续复核直接解引用 `integrity.algorithm`、`summary.total`、`records[i].prev`／`record` 等字段。合法 JSON 解码后若这些容器为 `null`／数组、缺字段或记录项为 `null`／数组，`AuditReportVerifier.verify` 会裸抛 TypeError，既不能形成报告结论，也让 `AuditTool.verify` 在组装 `records.length`／`integrity.head` 时再次失败。现在复核前检查报告、完整性、摘要、来源、覆盖、脱敏与每条链记录的对象／数组形状；缺失或错误类型统一返回 `{ok:false, brokenAt:null, reason:'malformed'}`。记录无法按 JCS 规范重算（如解析出的非有限数或超限嵌套）也只返回该稳定结论，不判合格，不裸抛，不改写失败报告原文。既有 schema、algorithm、genesis、count、链哈希、脱敏、head、summary、coverage 与文件自指纹判定仍按原顺序工作。
- `AuditTool.verify` 在 JSON／人类可读结果中只汇总已确认的数值记录数与字符串链头；畸形报告以零和空串占位，同时保留 `ok:false`、`reason:'malformed'` 和退出码 1，不把非字符串字段强转输出。读取器对缺失顶层 `records`／`integrity` 的既有固定诊断仍由调用方捕获，不宣称这些入口错误已改成 verdict。测试使用临时真实报告 JSON 文件与真实 builder 生成的报告，覆盖空壳坏字段、嵌套 JCS 异常、正常验签与篡改检出；未新增全量报告 JSON Schema、字段语义校验或改动 HTML 内嵌浏览器复核脚本。
- 验证：新增 `tests/AuditReportShapeBoundary.test.ts` 2 条通过；与 `AuditReportPayloadJsonBoundary.test.ts` 2 条、`AuditReviewFix.test.ts` 4 条、`AuditCanonicalJcsGolden.test.ts` 4 条合计 12 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5023 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量套件；本次仅覆盖本地审计报告复核器的解码形状边界，不代表真实第三方取证交付、浏览器端复核验收或完整 W6 验收。

### 2026-12-22 W3/W4 会话 JSONL 扫描与会话列表拒绝数组记录和无效标识形状

- `SessionFileScanner.parseLine` 原先只排除 `null` 与非对象标量，顶层 JSON 数组被当作空事件对象返回，数组 `payload` 也被直接断言为对象。现拒绝顶层数组并仅保留对象载荷，对象载荷内的嵌套数组保持原值；坏行仍逐行跳过，最终回退到其他有效记录而非整份历史报废。`SessionCommand.describe` 原先对 `[]`、数字或字符串首行不加标记，`sessionId` 为数字、对象或数组时会强转成字段值甚至打印 `[object Object]`。现将非对象首行与非空字符串以外的 `sessionId` 标为既有 `(首行无法解析)`，用文件名兜底且不回显输入；合法字符串 ID、无 `sessionId` 的历史首行与整批列出行为保持。
- 实测（临时目录，未触碰真实用户会话）：纯数组、空数组与嵌套数组文件不再给摘要增加轮数或更新时间；`payload: []` 不再算作用户轮次；同目录合法会话的标签、轮次、模型和工作区仍被保留，模型用量仍正确聚合。`tests/SessionJsonlShapeBoundary.test.ts` 覆盖顶层数组和对象载荷/数组载荷、真实 `SessionCommand.run(['list'])` 的坏首行与合法邻居、真实 `SessionArchive.list/usage` 的摘要和用量。没有重写或修复任何会话文件，也未校验旁路摘要缓存；对象内部字段仍按原有行为由调用方按需读取，不能把这次修复宣称为完整 `SessionEventValidator` 校验。
- 验证：新增 `tests/SessionJsonlShapeBoundary.test.ts` 3 条通过；与 `SessionCommandList.test.ts` 1 条、`SessionTokenUsage.test.ts` 5 条、`SessionSidecarsShape.test.ts` 2 条合计 11 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5023 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量；本次只覆盖本地会话扫描/列表的 JSON 形状边界，不代表真实桌面界面、完整会话格式修复、运行中会话、发行 CLI 或完整 W3/W4 验收。

### 2026-12-22 W3/W7 CLI 内联 `--model-router` 畸形 JSON 返回固定参数错误

- `CliFlagTable` 的 `--model-router` 原先捕获 `JSON.parse` 失败却把原始参数 `raw` 与用法示例拼进错误消息，坏输入会透出完整参数正文；同时 `[]`、`null` 与标量也会被直接断言为 `ModelRouterConfig`。现语法失败与非数组对象顶层值统一拒绝为固定 `AppText` 错误 `--model-router 参数不是合法 JSON 对象（数组或标量无效）`，不回显原始参数、解析器正文或输入片段；合法 JSON 对象仍原样进入 `CliArgs.modelRouter`。`--model-router-file` 仍是独立路径旗标，文件解码及配置错误由既有 `CliBuildConfig` 路径负责。
- 实测 `--model-router <raw>` 与 `--model-router=<raw>` 两种形态对普通文本、截断、尾随垃圾、非法转义、BOM、空／空白、`null`、数组、数字、布尔与字符串均给出同一固定错误；缺值仍保留 `缺少参数值: --model-router`，合法对象、含空格位置参数、文件旗标分离与未传旗标行为保持；英文词条已补入 `AppText` 分片并通过覆盖门禁。
- 验证：新增 `tests/CliModelRouterInlineJsonBoundary.test.ts` 2 条通过；与 `CliModelRouterFileJsonBoundary.test.ts` 2 条、`AppTextCoverage.test.ts` 3 条合计 7 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5023 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量；本次仅覆盖 CLI 内联路由参数解析边界，不代表真实模型路由服务、外部模型连通性、真实 CLI 进程／发行包或完整 W3/W7 验收。

### 2026-12-22 W3/W7 CLI 系谱证书畸形 JSON 返回固定读取诊断

- `EvolutionCommand.verifyLineage` 原先把读取文件与 `JSON.parse` 放进同一 catch，并把 `String(err)` 拼入 `无法读取证书 <path>：`；坏 JSON 会带出原始解析器正文、位置及输入片段，不能和真实读取故障区分。现先读文件保留原 I/O 诊断（如 `ENOENT`），再独立解 JSON；仅语法失败统一报告 `无法读取证书 <path>：证书文件不是合法 JSON`，不回显解析器原文或证书内容，也不改写原文件。语法成功但非对象／缺字段的证书仍交由原有 `ProvenanceIssuer.verify` 形状守卫，返回常规 `malformed-certificate` 不合格结论，不误报成 JSON 语法错误。
- 实测普通文本、截断、尾随垃圾、非法转义、BOM 前缀、空／空白文件均得到固定错误且 stdout 为空；`null`／数组／数字／布尔／字符串仍产生既有不合格 verdict。真实内核内存台账生成并由测试 Ed25519 身份签名的证书经 CLI `--verify --trust` 仍验签通过，已验证资产重算通过、未证资产保留、人类可读／JSON 输出与签名被篡改时的 `signature-invalid` 结论不变；新增英文 `AppText` 文案通过覆盖门禁。
- 验证：新增 `tests/EvolutionLineageJsonBoundary.test.ts` 2 条通过；与 `AppTextCoverage.test.ts` 3 条、`SdkCommandJsonBoundary.test.ts` 2 条合计 7 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5022 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量；本次仅覆盖本地 CLI 证书文件解码边界，不代表真实多方信任分发、外部签发基础设施、发行包、完整治理台验收或 W3/W7 全量完成。

### 2026-12-22 W3 doctor 配置与权限清单畸形 JSON 返回固定诊断

- `DoctorRunner` 原先在 `checkConfig`、权限清单检查与模型探测中各自 `JSON.parse` 并拼接错误正文；坏输入会把原始 `SyntaxError`、解析位置、输入片段与前导 BOM 写进配置 `error`、问题清单及 `--probe-model` 诊断。另把 `null`／数组／标量误报为 `valid: true` / 权限清单可读。现统一经 `decodeJsonObject` 只接受 JSON 对象，语法失败与非对象顶层值均得到固定 `ConfigError` 文案 `文件不是合法 JSON 对象（数组或标量无效）`，诊断展示统一使用同一固定原因，不回显解析器正文、输入片段或秘钥字段。文件读取等 I/O 错误仍保留原诊断，不改写输入；字段级有效性仍由各处原有逻辑与真实装载链判断，未宣称 doctor 变成完整配置校验器。
- 实测 13 类坏输入（普通文本、截断、尾随垃圾、非法转义、BOM、空／空白、`null`、数组、数字、布尔、字符串）在配置与权限清单两处均只记对应固定原因，`config.valid=false` 与 `permissionsManifestReadable=false`，诊断文本不含输入 marker 或解析器词汇；原文件字节不变。合法嵌套对象、缺失权限清单、缺配置的原有报告，以及 `--probe-model` 的 mock 免联网行为保持；新增固定文案已补英文 `AppText`。
- 验证：新增 `tests/DoctorJsonBoundary.test.ts` 3 条通过；与 `AppTextCoverage.test.ts` 3 条、`WorkspaceMetadataJsonBoundary.test.ts` 2 条合计 8 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5022 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量；本次只覆盖本地 doctor 的 JSON 诊断边界，未连接真实模型服务、执行发行 CLI、端到端 OS 沙箱/端口探测或完整 W3/W4 验收。

### 2026-12-22 W3/W4 会话信封导入按内核校验拒绝畸形事件与越界展开

- `SessionTransfer.importOmni` 原先把信封 `events` 原样强转为 `SessionEvent` 并经 `reid` 写入：`string`／数组被展开为下标字段，`null` 触发裸 `TypeError`，缺 `type`／未知类型或负序号事件则可落入 `JsonlStorage`，随后被读取侧判为损坏。现仅接收 `events` 数组中的内核 `SessionEventValidator.isEvent` 有效记录，先校验每条并重编新 `id`/`sessionId`，再用同一 `SessionEventValidator.assertSequence` 拒绝重编流中的无效序号或重复标识；非法事件统一为带 `AppText` 的固定错误，不回显原始事件文本，且在任何新会话落盘前拒绝。
- `reid` 的 `session_meta` 仅展开非数组对象 payload；数组／字符串／数字／布尔／`null` 改为干净 `{ workspace }`，不再产生伪下标字段。有效带 `seq` 的事件照常重排，元数据对象保留原有字段并归入导入工作区；Claude Code 文本投影、空文件、缺 `events` 与非信封格式原有行为保持。内核共享校验器通过生成的 `host/kernel/util.ts` 单点对外，新增固定目录文案已补英文 `AppText` 并通过 `kernel:check`（459 源文件／52 包导入）。
- 验证：新增 `tests/SessionTransferImportBoundary.test.ts` 4 条通过（其中真实 `JsonlStorage` 导出→解析→写新存档→回读，验证原会话字节未改、重编后元数据/嵌套载荷保留且新会话可由内核读取；真实 `SessionCommand` 导入失败得到可读提示且不创建会话文件）；与 `AppTextCoverage.test.ts` 3 条、`SessionCommandList.test.ts` 1 条合计 8 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5022 导入/25 域）、`kernel:check`、`check:exports` 通过。未重跑全量；本次只覆盖这批会话信封导入形状与写入前拒绝，不代表导入后的所有工具 replay、跨设备迁移、桌面/发行验收或完整 W3/W4/W6 验收。

### 2026-12-22 W3/W7 CLI SDK `--params` 畸形 JSON 返回固定参数错误

- `SdkCommand.parseParams` 原先对 `--params` 直接调用 `JSON.parse`，语法错误沿 `SDK 调用失败` 输出原始 `SyntaxError`、解析位置和输入片段；数组与标量已另行拒绝，但坏 JSON 没有走同一错误口径。现将语法失败一并归一为既有固定提示 `--params 必须是 JSON 对象`，保留英文 `AppText` 词条与退出码 1，不拼接原始解析器消息或参数文本。解码仍在建立 WebSocket 之前完成，异常参数不调用注入的 `connect`、不发送 RPC，也不输出结果。
- 实测普通坏文本、截断、尾随垃圾、非法转义、BOM 前缀、数组、`null`、布尔、数字及字符串均得到固定 SDK 错误。内存假 socket 上，合法嵌套对象原样进入 JSON-RPC `params`，缺省／空白 `--params` 仍为空对象，响应打印、传输关闭及 `ping` 分派保持；缺 `--method` 仍是既有独立提示且不建连。
- 验证：新增 `tests/SdkCommandJsonBoundary.test.ts` 2 条通过；与 `AppTextCoverage.test.ts` 3 条、`CliWorkflowFileJsonBoundary.test.ts` 2 条合计 7 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5021 导入/25 域）、`check:exports` 通过。未重跑全量；未连接真实 SDK WebSocket 服务端、外部协议能力或发行包，本次只收敛本地 SDK CLI JSON 参数诊断与建连前拒绝边界，不代表完整 W3/W7 验收。

### 2026-12-22 CLI workflow 文件畸形 JSON 返回固定诊断

- `CliAgentCmds.runWorkflow` 原先把读取文件与 `JSON.parse` 放在同一个 catch，并把 `SyntaxError` 正文直接写进 `工作流文件读取/解析失败`；坏 JSON 会把解析位置、输入片段和前导 BOM 带到 CLI 诊断，容易被误认为 I/O 故障。现将文件解码提至 `loadWorkflowFile`，只把 JSON 语法失败固定为 `工作流文件不是合法 JSON`，外层输出 `工作流文件读取/解析失败: 工作流文件不是合法 JSON`，错误正文不拼接路径、解析器正文或输入片段；不改写输入文件。缺文件等读取失败仍保留原 I/O 诊断，合法解码后的工作流结构校验仍由 runner 负责。
- 实测普通文本、截断、尾随垃圾、非法转义、BOM 前缀与空文件均在读入前返回固定提示；缺文件仍报 `ENOENT`。合法 JSON 文件仍可解码并到达原有 `--help` 短路，缺 `--file`/`--resume-run` 仍为退出码 2 的用法提示；固定文案已加入英文 `AppText` 分片并通过覆盖门禁。
- 验证：新增 `tests/CliWorkflowFileJsonBoundary.test.ts` 2 条通过；与 `AppTextCoverage.test.ts` 3 条、`CliNativeMcpJsonBoundary.test.ts` 3 条、`CliModelRouterFileJsonBoundary.test.ts` 2 条合计 10 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5021 导入/25 域）、`check:exports` 通过。未重跑全量；仅覆盖本地 CLI 工作流文件解码边界，不代表工作流执行/恢复、真实 CLI 进程或发行包、外部模型与工具副作用或完整 W3/W7 验收。

### 2026-12-22 W3/W7 CLI native/MCP JSON 参数解码收敛为固定对象错误

- `CliBuildConfig.parseJsonObject` 原先直接 `JSON.parse` 并把结果断言为对象：畸形 JSON 走原生内核或 MCP 错误输出时带原始解析器正文和输入片段，数组／标量也可能进入原生工具参数或 `callTool`。现仅将语法失败和非数组对象的结果归一为固定 `ConfigError`（`JSON 参数必须是合法的对象（数组或标量无效）`），不回显解析器细节；原生审批、工具调用、MCP 调用共用该出口。MCP 参数提前到建立外部连接之前解码；未知键与嵌套对象照常解码。原生 `--submission` 保留任意合法 JSON 值供内核做结构校验，语法失败固定为 `native --submission 必须是合法 JSON`，不回显原始 `SyntaxError`。
- 实测坏 JSON／数组／标量与合法控制样本（MCP 缺省／空白参数仍为空对象，原生显式空白参数仍视为非法）；合法原生审批样例如常返回 `allow`，合法标量提交仍到达内核的 `kind must be a string` 形状诊断。新增两条固定文案加入英文 `AppText` 分片并通过目录覆盖门禁。
- 验证：新增 `tests/CliNativeMcpJsonBoundary.test.ts` 3 条通过；与 `AppTextCoverage.test.ts` 3 条、`CliModelRouterFileJsonBoundary.test.ts` 2 条、`UnconfiguredModel.test.ts` 2 条合计 10 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5021 导入/25 域）、`check:exports` 通过。未重跑全量；未连接成功的外部 MCP 服务器或执行真实工具副作用，本次仅覆盖本地 JSON 参数解码与诊断边界，不代表真实 CLI 进程/发行、远程 MCP 协议或完整 W3/W7 验收。

### 2026-12-22 W3/W7 OIDC JWT 与登录中间态 JSON 解码收敛为固定错误

- `OidcClient.decodeJwt` 原先把解码的 JWT 头部／载荷 JSON 直接断言为对象，语法失败抛出未包装的 `SyntaxError` 及解析器原文；数组或单个非对象值反而会被当作头部／载荷放行。现仅将头部／载荷 JSON 解码语法失败归一为 `非法 JWT：头部或载荷无法解析`；成功解码后要求二者均为非数组对象，否则给出 `非法 JWT：头部或载荷必须是对象`。签名验证与 id_token 声明校验实现未改，段数校验保持；本入口仍只解码三部件、不验签。
- `OidcClient.readAuthState` 先前直接 `JSON.parse` 文件并把原始解析消息从 CLI 回调失败路径透出；对象检查也未拒绝数组。现中间态语法失败固定为 `auth state 形状非法：JSON 无法解析`，非对象／数组保留固定 `不是对象` 拒绝，不回显原始解析文本，也不写回文件或被读入为有效中间态。有效的 `state`、`nonce`、PKCE verifier、10 分钟 TTL、形状校验、缺失字段与写入后读回保持。已将三条固定文案加入英文 `AppText` 分片并通过现有覆盖门禁。
- 验证：新增 `tests/OidcClientJsonBoundary.test.ts` 2 条通过（两种 JWT 段的截断／尾随／坏转义／BOM、孤立数组与标量及合法控制样本；真实临时中间态文件重复读回不改字节、有效对象与过期／缺字段／文件缺失语义保持）；与 `AppTextCoverage.test.ts` 3 条、`W11SecretProvider.test.ts` 11 条合计 16 条通过，另在三类固定新文案的英文语言输出上实跑抽检。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5020 导入/25 域）、`check:exports` 通过。未重跑全量；本次只收敛本地 OIDC JSON 解码与错误边界，不代表真实 IdP、RS256 签名端到端、OS 凭据／企业 SSO 运行流程或完整 W3/W7/W11 验收。

### 2026-12-22 审计报告载荷 JSON 语法错误收敛为固定诊断

- `AuditReportStore.parseJson` 此前在裸 JSON 与 HTML/Markdown 内嵌载荷的共用回读入口中，把 `JSON.parse` 的原始异常正文拼入诊断；载荷截断、尾随内容或坏转义会把解析位置与输入片段带入报错。现仅将 JSON 解码语法失败改为带报告路径和 `审计载荷不是合法 JSON（语法错误；原数据保持不变）` 的固定 `Error`，不再拼接原始解析器消息；不改写报告或原输入。
- 实测截断、尾随垃圾、非法转义在裸 JSON 文件回读与 HTML 载荷解析均得到固定诊断。真实 builder 生成的 JSON、HTML、Markdown 报告仍可原子写入、回读并复核通过；HTML/Markdown 内嵌载荷照常带生成时 `artifact.sha256`，不改变渲染与整文件自指纹。合法 JSON 的对象／字段诊断、载荷缺失诊断，以及改动带链记录后 `hash` 校验失败的既有行为保持。
- 验证：新增 `tests/AuditReportPayloadJsonBoundary.test.ts` 2 条；与 `AuditReviewFix.test.ts` 4 条、`AuditCanonicalJcsGolden.test.ts` 4 条合计 10 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5020 导入/25 域）、`check:exports` 通过。未重跑全量；本次仅覆盖本地审计报告 JSON 解码的错误文案边界，不代表浏览器内复核脚本实跑、签名出证、真实第三方验证或整包验收完成。

### 2026-12-22 W3/W7 CLI `--model-router-file` 畸形 JSON 返回固定配置错误

- `CliBuildConfig.resolveModelRouter` 此前直接对路由配置文件执行 `JSON.parse`；语法错误是未包装的原始 `SyntaxError`，会把解析位置与输入片段暴露到 CLI 诊断。现只把文件内容解码的语法失败转为 `ConfigError`：带选项与该文件路径，固定 `模型路由文件不是合法 JSON`，不回显文件内容、解析器消息或解析位置；不写回文件，也不会带着坏文件路由配置进入后续装配。
- 真实临时文件实测：普通文本、截断、尾随垃圾、非法转义与 BOM 前缀均得到同一固定配置错误，原字节不变。合法路由对象可读回，`--model-router` 的内联合并仍覆盖同名字段，无文件参数时的返回保持；文件缺失仍保留 `ENOENT` 读取错误，不混作 JSON 语法错误。成功解码后的 `modelRouter` 结构校验仍由内核负责，本次未改其规则。
- 验证：新增 `tests/CliModelRouterFileJsonBoundary.test.ts` 2 条，与 `UnconfiguredModel.test.ts` 2 条、`CliReasoningFlag.test.ts` 3 条合计 7 条通过；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5020 导入/25 域）、`check:exports` 通过。未重跑全量；只覆盖本地 CLI 路由文件解码，不代表真实 CLI 进程/发行、内核路由校验重做或完整 W3/W7 验收。

### 2026-12-22 W3/W7 CLI `--skills` 技能包畸形 JSON 返回固定配置错误

- `CliSkillFlags.loadFile` 此前把 `JSON.parse` 的 `SyntaxError` 原文拼进普通 `Error`，将解析位置、输入片段或前导 BOM 暴露到 CLI 诊断，与同路径签名／结构校验使用的 `ConfigError` 不一致。现 JSON 语法失败只抛 `ConfigError`：带 `--skills <path>` 来源与固定 `JSON 解析失败`，不回显解析器消息、位置或输入片段；不写回输入，语法失败时不执行签名信任校验与技能归一化。文件读取失败、`SKILL.md` 解析及名称/字段结构校验保持原错误语义。
- 临时真实技能文件实测：非 JSON、截断、尾随内容、非法转义、BOM 前缀及空文件均得到 `配置错误: --skills <path>: JSON 解析失败`，原字节保留。有效数组与 `{ skills: [...] }` 包装、多文件去重／同名后值覆盖与内联合并结果、空清单、成功解码后的字段校验错误、无效 Markdown 与缺文件诊断均保持。
- 验证：新增 `tests/CliSkillFlagsJsonBoundary.test.ts` 2 条，与 `CliFlagsDiscipline.test.ts` 3 条、`CliReasoningFlag.test.ts` 3 条合计 8 条通过；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5020 导入/25 域）、`check:exports` 通过。未重跑全量；只覆盖本地 CLI 旗标技能文件解码，不代表真实 CLI 进程/打包发行、签名信任锚配置或完整 W3/W7 验收。

### 2026-12-22 W10 归入项目的会话元数据改写拒绝展开非对象 payload

- `SessionWorkspaceAssigner.assign` 原先把命中的 `session_meta` 行断言为对象后直接展开 `payload`：字符串会变成字符下标字段、数组会变成下标字段、数字/布尔变成空对象，再写入目标工作区并覆盖原行；只应是坏行跳过的数据被改写成带伪字段的新对象。现解析结果必须是真正的非数组对象、`type` 为 `session_meta`，且 `payload` 缺失、`null` 或非数组对象才在原位补写 `workspace`。字符串、数组、数字、布尔等畸形 payload 行保留原文并跳过，若没有其他可改写元数据，则按既有口径追加仅含 `workspace` 的干净 `session_meta`，仍返回 `{ ok: true, workspace: normalized }`。
- 真实临时存档实测：混合畸形行与合法对象行时，合法对象原位更新并保留原有字段、畸形行及其余行字节不变、不重复追加；仅畸形元数据的存档不把字符／下标字段带入回退标记，追加后可被 `SessionArchive.list` 解析出归一工作区。缺失/`null` payload、普通对象、非法目标拒绝且在写文件前返回并保留原字节等既有行为保持。
- 验证：新增 `tests/SessionWorkspaceAssignerShape.test.ts` 3 条通过（含真实 `SessionArchive.list` 读回与畸形行字节不变）；与 `SessionPinned.test.ts` 3 条、`LiveSessionArchive.test.ts` 1 条合计 7 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5020 导入/25 域）、`check:exports` 通过。未重跑全量；本次仅覆盖本地会话存档元数据 payload 的形状守卫，不代表完整 RPC 运行中租约/并发、跨设备同步或真实桌面、W10 整包验收。

### 2026-12-22 W10 会话侧车标题表与排序名次表不再把数组下标当作会话 ID

- `SessionSidecars.readTitles` 只排除非对象，未排除数组；`sessions.meta.json` 为 `["alpha","beta"]` 时返回 `{"0":"alpha","1":"beta"}`，与自身“结构不符/损坏回落空表”的文档口径不符，也会在下一次正常改名保存时把数组索引伪标题写入新映射。现增加数组拒绝，改为返回空表，原文件不改写。
- `SessionRanking.parse` 的 v2 分支对 `rank` 仅检查非 null 对象，数组会被 `Object.entries` 变成数字键字符串名次；例如 `{"v":2,"at":100,"rank":[4,9]}` 曾被读成 `{"0":4,"1":9}`。现要求 `rank` 为无数组对象，数组秩表回落空表并保留原 `at`；合法旧版顶层 `string[]`（含跳过非字符串项）仍按 v1 位置名次兼容。
- 验证：新增 `tests/SessionSidecarsShape.test.ts` 2 条通过（真实临时侧车文件：数组/标量/劣化 JSON 的标题与秩表均回落默认且原字节不动；合法对象标题/非字符串值过滤、正常写回递增 `rev`／写后读回恢复、v1 字符串数组兼容，以及 `SessionRanking.densify` 邻接）；`SessionPinned.test.ts` 3 条、`LiveSessionArchive.test.ts` 1 条合计 6 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5020 导入/25 域）、`check:exports` 通过。未重跑全量；仅收口本地标题与排序名次形状，不改变名次数值范围/唯一性或前端拖拽排序，不代表真实 RPC/桌面、性能长会话或完整 W10 验收。

### 2026-12-22 W8/W11 本地 webhook 密钥库只接受解密后的字符串映射

- `CollaborationSecretVault.load` 验证了 AES-GCM 认证，却把解密后的 JSON 直接断言为 `Record<string, string>` 再 `Object.entries`：经过真实认证的数组或字符串会分别被展开为数字键／字符下标键和值；合法对象中非字符串的键值则静默略过。这只发生在错误的已认证载荷形状上，不代表认证绕过或磁盘密钥泄露，但会让不属于持久化 `set()` 写入格式的数据成为可由 `get()` 查询的伪密钥条目。现仅在明文解析后要求顶层是无数组的对象，否则按既有损坏口径返回空镜像；合法对象的字符串条目保留、非字符串值仍略过。未改密文封装、认证、密钥生成或 API。
- 密钥库保持损坏即回落空表的恢复口径：测试中的数组/字符串/数字/布尔/null 已认证明文在重启载入后一律查无条目，不因载入改写原密文或轮换密钥；随后显式写入可正常加密并跨重启读回。正常多条目读写删除、合法对象混入非法值时的逐条过滤、损坏信封及被篡改认证标签的拒绝均保持，原字节保留。
- 验证：新增 `tests/CollaborationSecretVaultJson.test.ts` 2 条通过；`CollaborationGovernance.test.ts` 定向回滚/轮换及签名畸形请求邻接过滤运行 5 条通过（4 条未运行、不视为验收）。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5020 导入/25 域）、`check:exports` 通过。未重跑全量；本次只覆盖本地解密 JSON 的记录形状，不代表 OS 密钥链/安全硬件隔离、真实 GitHub 送达、跨主机同步或完整 W8/W11 验收。

### 2026-12-22 W8 SQLite 交付 outbox 畸形载荷记录固定重试错误而不落入原始解析文本

- `DeliveryOutboxPublisher.params` 原先把持久 `outbox.payload_json` 直接交给 `JSON.parse`；合法 JSON 的形状错误已有 `Malformed delivery outbox payload`（`effect: none`）拒绝，但尾随、截断、非法转义或 BOM 的语法失败会由 `flush` 的最外层 catch 记入原始解析文本到 `outbox.last_error`，使技术性存储细节进入可诊断记录，而不是既有固定错误。现在仅在 JSON 解码处把语法故障归一为同一固定应用错误；`flush` 仍不抛出、保持该行未发布、递增 attempts 并中止后续行以保留顺序，通知器收到的事件与三个坐标字段未变。
- 在临时真实 SQLite 中验证：在正常前置行可照常发布（含 limit 1），坏载荷不触达通知器、原 `payload_json` 原样留证而 `last_error` 只保存固定文本、重复 flush 保持待重试且后续行不越序；修复存储值为合法载荷后原待发行按顺序恢复发布并清除错误。既有非对象/缺字段/类型错误、跨交付 scope 的正常事件发布、传输异常后的重试和关闭语义通过。
- 验证：新增 `tests/DeliveryOutboxJsonBoundary.test.ts` 2 条，与 `CollaborationScopedStateContract.test.ts` 3 条、`SqliteDeliveryOrderRows.test.ts` 3 条合计 8 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5020 导入/25 域）、`check:exports` 通过。未重跑全量；本次只覆盖本地 SQLite 交付 outbox 载荷解码与其失败证据，不代表真实 SSE/WS 传输、跨进程投递或完整 W8 验收。

### 2026-12-22 W8/W4 旧交付快照读取不再透出原始 JSON 解析异常，保留备份恢复证据

- 旧 `DeliveryRepository.read` 在构造与持锁刷新时直接 `JSON.parse` 主文件，再对失败回退到备份并同样直接解析。结构损坏能走既有校验，但截断、尾随、坏转义或 BOM 令原始 `SyntaxError` 漏出，并被保守包装为携带解析细节的 `internal/possible`；失败日志也直接记录原始错误文本，可能含存储片段。现主文件和备份统一经私有 `readFile`：只把文件 JSON 语法故障归一为固定 `internal`、`effect: possible`、不可重试的 `Malformed persisted delivery ledger`，不回显输入或解析位置；仍遵守旧快照可能已经产生外部副作用而保守 `possible` 的既有合同，结构/回执验证错误与普通文件 I/O 错误分开保留。
- 在临时目录实测中，主文件坏 JSON 不覆盖原字节、不误隔离，也不写入新状态；持有写租约的实例在 `list`/`get`/`commandChange`/`change`/`add` 刷新前拒绝，不运行变更回调、不写回坏文件。无可用备份时主/备畸形 JSON 均保留原文；有效且完整校验的备份仍可恢复并隔离主文件，主/备原字节保留、合法回执可重放，恢复后正常新增/更新。修复仅针对旧 JSON 文件解码，不改变 SQLite 权威路径。
- 验证：新增 `tests/DeliveryLedgerJsonBoundary.test.ts` 2 条；与 `DeliveryCommandReceipts.test.ts` 2 条、`DeliveryOrderMigrationContract.test.ts` 1 条合计 5 条通过；`DeliveryRequirements.test.ts` 仅环境邻接过滤运行 1 条通过（其余 15 条未运行）。六工程 `typecheck`、`typecheck:tests`、`arch:modules`（965 文件/5020 导入/25 域）、`check:exports` 通过。未重跑全量；仅覆盖本地旧格式交付文件解码，不是真实任务中心/RPC/桌面、强杀恢复、非法权限 I/O 或完整 W4/W8 验收。

### 2026-12-22 W8/W10 SQLite 工作区元数据读取拒绝畸形持久 JSON 并统一错误边界

- `WorkspaceMetadataStore.read` 此前直接把 `workspace_kv.value_json` 交给 `JSON.parse` 并断言泛型：存储值截断、尾随垃圾、非法转义或前导 BOM 会让原始 `SyntaxError` 逃出；`QuotaStore`（`quota/settings`）的读取与写入前的读取以及 `SessionModeStore`（`session-mode/*`）的查询、更新和清除都经同一入口透出解析位置等底层错误。现只在 JSON 解码处捕获语法故障，统一抛本地化固定 `internal`、`effect: none`、不可重试错误，不回显载荷或解析细节；缺失行仍返回 `undefined`，合法对象、数组、标量、布尔和 `null` 原样返回，未把字段形状错误或非 JSON 数据故障误归到这里。
- 对实际 SQLite 中的坏元数据记录，直接读取、配额读/写及会话模式读/改/清均在修改前稳定失败；坏行原值、版本和同工作区的其他合法行保留，恢复合法值后同一运行时能正常读写。已将固定错误加入英文 `AppText` 分片并通过既有覆盖门禁。
- 验证：新增 `tests/WorkspaceMetadataJsonBoundary.test.ts` 2 条通过（真实临时 SQLite、每轮注入五类语法损坏并覆盖直接读取、配额的读和写、会话模式的读改清、邻接合法会话、字节/版本保留、同一运行时恢复写入，以及合法 JSON 各标量/对象/数组与缺行兼容）；`WorkspaceMetadataMigrationContract.test.ts` 1 条、`QuotaBudgetBounds.test.ts` 2 条、`AppTextCoverage.test.ts` 3 条合计 8 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5020 导入/25 域）、`check:exports` 通过。未重跑全量；本次仅覆盖本地 SQLite `workspace_kv` 读取的 JSON 语法边界，不代表自动修复/隔离损坏库、合法 JSON 的域形状校验重做、真实 RPC/桌面、系统凭据或完整 W8/W10 验收。

### 2026-12-22 W8/W4 交付依赖准备不再透出 package.json 原始解析异常

- `DeliveryEnvironmentManager.prepare` 在 lockfile 策略下直接 `JSON.parse(readFileSync(package.json))`，非 JSON 清单、尾随内容、转义错误或 BOM 前的合法对象会让原始 `SyntaxError` 逃出并夹带解析位置或输入片段。现 `readManifest` 只把语法解码故障归一为本地化固定 `validation_failed`、`effect: none`、不可重试错误，不回显解析文本；非对象仍由既有 `DeliveryInput.record` 返回固定校验错误。坏清单不调用包管理器探测／安装，不填写 `preparation`，不改写清单字节；合法清单（含缺声明时的原锁文件校验）、正常准备提交流程、manual 与缺文件的显式 no-op 保持。
- 定向检查同时发现 `AppTextCoverage` 有三条此前遗漏的英文词条（`非法上报值：`、非法 UTF-8 补丁预览、无效证据包结构），已补齐同键精确译文，未改调用契约或错误码。
- 验证：新增 `tests/DeliveryEnvironmentManifest.test.ts` 2 条通过（实际临时清单 + 受控 runner 覆盖语法变体、坏路径无副作用、原字节保留、合法 npm@10.0.0/lockfile 准备提交流程、非对象／缺声明兼容、manual／缺清单 no-op 及中英文固定错误）；`AppTextCoverage.test.ts` 3 条、`TaskContractEnforcer.test.ts` 7 条、`ProofVerifierBoundary.test.ts` 3 条、`ControlProof.test.ts` 4 条、`FleetPatchPreview.test.ts` 3 条通过；`DeliveryRequirements.test.ts` 仅运行环境端口/锁文件过滤邻接 1 条通过（其余 15 条跳过，不视为本轮验收）。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5019 导入/25 域）、`check:exports` 通过。未重跑全量；本次只收口清单 JSON 解码和所列本地化词条，不含真实 npm/pnpm/yarn 安装网络、读取权限故障（如目录路径）、任务中心恢复或完整 W4/W8 验收。

### 2026-12-22 W8/W4 SQLite 交付订单行与旧订单导入统一校验畸形持久文档

- `SqliteDeliveryRepository` 的订单行读取此前直接 `JSON.parse(payload_json)` 并断言为 `DeliveryOrder`：`list`/`get` 对截断或尾随垃圾 JSON 抛出原始 `SyntaxError` 并可能回显存储片段；合法 JSON 的 `null`、数组、标量或缺少结构域/非法状态/负数或超安全版本/错误 id 等行会被当作有效订单返回。`add` 的幂等重放也原样返回此类载荷；首次从旧 `orders.json` 导入时 `JSON.parse` 同样漏出原始错误。现统一经 `decodeRow` 先以现有 `DeliveryStoredState.parse` 校验完整订单（保留合法扩展字段兼容），再核对 id、请求 id、状态、版本和更新时间与行内索引列一致，返回隔离克隆；非法行或损坏旧文件统一为固定 `internal`、`effect: none`、不可重试错误，不回显载荷或解析细节，不返回坏行，也不丢弃其他合法订单。
- 坏行拒绝发生在修改回调前，`list`/`get`/重复 `add`/`change`/`commandChange` 不写订单、序号或 outbox；失败导入保留原 `orders.json` 字节、不留 scope／订单／导入摘要，修复文件后可正常一次性导入。正常新增、修改、读取与旧文件迁移保持。
- 验证：新增 `tests/SqliteDeliveryOrderRows.test.ts` 3 条（真实临时 SQLite 与旧文件：多种 JSON 语法/非对象/结构域/状态/版本坏载荷，所有读取与命令入口，零回调且无副作用，索引列与载荷不一致覆盖五个字段，失败导入留证和恢复）；与 `DeliveryCommandReceipts.test.ts`、`DeliveryOrderMigrationContract.test.ts` 合计 6 条通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5019 导入/25 域）、`check:exports` 通过。只覆盖本地 SQLite 交付订单行及导入边界，不是 RPC/任务中心端到端、磁盘损坏修复、强杀恢复或完整 W4/W8 验收；未重跑全量套件。

### 2026-12-22 W8/W4 行内 diff 评论持久记录按结构域校验并拒绝非安全行号

- `DiffCommentStore`（旧 JSON 与迁移后的 SQLite）此前仅验证类型宽松上限：旧 JSON 循环对 `null` 项读属性直接让整个列表回落为空、丢失同文件有效评论；负数/小数/超出安全整数的行号、空白正文、坏时间戳和越界/绝对/含控制字符的文件路径仍会作为有效评论返回，`add` 接受超出安全整数甚至无法写入 SQLite INTEGER 的 `line`。现 JSON 与 SQLite 两后端共享 `validateRecord` 逐条校验：id 为非空白文本且无 NUL，正文非空白，侧别为 `old`/`new`，行号为非负安全整数，时间戳可解析，路径经同一个 `RepoPathGuard` 验证属于工作区并保留原始存储拼写；非法项略过且有效邻居保留，JSON/SQLite 原样留证不改写。`add` 改用非负安全整数上限，非法行号无写入；正常新增、删除、读取、旧字段语义和迁移一次性导入兼容保持。
- 验证：新增 `tests/DiffCommentStoreValidation.test.ts` 3 条与 `WorkspaceMetadataMigrationContract.test.ts` 1 条共 4 条通过（真实临时旧 JSON/SQLite 文件与元数据迁移：`null`/数组/标量及各类结构域坏项逐项隔离、合法评论保留并原路径拼写不改写、损坏文件仍 fail-open、`line` 下界/小数/非有限/超安全整数拒绝且无写入、合法最大安全整数落盘、SQLite 真实约束错误不再由 guard 触发、删除与正常新增邻接）。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5019 导入/25 域）、`check:exports` 通过。这是本地评论数据校验边界及 `changes.comments` 服务层修复，不表示真实 RPC/前端面板、桌面、SQLite 磁盘损坏自动修复或完整 W4/W8 验收完成；未重跑全量套件。

### 2026-12-22 W1/W3/W8 本地 daemon PID 文件严格解码，避免尾随脏文本被当作存活进程

- `DaemonStatusProbe`（`daemon.status` RPC）与 `DaemonController`（CLI daemon 外观）原各自读取 PID 文件：纯文本分支仅 `Number.parseInt(raw, 10)`，`<当前pid>garbage`、带正号／前导零或尾随字段会被截断后当作存活 PID；JSON 分支未校验启动时刻，非法/空值会被静默丢弃而仍报告 running；超出安全/系统 PID 范围的数字只在后续信号处失败。两处现在共用 `DaemonPidRecord`：纯文本只接受规范十进制正整数，JSON 只接受普通对象内明确正安全整数且不超出 Node 信号可表示范围的 `pid`；可选 `startedAt` 存在时必须是正安全整数，否则整条记录无效。兼容正常旧的纯数字 PID、JSON `{pid}` 和带合法 `startedAt` 的记录；读取失败返回未运行而不是抛异常，不修改原字节，也不把不可验证身份记录交给 stop 发送信号。
- 验证：新增 `tests/DaemonPidRecord.test.ts` 3 条通过（真实临时 PID 文件、两套读取入口及 stop 的当前存活进程防护；规范格式正常识别、尾随/前缀/非对象/非安全整数/非法启动时刻不报告运行、探测不改文件、坏身份记录不会触发 stop 信号）。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（965 文件/5019 导入/25 域）、`check:exports` 通过。未重跑全量套件；这是本地 PID 文件解码边界，不等于真实 daemon 启动/停止生命周期、跨平台 WMI 身份校验、桌面或完整 W1/W8 验收完成。

### 2026-12-22 W8 协作台账拒绝畸形持久文档并保留损坏证据

- `CollaborationStore.read` 原先把 SQLite `document` 直接 `JSON.parse` 后交给状态校验器，台账文档截断、损坏或非文本时会从构造器与读写路径逃出原始 `SyntaxError`/`TypeError`，错误正文可能夹带保存的业务片段；而且宿主租约模式下失败打开后的同进程重开也会先报解析异常。现新增私有文档解码：非字符串、非法 JSON 统一抛内部、`effect: none`、不可重试的固定错误，不回显原文或解析详情，也不改原文档字节。合法 JSON 的后续状态校验规则（包括顶层非对象、未知 schema、账本余额不一致等）保持不变；读失败不会执行变更回调，事务回滚且后续恢复原文档后正常读写。
- 验证：新增 `tests/CollaborationStoreJsonBoundary.test.ts` 2 条，与 `CollaborativeDelivery.test.ts` 的既有损坏账本失败闭合 1 条共 3 条定向通过（真实临时 SQLite；打开/租约打开/读/写各路径，文本截断与缺失内容、blob 类型、错误原字节保留、失败打开不残留租约、失效文档下的读写回滚与恢复、既有余额不一致校验邻接）。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（964 文件/5017 导入/25 域）、`check:exports` 通过。未重跑全量套件；这是本地协作 SQLite 文档边界修复，不是磁盘损坏自动修复、WAL 全面恢复证明、真实桌面 GUI 或完整 W8 验收完成。

### 2026-12-22 W8 协作诊断模型畸形 JSON 不泄露原始输出并保持原有计费

- `CollaborationExecution.diagnose` 先前对模型返回文本直接 `JSON.parse`，语法损坏会抛出带原始输出片段的 `SyntaxError`；模型输出可能夹带凭据或失败上下文。现在通过 `CollaborationInput.modelJson` 统一解析模型文本：保留原有首尾空白、代码围栏剥离、合法 JSON 对象与字段归一规则；无效语法统一固定为内部、`effect: none`、不可重试的交接错误，不回显原始模型文本。顶层 `null`/数组/标量继续按对象要求拒绝为无副作用校验错误；已有字段不完整校验与越界诊断文件拒绝语义不变。
- 诊断请求已真实调用计费模型：坏输出不追加诊断、不推进修复轮次或订单版本、不写诊断审计；但已发生的模型调用继续按既有计量结算，不伪造免费调用或释放真实成本。正常诊断重放仍复用同名证据的已存诊断而不重复调用模型。此项只覆盖模型输出语法/形状边界及本地诊断状态，不涵盖真实模型提供方、协作持久化文档损坏恢复或完整 W8 验收。
- 验证：`tests/CollaborationRemote.test.ts` 新增 1 条（真实临时 SQLite 协作台账与真实执行服务、受控模型），与既有修复诊断/PR 恢复 2 条、`tests/DeliveryModelOutput.test.ts` 3 条共 6 条通过（畸形未闭合、缺值、尾随文本及损坏围栏 JSON 的固定错误与无标记回显、顶层非对象校验、正常字段不完整拒绝、逐次调用已结算计量与预留归零、不写诊断/修复/审计、有效诊断落库与幂等重放）；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（964 文件/5017 导入/25 域）、`check:exports` 通过。未重跑全量套件。

### 2026-12-22 W8 协作入口与 GitHub 上游畸形 JSON 不再外泄原始解析异常

- `CollaborationTeamGateway` 的成员 `/api`、`CollaborationWebhooks.receive` 与 `GitHubDeliveryClient.call` 对请求或上游响应直接 `JSON.parse`：语法损坏会逃出原始 `SyntaxError` 及其解析正文，成员网关还会以 `effect: possible` 的内部错误返回解析器片段，上游 GitHub 响应解析失败同样绕过结构化错误边界。现 `CollaborationInput` 统一封装边界解析：成员请求和签名 webhook 的非法语法或非对象顶层转为 `validation_failed`、`effect: none`、不可重试的固定消息，鉴权与签名顺序不变，拒绝的请求不派发操作、不写 webhook 元数据、回执、审计或修复任务；成员网关返回有界 400 结构化错误。
- `GitHubDeliveryClient` 保留空响应为 `{}` 与合法 JSON 数组/对象值，仅把语法损坏转为固定内部错误、不可重试，`effect: possible`（上游变更请求的结果仍可能已经生效），不回显任何上游响应正文。本次不改变集合查询/对象字段的既有形状校验。
- 验证：`tests/CollaborationGovernance.test.ts` 新增 1 条签名畸形 webhook 回归，`tests/CollaborativeDelivery.test.ts` 扩展成员网关与 GitHub 适配器回归，定向按名称运行两文件相关 7 条全部通过（真实临时 SQLite 协作库、真实 HTTP 成员网关与 HMAC 校验、畸形/顶层非对象输入无副作用且不泄露标记、拒绝后正常签名载荷与重复投递仍工作、空响应与合法数组保持、合法 GitHub 工作流邻接）；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（964 文件/5017 导入/25 域）、`check:exports` 通过。未重跑全量套件；这是外部 HTTP/上游 JSON 解析边界修复，不代表真实 GitHub 网络集成、模型诊断 JSON 边界、协作持久化文档损坏恢复或完整 W8 验收完成。

### 2026-12-22 W6 操作账本读取拒绝畸形持久 JSON 并保持稳定错误

- `OperationsRepository` 从 SQLite 读取输入、进度、错误、结果与事件时直接 `JSON.parse` 并作类型断言。损坏或形状不符的 JSON 会向调用路径抛出原始 `SyntaxError` 或 `TypeError`，反序列化失败文本可能带出存储片段；`null`/数组输入、标量或数组进度与事件还被当成 `Record` 返回。现保留原有可合法表示的结果值（含结果 `null`、标量、数组与对象）及错误自由字段归一规则；输入、进度与事件数据必须是 JSON 对象，其余 JSON 损坏统一为内部、`effect: none`、不可重试的固定错误，不输出原始解析正文，不修改记录或状态。`require`/历史回放及列表、恢复候选、活跃读取、事件读取复用同一解码边界。
- 验证：`tests/OperationsLedgerContract.test.ts` 新增 1 条后共 5 条通过（真实临时 SQLite 操作账本；正常输入/结构化错误及合法 `null` 结果保持、各类损坏语法和非法形状拒绝且不回显标记、畸形记录不会被列表/恢复候选/活跃查询返回、正常状态机与重启恢复/取消邻接）；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。未重跑全量套件；这是本地持久操作的读取边界修复，不代表真实 RPC/桌面崩溃后恢复端到端、源数据库磁盘损坏自动修复或完整 W6 验收完成。

### 2026-12-22 W8/W6 交付持久命令回执拒绝畸形重放快照

- 两套交付仓储的重放入口都把持久化回执当成已提交订单，却没有校验响应结构：旧 `DeliveryRepository` 读文件时仅检查 `response` 是非空对象、`digest` 是字符串，畸形 `response`（如伪造状态、缺少验证项、错误订单 id 或泄露标记）仍可在重启或持锁刷新后作为成功命令结果返回；`SqliteDeliveryRepository` 仅比较回执摘要，匹配摘要的畸形响应同样被原样返回。回执形状错误、JSON 损坏或摘要非 64 位十六进制也没有统一的只读校验。
- 新增 `DeliveryCommandReceipts` 共用校验：旧文件逐条（含其他订单记录）核对 id/幂等键形状、64 位摘要和响应订单，并要求响应 id 与记录一致；SQLite 在重放前解析并校验回执与完整订单快照，通过已有 `DeliveryStoredState` 规则后才返回隔离克隆，合法但摘要不同的请求继续为幂等冲突。任一畸形记录统一为内部、无副作用、不可重试的固定错误，不执行变更回调、不泄露响应细节；SQLite 事务不修改订单、回执、序号或 outbox。旧文件无有效备份时保留原字节，备份候选也须通过回执校验后才可恢复并隔离损坏主文件。
- 验证：新增 `tests/DeliveryCommandReceipts.test.ts` 2 条与既有 `CollaborationScopedStateContract` 3 条、`DeliveryOrderMigrationContract` 1 条共 6 条通过（真实旧快照文件/备份、真实 SQLite 临时库、畸形响应及各结构损坏不触发回调且不改文件或事务状态、合法备份恢复、正常幂等重放、非法摘要/缺键/陌生秘密字段、SQLite 冲突与重放邻接）；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`（964 文件/5017 导入/25 域）、`check:exports` 通过。未重跑全量套件；本次是本地持久化命令回执校验，不代表真实桌面长会话崩溃恢复端到端、旧客户端所有数据形态或完整 W6/W8 验收完成。

### 2026-12-22 W10/W4 本地配额预算归一为有限正安全整数

- `QuotaStore`/`QuotaService` 原只检验正有限数，`0 < dailyTokens < 1` 向下取整后会把 0 落盘；对象直接写入返回 0，但下一次读取又把非法 0 回退成 100 万缺省预算，服务状态路径也可能返回 0，形成写入与重读不一致。超大有限预算落盘后读取仍接受，但 `QuotaService` 乘模型倍率/模型数可能产出 `Infinity` 生效额度并被存储为 JSON `null`。现两处写入共享同一归一化：有限正数向下取整后仍须为正安全整数（上限 `MAX_SAFE_INTEGER`），非法输入统一 `validation_failed`、无副作用且不改原文件；旧配置中小数正数继续按向下取整读回，0/负数/非有限/超范围或非数值字段仅读取兜底缺省，保留原字节。基准预算合法上限下乘档位倍率、模型数及百分比计算仍为有限数。
- 验证：新增 `tests/QuotaBudgetBounds.test.ts` 2 条与 `tests/SessionTokenUsage.test.ts` 5 条、`tests/WorkspaceMetadataMigrationContract.test.ts` 1 条共 8 条通过（真实临时配额文件与旧字节、0.5/0.999 等亚一值拒绝且未落盘、最大合法安全整数与乘倍率后有限状态、超范围与非有限值拒绝不改文件、损坏字段读取回退、正常小数归一、真实 `SessionArchive`/SQLite 元数据迁移邻接）；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。未重跑全量套件；该修复仅约束本地预算输入与显示，不代表真实 `quota.set` RPC 端到端、厂商账单、桌面 UI 或完整 W4/W10 验收完成。

### 2026-12-22 W8 影响报告豁免记录逐条校验而非静默忽略

- `ImpactReportStore` 声明损坏的豁免追加日志 fail-closed 并保留原字节，但 `dismissalsOf` 仅 `JSON.parse` 后按报告 id/摘要过滤，完全未校验记录结构：畸形 JSON 对象、空白的理由或主体、错误摘要长度、非法报告 id/时间与非对象数组/标量会被静默丢弃；一条缺少目标键的畸形记录甚至可与空报告字段误配，影响豁免去重与已接受决定历史。现对每一行非空记录验证六个必需文本字段、报告 id/64 位摘要形状与可解析时间，任一异常统一内部无副作用错误且不修改原日志；合法的同报告/旧目录兼容、重复问题返回已存决定、他报告记录过滤和正常追加语义保持。
- 验证：`tests/ImpactAnalyzer.test.ts` 新增 1 条后共 23 条通过（真实临时目录与真实文件读写覆盖完整存储/旧目录/项目切换、损坏日志保留原字节、多类畸形记录含非目标记录的拒绝、合法重复与不同问题追加、其他报告留存、真实 Git 分析与锁等待邻接）；六工程 `typecheck`、`typecheck:tests`、`arch:modules`、`check:exports` 通过。未重跑全量套件；这是本地持久化豁免记录边界校验，不代表真实桌面影响面板、外部存储回滚或完整 W8 验收完成。

### 2026-12-22 W8 编队快照解析与依赖探测故障逐字段降级

- `FleetLaneParser.parse` 声明逐字段 fail-soft，但事件载荷 getter/Proxy 抛错会中断整个编队解析；`tool_result` 文本中超出安全整数范围的步数/毫秒会以 `Infinity` 或 `null` 进入车道的已上报字段。现跳过畸形/抛错事件且保留后续合法车道，步数与耗时分别仅接受安全整数，非法时该字段保持未上报，不再连带丢掉同条结果中的另一项或改变既定 `truncated`/`failed`/`ok` 判定。
- `FleetRegistry.snapshotOf` 的公开约定为不抛错，实际却在事件解析、实时工作区根取值和轨迹存在性回调抛错时外逃异常，且非布尔轨迹结果会被原样返回。现非数组事件流以快照级错误收口；工作区、父子会话和轨迹探测异常只让相应可选字段保持 `undefined`，不编造 `false`/空串，也不回显异常正文；真实文件字节数、正常轨迹布尔结果、已确认子会话和运行计数口径不变。
- 验证：`tests/ControlRoom.test.ts` 新增 2 条后共 9 条，与 `tests/FleetWiring.test.ts` 4 条、`tests/FleetPatchPreview.test.ts` 3 条共 16 条通过（真实临时补丁大小、恶意事件/不可迭代输入、超范围统计逐字段降级、根读取/父子树/轨迹探测故障及非布尔值、既有真实父子树接线与补丁预览回归）；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。未重跑全量套件；这是本地只读快照容错修复，不代表真实编队运行态端到端、外部验收或完整 W8 完成。

### 2026-12-21 W10/W4 上下文用量依赖异常降级不向 RPC 抛出

- `ContextUsageService.usage` 声明纯读且任何异常都降级为 `empty` 报告，但实际只在读取事件入口捕获异常：模型窗口解析、事件 getter/Proxy 读取、估算依赖、缓存归因与观测器异常都会逃出本次报告查询。现将窗口解析独立兜底（非字符串/抛错按窗口目录缺省 128000），在会话事件读取成功后为归因、快照读取、估算与报告组装统一隔离异常；失败仅返回同线程、零值六行、合法默认缓存分因的 `empty` 报告，不泄露底层错误正文，不写事件或工作区。合法实测/估算、空会话、空线程默认缓存与零值语义保持不变。
- 验证：`tests/ContextUsageAccounting.test.ts` 4 条与既有 `ControlContext` 7、`ContextUsageCacheView` 10、`TypeParity` 1 共 22 条通过（新增抛错事件投影/非可迭代存档/恶意事件 getter/估算片段异常降级、模型解析抛错或非字符串仍可正常估算、空线程异常模型回退、错误正文不回显及有限报告断言）；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。未重跑全量套件；仅覆盖本地报告读取异常降级，不代表真实 `context.usage` RPC/桌面面板端到端或完整 W4/W10 验收。

### 2026-12-21 W10/W4 上下文用量拒绝非法快照并保持缓存累计有限

- `ContextUsageService` 声明快照必须六类键齐全、数值非负，但实际只检查少量字段类型，接受缺失分类、`NaN`/无穷或负数并把它们当作 `source: 'measured'` 输出，非有限 token 还会进入上下文占比。现要求窗口、已用、工具计数与六类 token 均为自有键的有限非负数值；不合法快照不当实测数据，沿用此前合法快照或回退估算（没有可交付快照时按原口径空报）。
- 缓存统计原先直接累计每条合法样本的 prompt/cached token，单条样本有限但累计溢出后合计与命中率会变成非有限值。现成对检查两项合计有限后才一起提交分母、分子、调用次数与最近样本；溢出样本不进入统计，此前有限合计与分因证据保留。既有脏样本整条排除、`cached ≤ prompt` 单条钳制、零分母与未上报缺省口径不变，不补零。
- 验证：新增 `tests/ContextUsageAccounting.test.ts` 3 条与既有 `ControlContext` 7 条、`ContextUsageCacheView` 10 条、`TypeParity` 1 条共 21 条通过（合法实测/估算回退/前一个有效快照、缺键与非法值、污染样本不改变合计、累计溢出不丢先前统计、加权命中率与 UI 文本兼容）；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。未重跑全量套件；这是读取与累计边界修复，不代表真实 `context.usage` RPC 端到端、模型真实缓存统计或完整 W4/W10 验收完成。

### 2026-12-21 W8 编队补丁预览拒绝非法 UTF-8 且截断不伪造尾字符

- `FleetPatchReader` 文档约定 NUL 与非法 UTF-8 都不冒充 diff，但实际只用非严格 `Buffer.toString('utf8')` 并仅查 NUL：非法字节被替换成 U+FFFD 后仍返回成功预览；512 KB 截断恰好切在合法多字节字符中时也会伪造替换字符。现使用严格 UTF-8 解码，不合法或完整文件末尾的残缺码点统一 `patch_not_text`，不进入文本预览或补丁应用；真正超过上限的文件只允许舍弃读取边界处尚不完整的尾部码点，更早的残缺序列仍拒绝。合法中文/emoji、完整恰好达到上限的末尾字符、UTF-8 BOM 原样保留，NUL 拒绝、目录/符号链接限制、完整字节数与截断标志原口径不变。
- 验证：`tests/FleetPatchPreview.test.ts` 3 条与 `ControlDelivery` 8 条、`ControlFleetControl` 2 条共 13 条通过（真实临时文件与真实 `FleetPatchApplier` 拒绝应用非法预览，覆盖非法标量/序列、代理区/越界码点、2/3/4 字节切分边界及假截断不豁免、合法 Unicode/BOM）；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。未重跑全量套件；不代表真实编队外部集成、所有传输层或完整 W8/W10 验收完成。

### 2026-12-21 W8/W3 交付任务预算拒绝非法上报值而不放行

- `TaskContractEnforcer.assertWithinBudget` 原本仅比较数值大小，比较失败吞掉问题：对设有上限的步骤/工具调用/输出 token/墙钟，`NaN`、负值或无穷会静默通过，负值还能伪装未超预算。现在对已经设置上限且实际回报的维度先校验为有限非负数字；非法值以稳定 `conflict`（`effect: 'possible'`、不可重试）拒绝，不再把浮点错误文本作为诊断，并可与其它维度真实超限合并报告，仍然在任何验证取证之前失败。合法零值、未声明维度、缺省未上报以及无预算/无契约的原口径不变；不补 0、不猜测实际用量。
- 验证：`tests/TaskContractEnforcer.test.ts` 7 条与 `tests/TaskContract.test.ts` 2 条共 9 条通过（新增四维度的 NaN/±Infinity/负值拒绝、有限超限和非法值同报、合法零值、无约束维度的兼容断言）；`DeliveryRequirements` 真实交付漂移/返修/集成流程 1 条邻接通过；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。未重跑全量套件；这是非法回报值的预算约束修复，不表示实际运行时能篡改测量，不代表预算资源硬限制、真实桌面或完整 W8 验收。

### 2026-12-21 W1 会话租约冲突观察者失败不改变拒绝结果或遗留本地活动登记

- `SessionLeaseManager.acquire` 在确认磁盘锁被占用后直接通知 `onConflict`，观察者抛错会让本应返回 `null` 的冲突获取逃出原始异常；上层 `ServerServices.acquireSession` 的本地 `activeTurns` 回滚也未在异常路径执行。现隔离冲突观察者的异常，仍返回 `null`，原持有者的健康和锁不受影响；`acquireSession` 在获取被拒或抛错时均回退刚登记的本地活动标记，不残留无锁的忙碌状态。正常成功获取、通知次数、写前 fencing、丢失回调隔离与 `release` 不删后继锁的语义保留。
- 验证：`tests/WorkspaceOwnership.test.ts` 8 条、`tests/SessionExecutionIsolation.test.ts` 6 条共 14 条通过（覆盖真实目录租约下抛错冲突观察者仍稳定拒绝、原会话 fenced 仍健康、上层拒绝与异常不遗留本地标记、既有丢锁定时器、崩溃接管、owner/read-only 集成和会话隔离）；`npm run typecheck`、`npm run typecheck:tests` 通过。未重跑全量套件；本次仅覆盖本地租约冲突与登记回滚，不代表真实桌面/CLI 发行、进程隔离或完整 W1 外部验收完成。

### 2026-12-21 W8 任务契约路径裁决使用原始 Git 改动并覆盖未提交工作

- `TaskContractEnforcer.changedPaths` 原用 `git diff --name-only base..HEAD` 并按换行 trim：执行期任务通常尚未提交，合法/禁止声明因此可能看不到真实改动；已提交的 Unicode 文件名按 Git 默认转义、前导空格文件名被裁掉导致合法改动误拒，重命名检测又隐藏 `secret/private.txt → public.txt` 的禁止源删除侧。现改为关闭外部 diff、文本转换和重命名检测的 NUL 分隔原始路径；执行期先用与封存相同的临时索引树计算 `pendingRevision` 再对比 `base`，包含未跟踪、已暂存和未暂存内容，集成预检继续对比产物与合并后提交。正常无约束和原路径规则保持，约束违约仍在验证前失败收口。
- 验证：`tests/TaskContractEnforcer.test.ts` 6 条、`tests/TaskContract.test.ts` 2 条共 8 条通过（新增真实 Git 仓库的改名/删除侧、Unicode、前导空格和无引号路径；真实 `DeliveryProject` 执行未提交另建禁止文件，任务在产生验证证据前失败并保留工作树；原路径与预算口径通过）。`DeliveryRequirements` 真实无路径限制的漂移/返修/集成流程 1 条邻接通过；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。未重跑全量套件；不表示启用任意 git 钩子/忽略规则审计或真机交付验收完成。

### 2026-12-21 W8 证据包复核的不可信对象异常不逃出边界或回显原文

- `ProofVerifier.verifyOf` 声明对导入包不抛异常，但序列化大小试探与内核复核捕获之后仍有未保护的摘要与来源读取。恶意/损坏对象的抛错 getter 或在读取中改变返回值的 Proxy 可令异常越过复核入口，内核错误消息还可能被拼入返回数据。现将完整复核纳入不抛错的入口，异常固定收敛为 `bundle_invalid`，不再回显底层错误文本；原大小上限、非法形状、正常结构/签名结论以及不谎称已验签的字段口径不变，顺序合法的大包仍报 `bundle_too_large`。
- 验证：`tests/ProofVerifierBoundary.test.ts` 3 条通过（抛错 getter/Proxy 摘要提取与证书字段、失败后再次核实正常入口、真实构建且篡改检测邻接、伪造 Proxy 和超限包不泄露错误文本）；`ControlDelivery` 与 `ControlSigning` 的 4 条正常结构/本机签名邻接通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过；未重跑全量套件，该修复不替代外部包格式/签名规范验收或安全隔离验证。

### 2026-12-21 W8/W3 交付模型 JSON 响应解析失败不回显原文并保持结构化错误

- `DeliveryInput.modelJson` 已把缺少 JSON 对象的输出转为固定 `AppError('internal', effect='none')`，但括号内文本非法时仍直接抛出 `JSON.parse` 的 `SyntaxError`。该错误不属于稳定应用错误，且消息包含模型原始输出片段（可能是凭据或业务正文）；任务独立评审与交付计划解析均经过此入口。现将解析失败统一为同一固定错误：保留原有文本提取、代码围栏和正常解析口径，合法 JSON 的语义和结果不变，不把无效结果解释为通过或无发现。
- 验证：`tests/DeliveryModelOutput.test.ts` 3 条通过（多种语法错误与合法围栏输入、真实临时 Git 仓库和真实 `DeliveryGit` patch 评审、确认评审模型零工具调用且代码版本未被改写，错误分类/副作用/可重试标志稳定且消息与序列化数据不回显模型文本）；`DeliveryCenter` 的 DAG 输入校验和损坏交付状态保持原文件 2 条邻接通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过；未重跑全量套件，不代表真实外部模型服务、交付端到端恢复或 W8 全量验收完成。

### 2026-12-21 W8/W10 交付用量收集器累计溢出不产生非有限 token 数

- 交付用量 `DeliveryUsageCollector` 已拒绝单个负数或非有限字段，但直接对累计结果相加；同一已报/估算字段达到浮点上限后继续累计会产出 `Infinity`（估算输入合计也会如此），而 `DeliveryStoredState.usage` 只接受有限非负数，任务/集成评审保存用量时会导致整个交付状态校验失败，重开或继续记录都受影响。现将已报输入/输出、估算输入/输出逐字段累计改为先校验后相加；无效或会溢出的贡献不改变该字段已有合计，仍可接受同一样本中独立且合法的另一字段。已有被报/估算/未报状态及全部字段保持原口径，不将估算并入实际值，也不为未上报补零或制造「已上报」状态。
- 验证：`tests/SessionTokenUsage.test.ts` 5 条与 `tests/DeliveryRequirements.test.ts` 16 条共 21 条通过（新增交付用量正常/混合已报与估算、零值、坏输入、单字段大值首次保留及随后溢出拒绝、独立输出仍累计、溢出不影响估算与状态判定；既有真实任务/集成交付邻接通过）；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。未重跑全量套件；该修复不等于外部模型账单校准、持久化交付恢复验收或完整 W8/W10 整包验收。

### 2026-12-21 W10 会话用量与本地配额拒绝非法和溢出的 token 样本

- `SessionScanCache.parseUsage` 把 `promptTokens/completionTokens` 直接交给 `Number(...)`：数字字符串、负数会被记入用量，部分字段无效或累计溢出也会产生 `Infinity/NaN`，使 `usage.stats` 的数值不可信。当日配额扫描也做同样的宽松转换，负数甚至可拉低已用量、抵消真实消耗。现新增 `SessionTokenUsage` 作为两处共享的校验与有界累加规则：只接受非负有限数字，缺失的单侧仍兼容为零；非法样本不污染 token 数字，但模型事件的调用计数独立保留。跨事件/文件贡献或汇总若溢出则不加入聚合，原值及调用数保留，避免诊断/配额输出出现 `null` 或非有限用量；合法的零与现有正常累计口径不变。
- 验证：`tests/SessionTokenUsage.test.ts` 4 条通过（真实 JSONL、负值/字符串/null/非有限值、同文件及跨文件溢出、缓存重复读与跨日读取、SQLite 配额设置下的 `QuotaService` 消费、有限数值及累加器边界）；`SessionPinned` 3、`LiveSessionArchive` 1、`DeliveryRequirements` 16、`WorkspaceMetadataMigrationContract` 1 条共 21 条邻接通过；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。该修复不改变已报/估算/未报的交付用量口径，不补齐厂商账单、真实长会话或前端浏览器验收；未重跑全量套件。

### 2026-12-21 W1 租约丢失通知抛错不破坏 fencing 或逃出心跳

- `RuntimeLease` 在心跳发现续租/锁失效或被 `guard` 捕获接管时，先撤销本地持有并停止心跳，再直接调用 `onLost`。若业务清理回调抛错，心跳定时器中的错误可成为未捕获异常终止宿主，而 `guard()` 会把该错误原文冒充稳定的租约冲突，调用方无法按错误码判断。现将丢失回调的异常隔离在租约边界内；本地撤销、一次性通知、后续 `guard()` 一律报 `conflict`、旧持有者 `release` 不删除新锁均保持不变。未更改锁协议、冲突观察者 `onConflict`、业务取消逻辑或持久化层。
- 验证：`tests/WorkspaceOwnership.test.ts` 8 条通过。新增真实锁目录与定时器回归，覆盖心跳失效时回调抛错不外逃且不重复通知、被接管后的旧持有者 `guard()` 仍为 `AppError('conflict')` 且后继锁可继续使用、`SessionLeaseManager` 活锁冲突仍拒绝第二获取并保持原持有者健康；原真实子进程互斥、崩溃接管、fencing 和嵌入宿主只读用例通过。六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。未重跑全量套件；不代表真桌面/CLI 双进程发行验收或长时间稳定性完成。

### 2026-12-21 W10 同日同毫秒日志轮转保留真正最新的归档

- `RuntimeLogWriter` 在同一逻辑时间戳内连续轮转时，归档名按文本排序在同毫秒后缀 `-10` 与 `-2` 之间错位；又因原命名每次从最小空闲后缀探测，保留上限会删掉编号最小但刚写入的新归档，或误删旧归档。现轮转在同一时间戳内分配单调递增的数字后缀，不因清理而回用刚释放的编号；清理先看真实文件修改时间、同时间再按时间戳和数值后缀排序，仍保留 `maxFiles - 1` 个归档并在超过 `maxAgeMs` 时清除。
- 验证：`tests/RuntimeObservabilityW10.test.ts` 20 条、`tests/DiagnosticsCommand.test.ts` 3 条共 23 条通过（新增真实文件系统预置跨后缀排序/不同 mtime、连续超过 10 次轮转后最大编号与保留最新两份断言、活动文件在当前 maxFiles 内及内容保留）；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。中途修正包括日志目录里其他匹配前缀的归档也应按上限清理，以及归档数不含活动文件；未重跑全量 suite，未声称 24 小时浸泡或完整运维验收。

### 2026-12-21 W8 webhook 回执按仓库作用域去重并校验摘要

- 协作 webhook 收件原先只用 `webhook:<deliveryId>` 查找历史，所有仓库共用一个命名空间：第二个仓库的合法投递会直接被当作旧回执返回「重复」，同一投递 ID 的不同事件正文也能沿用旧回执。现新回执以仓库与投递 ID 的哈希作用域作键，并保存事件名/原始正文的 SHA-256 摘要及仓库 ID；同仓库、同摘要重放仍返回原结果且不新增审计/修复任务，跨仓库不碰撞，已记录 ID 被不同正文复用时报冲突。校验失败或冲突不会入操作台账；无摘要的历史回执键仍可按旧口径重放，但新回执不受其影响。状态校验只接受完整、合法的可选回执元数据，不把正文、投递 ID 或凭据写入新键。
- 验证：`tests/CollaborationGovernance.test.ts` 8 条、`CollaborationRemote.test.ts` 2 条共 10 条通过（真实 SQLite 双仓库、同/异事件正文、重开数据库后的作用域哈希与摘要、无修复任务重复入队/持久化无原始 deliveryId 和摘要校验，原去重/修复及轮换失败闭合用例通过）；六工程 `typecheck`、`typecheck:contracts`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。两项邻接文件首次合跑 10 条在最终将键改为定长哈希及增加校验断言前通过；最终定长键与元数据改动后重跑新增回归 1 条及静态检查通过。未重跑全量 suite；不表示 webhook 修复意图跨重启恢复或外部 GitHub 验收完成。

### 2026-12-21 W10 最近错误缓冲的异常输入仍可收尾

- `RecentErrorBuffer.record` 文档承诺异常值不会向调用方抛出；但读取 `Error.message/name`、上下文 getter 或生成时间戳仍在 try 外，带抛出 getter 的错误、不可用时钟、篡改的内建错误形状都可能让诊断缓冲自身抛错并掩盖原始失败。现将描述与入桶分离，描述失败时记录不含原错误正文的固定安全兜底 `unrecordable_error`，保留当前时间，仍通过同一个有界入桶且计数；普通错误及显式上下文字段保持原样。不从异常对象读取堆栈、payload 或凭据。
- 验证：`tests/RuntimeObservabilityW10.test.ts` 19 条通过（新增普通消息 getter/Proxy 抛出、显式上下文 getter、非法时钟、兜底持续受容量约束、普通记录上下文保留）；`tests/DiagnosticsCommand.test.ts` 3 条邻接通过；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。未重跑全量 suite；这是本地缓冲的健壮性修复，不代表 OTLP、持久化错误流或 24 小时长时间验证完成。

### 2026-12-21 W10 指标拒绝非法与溢出的累计样本

- `Metrics` 的延迟/费用/用量/工具耗时记录只过滤了非有限数；负数会降低累计值或进入分位草图，而超大有限值相加可让累计总和或费用汇总成为 `Infinity/NaN`。现以非负有限样本为入口，并在写入前检查每个受影响聚合及 Prometheus 实际读取的汇总不为非有限值；拒绝样本不创建标签、不消耗容量、不改变既有快照或 Prometheus 输出。仍接受 `0` 和合法超大值，已有模型事件计数不是测量值，非法 `usage` 时保留调用计数但不累加 token。
- 验证：`tests/RuntimeObservabilityW10.test.ts` 18 条通过，新增负值/NaN/无穷、标签容量、累计溢出含费用 input+output 溢出判据；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules` 通过。未重跑全量 suite；未接入 OTLP，未声称 24 小时浸泡验收。

### 2026-12-21 W11 凭据清理故障不短路其余句柄与后端

- `SecretProvider.clearMemory`/`close` 原先直接逐个调用句柄 `dispose` 和后端清理；单个异常会中断后续句柄或 OS/Vault 后端的释放，且可能原样传播底层含凭据的错误。现改为逐项捕获并继续处理全部句柄、OS 与 Vault，句柄集合仍清空；有失败时仅抛出固定文案的 `unavailable`，不覆盖原错误，停机 `close` 在清理失败后仍尝试关闭两个后端。
- 验证：`tests/W11SecretProvider.test.ts` 11 条通过（新增清理失败仍释放后续句柄/两个后端、错误脱敏、关闭不短路；原适配器与既有凭据回归通过）；六工程 `typecheck`、`typecheck:tests`、`docs:check` 通过。未重跑全量 suite；仍不表示真实 OS 凭据库宿主注入或全消费方迁移完成。

### 2026-12-21 W11 市场移除统一经宿主并撤销残留能力授予

- 上轮 `plugins.remove` 虽向内核传入实时已加载守卫，但仍在模块层直接调用 `registry.remove`：插件先卸载再经市场移除成功后，宿主能力注册表仍保留该插件的 installed/granted 记录。现新增 `PluginHost.remove`，复用初始化/目录检查、已加载守卫并仅在磁盘移除成功后按真实管理器成员对账；`PluginsModule` 改为经注入的宿主能力移除，依赖窄视图与 `SettingsModuleViews` 增加同名转发，保留原 `{ ok: true, name }` RPC 回执和非法 name 校验。被拒绝的移除保留磁盘原状和原授予；无存储时不伪造成功。
- 验证：`tests/W11PluginCapabilities.test.ts` 14 条通过（真实宿主加载→卸载→市场移除后能力转为未安装且无残留 granted；宿主冲突保持授予；RPC 委托与参数拒绝）；`W7ModuleComposition` 6、`ServerModulesParity` 3 与 `RuntimeHomeServicesIsolation` 1 共 24 条通过；六工程 `typecheck`、`typecheck:tests`、`docs:check`、`arch:modules`、`check:exports` 通过。未重跑全量 suite；不表示第三方进程隔离、OS 沙箱或 W11 全消费方秘密迁移完成。

### 2026-12-21 W8 delivery.create 幂等重放核对原始意图

- 协作 `delivery.create` 原先按 `(projectId, requestId, createdBy)` 找到历史订单便原样返回，调用方复用 `requestId` 却修改目标、验收项、预算或任务内容时仍得到「成功」，容易把新想法的回执误认成旧交付。现订单保存不可逆 `createDigest`（目标、验收、任务/预算、引用、检查、并发/依赖策略及修复策略的规范化摘要）；相同意图重放返回原单，不重复建单、扣预算或写审计；不同意图返回冲突，不创建新聚合。旧记录没有摘要字段仍可加载和按旧口径重放，不伪造历史 `requestId` 的事实。
- 验证：`tests/CollaborativeDelivery.test.ts` 新增真实 SQLite 往返回归（相同重放不重复扣预算/建单，四类不同意图拒绝，重启后摘要仍可核对、损坏摘要 fail-closed、旧记录可加载），该新增用例及既有预算原子性用例各 1 条通过；`CollaborationRemote` 2、`CollaborationGovernance` 7 共 9 条邻接通过；六工程 `typecheck`、`docs:check`、`arch:modules`、`check:exports` 通过。中途测试暴露出 `create` 原语义允许重放携带陈旧 `expectedVersion`，最终在事务外先核对已有同请求的意图后重放、仅在创建分支进行版本提交，并重跑新增用例及邻接 9 条通过。未重跑全量 suite，不代表 W8 外部副作用恢复或全量迁移完成。

### 2026-12-21 W9 操作重连恢复清理陈旧错误与已消失跟踪项

- `OperationStore.resync` 原先每轮把单个操作的读取错误直接写入持久 `lastError`，下一轮完整恢复成功后旧错误仍留在快照，界面无法区分本轮部分失败与历史失败；现按轮收集 `recoveryError`，整轮成功后只保留本轮仍存在的错误。另在服务端确认操作 `not_found` 时，除释放未决幂等键外同时移除 `tracked` 与已保存的取消意图，避免后续重连或 SSE 通知反复查找并驱动已不存在的操作。
- 验证：`web/test/W9OperationStore.test.ts` 新增列表失败→恢复成功保留本轮事件错误的回归，断言 `not_found` 后取消意图不再被后续通知驱动、已跟踪缺失项不会在下一轮重复查询；同 `W9Stores.test.ts`、`W9ComposerOperations.test.ts` 共 3 文件 22 条通过；`typecheck:web`、`typecheck:tests`、六工程 `typecheck`、`docs:check`、`arch:modules`、`check:exports` 通过。仅覆盖前端恢复状态，不代表 W9 全部请求管理/性能目标或 W8 外部副作用恢复完成。

### 2026-12-21 W8 webhook 密钥封存与轮换 fail-closed

- `CollaborationWebhooks.configure` 原先在台账事务回调里写入加密金库，事务后续失败（例如版本冲突或校验失败）无法回滚已落盘的密钥；现等 SQLite 提交成功后才更新金库，`disable` 同样在台账提交后清理。新增接收前核对金库密钥摘要与持久化 `secretHash`，防止配置写盘失败或摘要不一致时继续凭未指向的密钥接收并执行事件。
- `CollaborationSecretVault.set/delete` 原先先修改内存再 `persist()`，临时文件被阻塞导致写盘失败时内存领先磁盘。现在失败会回滚该项内存值并抛出，下一次挂载不出现从未完整封存的密钥状态。
- 固定提交 `83476e8`（已推送到 `origin/main`）。验证：`tests/CollaborationGovernance.test.ts` 新增磁盘写入阻塞时的金库回滚及轮换后旧/错配密钥被拒绝，共 7 条；同 `CollaborationRemote.test.ts` 的 2 条既有 PR 恢复及修复诊断合计 9 条通过；四文件定向回归首轮 31/32 通过，`CollaborativeDelivery.test.ts` 的「two real repositories」在集成候选等待阶段超时一次，单独重跑该条通过（约 79 秒）；`W9OperationStore` 9、`W9Stores` 7、`CollaborationScopedStateContract` 3 共 19 条通过。后端、测试 typecheck 与六工程 `typecheck`、`docs:check`、`arch:modules`、`check:exports` 通过。边界：只覆盖本地封存与签名入口；未声称 webhook 修复任务跨重启恢复、GitHub PR 远程核对全部完成，也未重跑全量套件。

### 2026-12-21 W11 profile.apply 统一插件宿主能力生命周期

- `profile.apply` 原先在 `PluginsModule` 里直接调用内核 `PluginProfileStore.applyProfile`，绕过 `PluginHost.applyProfile` 的 finally 能力对账；Profile 卸载插件后旧授予仍显示 installed。现模块窄依赖只增 `applyProfile`，由宿主统一处理 profile 切换并保留 `profile.event/profile.error/profile.applied` 通知语义；宿主把当前 `workspaceRoot` 传入内核 profile 装载器，避免自定义插件目录被误判为运维托管目录绕过信任记录。
- 验证：`tests/W11PluginCapabilities.test.ts` 11 条通过，新增真实宿主 Profile 卸载→RPC handler 消失/注册表 uninstall/宿主 profile.event 通知，以及 `profile.apply` RPC 仅调用宿主方法的定向断言；`W7ModuleComposition.test.ts` 6 与 `ServerModulesParity.test.ts` 3 条通过，共 20 条；六工程 typecheck、模块图与 knip 通过。未声称真实第三方 Worker 隔离或 W11 全消费方迁移完成。

### 2026-12-21 W10 显式 runtimeHome 配置层定位修正

- 上条收据把 `runtimeHome` 当 `userHomedir` 传给内核；内核还会追加 `.attestkern`，实际读到/写入 `<runtimeHome>/.attestkern/attestkern.json`，与存储、日志的完整归属根不一致。现增加应用侧 `RuntimeRootConfigLoader`：显式 runtimeHome 直接读 `<runtimeHome>/attestkern.json`，按内核同序加载 user/restricted project/profile/bundle/env；profile 与 trust 不读取宿主机用户目录；普通启动保持 kernel `loadLayered`、`userHomedir` 原有“父家目录再追加 .attestkern”兼容语义。
- 验证：`tests/RuntimeRootConfigIsolation.test.ts` 4 条通过（直接读、写入和重启往返且不建嵌套目录；旧 userHomedir 语义；不受信任项目权威键过滤；runtimeHome 内 profile 与缺失拒绝）；`tests/RuntimeObservabilityW10.test.ts` 16 条真实 HTTP 配置来源断言改到正确根；与现有配置/工作区/嵌入 6 文件共 42 条通过，`npm run typecheck` 六工程通过。未重跑全量套件，未改变 OTLP/24h 等缺口。

### 2026-12-21 W11 市场移除插件经过已加载守卫

- `plugins.remove` 原先调用 `registry.remove(name)` 未传内核的 `isLoaded` 判定，能删掉进程仍加载插件的磁盘目录，留下运行中 handler/工具和不可重载的陈旧状态。现按实时的 `pluginManager.names()` 提供守卫：已加载则返回内核冲突错误并保持目录/处理器；先卸载后再移除成功。
- 验证：`tests/W11PluginCapabilities.test.ts` 新增真实加载插件→拒绝移除→卸载→移除成功判据（12 条），`W7ModuleComposition` 6、`ServerModulesParity` 3 合计 21 条通过；后端与测试 typecheck 通过。未声称市场远程下载、OS 隔离或 W11 全消费方迁移完成。

### 2026-12-21 显式 runtimeHome 隔离应用服务路径与插件视图实时读取

- 承接上条配置层定位修正：应用自有用户态仍有两处回落宿主机 `AttestHome` / 默认目录。显式 `runtimeHome` 下，证明签名私钥改由 `ProofSignerService(runtimeHome)` 直接落在该根，决策审计设置 `decision-ledger.json`、交付台账 `deliveries`、影响报告 `impact` 与嵌入默认 `plugins` 目录同样落在该根；未传 `runtimeHome` 时保留原有 `AttestHome.dir()` 语义与构造参数兼容。
- 新的真实嵌入 HTTP 判据同时发现：`PluginsModule` 在模块注册期捕获了尚未初始化的 `pluginManager/pluginsDir`（恒为 `undefined`），导致 `profile.active` 等 RPC 在正常启动后看不到已加载插件，也绕开宿主导入。`SettingsModuleViews` 改为实时读取宿主字段/目录/注册表。判据验证默认插件目录读取 `runtimeHome/plugins` 中真实插件并通过其 `rpc.register` 方法，宿主机哨兵目录没有签名私钥、决策账本、交付、影响报告或默认插件写入。
- 验证：`tests/RuntimeHomeServicesIsolation.test.ts`（1 条真实嵌入 HTTP）、`W7ModuleComposition`（6）、`ServerModulesParity`（3）通过；配置隔离、诊断 HTTP、证明签名、决策设置、嵌入与影响分析定向回归 49 条通过，`typecheck:backend`、`typecheck:tests` 通过。边界：插件注册表/加载器其他信任记录归属、真实桌面 GUI、签名安装包、24 小时浸泡与 OTLP 仍未取得收据；未重跑全量 suite。

### 2026-12-21 W11 auto 写入清除 Vault 回退旧值

- `SecretProvider.store` 写 auto 引用且 OS 后端可用时，先删除 Vault 同名旧项再写 OS；若 Vault 清理失败则在写入前 fail-closed，不再留下“OS 不可用就复活旧凭据”的回退副本。`tests/W11SecretProvider.test.ts` 回归断言：旧 Vault 值被替换写入清除；模拟 OS 取凭据失败后 `issueHandle('model.key')` 报 unavailable 而不返回旧值（8 条通过）；`typecheck:backend`/`typecheck:tests` 通过。边界：实际 OS 凭据库宿主注入与模型 Key/webhook/OIDC 消费点迁移仍未完成。

### 2026-12-21 W11 卸载/停机能力对账

- `PluginHost` 每次加载/reload 后按真实管理器成员对账：已不在 `manager.names()` 内的插件由能力注册表 `uninstall` 移除旧授予；插件的 `rpc` 方法已回收后不得继续保留“installed/granted”假状态。Profile 切换在 `finally` 中同样对账；停机 `disposeAll()` 的失败也通过 `finally` 清理授予及引用。
- 真实宿主判据扩展：可调用 → 单项撤销拒绝 → 管理器卸载插件并删除磁盘目录后 reload → 注册表为未安装、授予为空、RPC handler 消失；finally 断言 shutdown 清理。`tests/W11PluginCapabilities.test.ts` 9 通过，`W7ModuleComposition.test.ts` 6 与 `ServerModulesParity.test.ts` 3 通过；六工程 typecheck、knip、docs/diff 门禁通过。该对账不代表内核 `PluginManager` 自身提供认证边界，未宣称 W11 全消费方/隔离沙箱完成。

### 2026-12-21 W11 reload 能力登记闭环

- `plugins.reload` 以前绕过 `PluginHost` 直接调用内核加载器，新加载插件的运行时能力授予不会登记，导致其贡献 RPC 均被 fail-closed 拒绝。现统一走 `PluginHost.reloadInstalled()`：复用 ensure、按运行配置解析插件根，并在成功加载后登记 manifest 能力；模块依赖窄视图只增该语义方法，保留错误通知行为。
- 验证：`tests/W11PluginCapabilities.test.ts` 新增真实 PluginHost 加载/注册 RPC/整能力撤销拒绝用例（9 通过），`W7ModuleComposition` 6 与 `ServerModulesParity` 3 通过；`npm run typecheck` 六工程通过。未宣称 W11 全消费方迁移或隔离沙箱完成。

### 2026-12-21 diagnostics CLI `--out`

- `DiagnosticsCommand --out FILE` 原先只在帮助里出现、运行时不消费。现按帮助约定实现：路径 resolve 后创建父目录，将已脱敏 JSON 经 `DurableFileWriter`（临时文件 → fsync → 原子 rename）落盘；stdout 只输出不含报告内容与凭据的 `{ok,out}` 摘要；不带 `--out` 保持输出 JSON 到 stdout；`--out` 缺值/空白值 fail-closed。
- 定向验证：`tests/DiagnosticsCommand.test.ts`（3 条：嵌套新路径写盘 + 凭据脱敏 + 精简 stdout；stdout 缺省与非法 `--out`；`before_rename` 写失败保留旧报告）与 `tests/CliFlagsDiscipline.test.ts` 3 条通过；`typecheck:backend`/`typecheck:tests` 通过。未宣称全量 suite 重跑。

### 2026-12-21 W10 增量实施记录（独立于上次全量收据）

- **验证收据（本轮）**：`npm run typecheck` 六份工程通过；模块图/文档/导出/协议生成及真实构建预算检查通过；定向回归 13 文件 74 用例通过，包含新增的真实诊断鉴权/脱敏、真实关闭预算超时、配置隔离/日志轮转与 HTTP/所有权/嵌入链路。未重跑全量 302 文件套件，不把上轮全量收据移植为本轮结果。
- `AppServer.shutdown` 现由 `DrainController` 编排：停调度 → draining → 取消运行时/图 → 结算操作/交付/影响 → 等待回合 → 释放会话租约 → 关插件 → 无条件关存储/释放工作区租约；各阶段共享一个总预算（可注入 `shutdownBudgetMs` 于 `AppServerOptions`/嵌入入口，缺省 8000ms）。预算到期中止阶段 signal、记录脱敏阶段报告（`lastDrainReport()`），必要阶段未完成如实进入 `failed`，仍保证释放存储和所有权。`DrainController` 不再对 timeout timer 调用 `unref`（避免被其他 unref 的句柄掩盖导致关闭挂起），并消费超时后的迟到 rejection。
- 新增 `GET /diagnostics`（`ROUTE.diagnostics`），复用进程内 `DiagnosticsService.generate()`：需同源鉴权（Bearer/Cookie），拒绝查询令牌和跨源；响应 `Cache-Control: no-store`，仅返回已脱敏的版本、组件健康、存储完整性摘要、配置来源及存在性、最近错误和指标。配置来源与 `userHomedir` 隔离层遵循实际 `ServerConfigStore` 加载路径/值；缺失配置源不创建新文件。该端点没有 OTLP 导出，也不打包会话正文。
- `RuntimeLogWriter` 修复同一轮转内的重复 `period` 赋值，并从活跃文件 mtime 推断重启时的旧周期；新增新进程旧日志轮转与 UTC 跨日轮转判据。显式 `runtimeHome` 的嵌入/隔离实例将用户配置层隔离到该归属根，不读宿主机真实 `~/.attestkern`（避免诊断/测试泄漏宿主机配置）。
- 已定向验证：`tests/RuntimeObservabilityW10.test.ts`（16 条，含真实 HTTP 诊断鉴权/脱敏、真实嵌入服务关闭预算超时仍释放存储与所有权、日志轮转）、`tests/SessionExecutionIsolation.test.ts`、`tests/ErrorLifecycle.test.ts`、`tests/ProviderConfigRoundtrip.test.ts`、`tests/WorkspaceOwnership.test.ts`。本轮新增测试已通过；未声称重新完成全量 suite。W10 仍未完成 OTLP、24 小时浸泡、真实桌面 GUI/UI draining 展示与全部持久资源/缓存上限审计。

### 2026-12-18 W4–W12 实施与验证记录（不是整包完成声明）

- **已验证**：六份 TypeScript 工程类型检查通过；`arch:modules` 静态图通过（960 源文件、4,994 条导入、25 个域模块）；`check:exports`（knip）无未使用文件/导出；`docs:check`、`kernel:check`、真实 `serve` 冒烟与 SQLite oldest→latest 升级/备份/恢复/未来 schema 拒绝通过。真实 Vite 构建后 182 个 RPC 的客户端与协议生成物一致（`contracts:check`）；Web bundle 报告实测（最终构建）：入口 raw 423,890 / gzip 128,041 bytes，初始闭包 raw 2,256,298 / gzip 667,573，全部 JS+CSS raw 3,070,104 / gzip 925,038，最大 gzip 326,749；字体等辅助资源独立计量。初始 raw 比 W9 前基线高 15.6%，经实测后预算调整为 2,350,000 bytes，其余原预算保持不变。该报告是构建产物清单口径，不是参考 Windows 设备冷/热启动或 24 小时浸泡结果。
- **全量测试收据**：真实 `web:build` 后 `node scripts/RunVitest.mjs run` 全仓 **302 文件 / 1453 用例通过**（1445 秒，含真实 Chrome 与原生内核，无失败、无超时）；`verify:static` 分层 runner 通过（release-static 单锁迁移待项按设计报告 DEFER）；`contracts:check`、`docs:check`、真实 `serve` 冒烟、SQLite schema 1→3 升级/回滚恢复校验与 3 周期有界浸泡通过；`check:exports` 无未使用文件/导出。完整 suite 是本次构建的验证收据，不等同 CI 工作流、签名安装包或 24 小时长烤。
- **修复中已验证的产品缺陷**：SQLite 构造失败时残留句柄曾使 Windows 校验/恢复临时库无法清理；自定义 `fetch` 响应缺少 Headers/clone 能力曾破坏浏览器真实 Chrome 判据；`rpc.list` 的只读视图捕获空 Map；瞬态取消失败/重连请求状态、`OperationKey` 内存回落、请求 retry 策略与操作终态去重已修复。`TURN` 兼容调用在缺少键时服务端派生协议键，直接 `operations.start` 仍要求显式幂等键；这并不等同旧 `turns.run` 已获跨请求严格幂等。
- **Chrome 真机补充**：持久化操作迁移后，原有队列/E2E/CDP/复制/数学懒加载/长流滚动/注入注/结果卡 Chrome 用例已改用真实 `operations.start` 契约；陈旧假响应共享可变对象会伪造乐观终态版本，改为忠实 JSON 序列化副本并补齐 SSE `jsonrpc` 信封。由此定位并修复真实 UI 缺陷：操作终态通知的同步历史重载会推进视图代数，导致已续发的排队回合被当作离开视图而无法收尾。`AppController` 在本地仍有该会话活动回合时抑制重载，后续续发由正常本地收尾驱动。终态监听次序保持原契约；诊断插桩已清除。
- **验证口径修正**：模块/方法计数与 parity 清单更新为 182 方法/25 模块；修正交付迁移夹具为符合现行输入契约的非空验收/检查项，并让一次性导入生成可审计 outbox 记录；修正 `awaitingAcceptance → running` 是允许的返修迁移、非法迁移改用 `draft → accepted` 断言；核心 Schema 仍是逐域迁移中，旧方法空 schema 不等于已严格覆盖。
- **尚未完成或未取得收据**：`release:check:strict` 仍因未迁为单根 npm 锁而失败（根 `workspaces` 未加入 `desktop`，`desktop/package-lock.json` 保留；未运行安装，不能声称 W12 单锁完成）；真实桌面 GUI、签名安装包和 CI 工作流未在 GitHub 执行；24 小时浸泡未运行；W8 的 PR/GitHub/webhook 外部副作用恢复与旧聚合 `delivery.collaboration` 完整删除尚未完成；W9 仅部分 React 状态切为领域 store，设备性能与长会话真机探针未完成；W10 OTLP 未接入、本地诊断与 `--out` 导出已具备但未接 OTLP/全量运维接入；AppServer 已替换为共享 `DrainController` 但无 24 小时验证；W11 秘密后端及插件能力门禁尚未全消费方接线（已补 reload 登记与真实宿主 RPC 撤销判据），不可声称有 OS 边界隔离的执行沙箱或完整供应链证明。
- **协议兼容决定**：182 方法协议快照与生成客户端一起生成；`operations.start` 显式幂等键及部分协作参数是 0.6.0-alpha 阶段有意收紧，协议生成器发现同一 major 下破坏性变化默认失败，必要时必须显式 `--allow-breaking` 并在评审中记录；不得把生成快照被覆盖误认作兼容性通过。

## 0. 一页决策

项目不重写，不拆微服务，不拆多仓库。目标形态是**本地优先的模块化单体**：

```text
Electron 壳 / 浏览器工作台 / CLI / 嵌入 API
                    │
                    ▼
         HTTP / SSE / 进程内传输适配层
                    │ 鉴权、校验、关联 ID、截止时间、幂等、错误映射
                    ▼
          应用模块与用例（窄依赖接口）
           │             │              │
           ▼             ▼              ▼
      领域状态机      操作账本      只读查询投影
           └─────────────┬──────────────┘
                         ▼
           StorageKit / 事件与对象存储
                         │
                         ▼
        @attestkern/kernel 通用引擎（外部包）
```

四项必须先定型的平台能力：

1. **所有权与租约**：一个工作区只能有一个执行所有者；同一会话或聚合不能由两个进程同时写入。
2. **契约优先的协议**：请求、结果、错误、事件、权限、超时和弃用信息都从一份语言无关 schema 生成。
3. **持久化操作模型**：长任务不是一次长 HTTP 请求；操作状态可恢复，SSE 只是通知，不是事实源。
4. **统一持久化与迁移**：应用自有可变数据进入统一事务存储，不可变证据进入追加日志或内容寻址对象，迁移可预演、可恢复。

三个工程原则：

- **先加判据，再改行为**；先影子读/双读，再切权威源；回滚依靠备份恢复和兼容适配器，不依靠旧程序读取新数据。
- **不增加第二套实现**：优先复用内核 `FileLock`、`AsyncFileLock`、`AtomicFileWriter`、审计与安全 FS；只有无法满足产品语义时才在内核上游提案。
- **不以目录数量衡量架构**：模块边界以依赖方向、所有权、事务边界和可独立验证为依据，不为每个类或每层建包。

## 1. 评估基线与事实

以下数字是 2026-12-18 本次扫描快照，只用于判断趋势；每次实施前运行 `npm run arch:metrics`，不把本表当作永久门禁常量。

| 区域 | 当前事实 | 对长期维护的含义 |
| --- | --- | --- |
| 后端 | 约 385 文件 / 5.2 万行 | 已是完整产品后端，不应继续扩张中央装配和上帝类 |
| 前端 | 约 381 文件 / 6.1 万行 | 需要清晰领域状态和请求生命周期，避免根状态继续膨胀 |
| 桌面壳 | 约 39 文件 / 0.6 万行 | 规模合理，继续坚持薄壳和无业务规则 |
| 契约 | 143 个 RPC / 23 个域模块 | 方法名和入参已有护栏，但结果 schema、错误协议和事件 schema 未统一 |
| 测试 | 后端 70、前端 204 个测试文件 | 判据是资产，但应减少依赖源码形态的行为断言 |
| Web 产物 | 共约 2.70 MB，最大 vendor 块约 1.05 MB | 需要构建清单与预算，不应靠猜测拆块 |

已确认的代表性结构风险：

| 风险 | 源码证据 | 长期后果 |
| --- | --- | --- |
| 会话互斥仅在进程内 | [ServerServices.ts](../src/apps/server/core/ServerServices.ts) 的 `activeTurns` 与 `tryAcquireSession` | 桌面、CLI、多个 `serve` 仍可能并发写同一会话；内核 `ServeInstance` 明确是诊断记录而非锁 |
| 长期令牌可进入 URL | [ServerAuthGuard.ts](../src/apps/server/transport/ServerAuthGuard.ts) 在所有路由接受 `?token=`；[AuthToken.ts](../web/src/core/AuthToken.ts) 支持 URL 与 `sessionStorage` | 令牌可能进入代理日志、调试记录和浏览器存储；SSE 需要替代方案 |
| 长任务以同步 RPC 为交付方式 | [HttpBridgeTransport.ts](../src/apps/server/transport/HttpBridgeTransport.ts) 为 `turns.run` 设 30 分钟预算；[TurnOrchestration.ts](../src/apps/server/core/TurnOrchestration.ts) 等待完整回合 | 断连、重启、切换客户端时无法把“请求失败”和“操作结果未知”区分开 |
| 应用状态存储分散 | [DeliveryRepository.ts](../src/apps/server/services/delivery/DeliveryRepository.ts) 使用专用快照协议，[QuotaStore.ts](../src/apps/server/services/QuotaStore.ts) 仍直接覆盖写，其他服务各有 JSON/JSONL/SQLite | 恢复语义、迁移、备份、配额和诊断成本持续增加 |
| 参数、结果和外部 SDK 是两套覆盖 | `RpcParams` 覆盖 143 个方法；旧 `protocolSchema` 只保留 8 个强 schema；客户端结果仍大量使用 `as` | 结果漂移只能在运行时暴露，协议文档不能成为完整真源 |
| 隐式服务定位器 | [ServerServices.ts](../src/apps/server/core/ServerServices.ts) 集中构造 80 余协作者，模块经 `ctx.services` 取任意服务 | 依赖不可静态看全，单测需要大桩，改一处容易扩成全局回归 |
| 协作操作藏在字符串分发后 | `delivery.collaboration` 承载 33 个协作 op，跨模块 `switch` 分发 | 每个操作的权限、幂等、超时和错误无法独立形成契约 |
| 根装配和传输中心过大 | [HttpServer.ts](../src/apps/server/transport/HttpServer.ts) 同时处理鉴权、路由、静态资源、RPC、SSE 和文件；[AppController.ts](../web/src/ui/controllers/AppController.ts) 超过 1000 行 | 安全、性能和生命周期修改容易互相牵连 |
| 指标集合无界 | [Metrics.ts](../src/apps/server/services/Metrics.ts) 的会话、模型、工具维度持续增长 | 长期运行存在内存平台期风险和标签高基数风险 |

已具备且必须保留的资产：内核导入单点与影子扫描、跨进程 `FileLock/AsyncFileLock` fencing、原子写与损坏隔离、SSE 序号/重放/背压、内核审计链、交付中断恢复、Electron IPC 来源校验、CSP、更新签名、契约 parity 与真实进程冒烟。

## 2. 目标边界与不可破坏不变量

### 2.1 部署边界

本地产品继续采用一个用户至少一个工作站所有者：

- 执行所有者持有工作区写权，运行 Agent、交付、调度和需要副作用的后台任务。
- 只读实例可以读取持久化快照并提供 UI，但不得接受变更型 RPC。
- CLI 的写操作若发现已有所有者，默认通过本机控制接口代理；显式接管必须先停止旧所有者。
- 团队模式仍由工作站持有模型凭据、源码和任务执行；成员网关不复制执行引擎，不在本期承诺跨机高可用和任务自动迁移。
- 跨机器共享盘不靠自定义 lockfile 提供强一致。若未来支持共享盘，必须改用数据库锁或外部协调服务。

### 2.2 数据归属

| 数据类别 | 归属位置 | 规则 |
| --- | --- | --- |
| 机器级状态、操作、索引、日志、缓存 | `ATTESTKERN_HOME` 下统一目录 | 不写进用户仓库；可备份和 GC |
| 项目公开配置、技能、项目策略 | `<workspace>/.attestkern` | 可随仓库审计；不保存运行租约和秘密凭据 |
| API Key、OIDC secret、Capability Cookie | 操作系统凭据库或加密 Vault | 不进入普通 JSON、日志、错误正文和项目 Git 树 |
| 会话原文、证据、附件 | 追加日志或内容寻址对象存储 | 有 schema、哈希、保留策略和导出格式 |
| 临时目录、端口、子进程 | 操作系统临时目录与受控运行时目录 | 启动时清理过期项，不参与权威状态 |

### 2.3 十二项架构不变量

1. 一个工作区同一时刻只有一个执行所有者，所有关键写入携带并校验 fencing token 或数据库版本。
2. 长操作先持久化意图，再产生副作用；结果未知时不自动重放不可证明幂等的外部动作。
3. 传输层不是事实源。RPC 响应、SSE、WebSocket 和桌面 IPC 都只是持久状态的传输投影。
4. 应用自有可变状态不再新增裸 `writeFileSync` 覆盖写；统一经过 StorageKit 或获得 ADR 例外。
5. 外部协议只有一份语言无关真源，生成名称、类型、校验器、客户端、服务端签名和文档。
6. 错误由稳定错误码和结构化字段传递，不从自然语言文案或错误消息做字符串分类。
7. 模块只接收自己声明的窄依赖；只有组合根可以构造具体服务。
8. 数据库迁移前向执行并记录校验和；旧程序遇到新版本数据必须 fail-closed。
9. 每个请求、后台操作和子进程都有可传播的 `requestId/traceId`，但不传播秘密。
10. 所有缓存、集合、队列、重放历史和指标标签都有容量、TTL 或归并规则。
11. 关闭是有状态流程：先摘流，再停止接单，取消/保存在途工作，最后关闭存储；每个阶段有总预算。
12. 任何跨版本数据变化都必须提供 N-2 读取、预演、备份、恢复和兼容性验证。

## 3. 工作包总览

| ID | 工作包 | 优先级 | 依赖 | 目标产物 |
| --- | --- | --- | --- | --- |
| W1 | 工作区所有权与会话租约 | P0 | 无 | 单执行所有者、fencing、只读降级、双进程判据 |
| W2 | 浏览器与桌面认证会话 | P0 | 无 | 一次性交换、HttpOnly 会话、无查询参数令牌 |
| W3 | 结构化错误、关联 ID 与请求生命周期 | P0 | W5 可并行先行 | `AppError`、中间件、取消/截止时间、日志字段 |
| W4 | StorageKit、迁移和备份恢复 | P0 | W1 | SQLite 元数据、对象存储、迁移器、备份/恢复命令 |
| W5 | 完整协议 schema 与兼容门禁 | P1 | W3 | 143/143 请求/结果/错误/事件 schema 与生成链 |
| W6 | 持久化操作账本与恢复 | P0 | W1、W4、W5 | 操作资源、幂等、未知结果核对、恢复 |
| W7 | 模块依赖显式化与传输拆分 | P1 | W3、W5 | 窄依赖模块、单一组合根、独立中间件 |
| W8 | 领域状态机与协作操作分域 | P1 | W4、W5、W7 | 迁移表、聚合版本、outbox、独立协作 RPC |
| W9 | 前端领域状态、请求管理和性能预算 | P1 | W3、W5、W6 | 请求取消/重试、领域 store、流重放、包体基线 |
| W10 | 生命周期、可观测性与资源上界 | P1 | W3、W6 | draining、有界指标、trace、24 小时浸泡 |
| W11 | Secret、插件和发布供应链 | P1 | W1~W5 | 凭据分层、插件隔离、SBOM 与来源证明 |
| W12 | 单锁工程与分层测试/CI | P2 | 持续进行 | npm workspace 单锁、测试分层、升级与夜间门禁 |

## 4. 各工作包实施细节

### W1 工作区所有权与会话租约

**现状与判断**

内核已经提供经过审查的 `FileLock/AsyncFileLock`：原子获取、租约、心跳、接管与 fencing token 都已存在；`ServeInstance` 只用于识别和清理实例记录，明确不是锁。当前缺口在应用层没有把租约绑定到工作区、会话、回退、删除和后台执行。

**目标设计**

新增应用运行层 `WorkspaceOwnership` 与 `OperationLease`：

- 所有权键来自规范化后的工作区身份，不为不同路径拼写创建多把锁。
- 运行租约放在 `ATTESTKERN_HOME/locks/workspaces/<workspace-id>`，不写用户工作区。
- `serve` 声明 `owner` 或 `read-only` 角色；桌面和调度入口默认申请 `owner`。
- 回合、回退、删除、分叉、检查点、交付执行和状态修复在临界写入前取得会话/聚合租约。
- 租约 token 与实体版本一起持久化；提交前核对 token，发现被接管立即放弃写入，不尝试补偿覆盖。
- 所有者失联后只做“接管并恢复为 interrupted/needs_attention”，不自动重跑可能有外部副作用的步骤。

**实施步骤**

1. 写 ADR，固定“单工作站执行所有者、只读实例、显式接管”语义和错误码。
2. 建立 `WorkspaceIdentity` 归一化测试，覆盖 Windows 盘符大小写、分隔符、符号链接、UNC 和尾部分隔符。
3. 增加 `WorkspaceOwnership`，用内核 `AsyncFileLock` 获取长期租约并输出 owner/epoch；热路径不采用会阻塞事件循环的同步自旋。
4. 在 `serve` 启动与 `workspace.switch` 中接入角色裁决；无租约的写 RPC 在进入 handler 前统一拒绝。
5. 在 `ServerServices.tryAcquireSession` 外层增加进程间租约；保留进程内快速拒绝，但不能把进程内集合当最终裁决。
6. 为回退、删除、分叉、检查点等独立写入口复用同一 lease guard，禁止只有 `runTurn` 单独接线。
7. 记录接管事件、旧 owner、epoch 和恢复结果；控制面提供 `workspace.owner` 或诊断输出。
8. 设计 CLI 到当前所有者的受控代理；未实现代理前，明确要求先停止所有者，不能静默争抢。

**落地文件**

- 计划新增：`src/apps/server/runtime/WorkspaceOwnership.ts`、`SessionLease.ts`、`RuntimeRole.ts`。
- 计划修改：`CliServerCmds.ts`、`ServerServices.ts`、`TurnOrchestration.ts`、会话/检查点/交付模块和 `ServerModule.ts` 的统一执行前检查。
- 计划测试：`tests/WorkspaceOwnership.test.ts`、`tests/SessionLeaseRace.test.ts`、真实双进程夹具。

**验收**

- 两个独立 Node 进程同时以 owner 启动同一工作区，只有一个成功。
- 两个进程分别调用同一会话的 `turns.run`、`threads.rewind` 和 `sessions.delete`，最多一个写成功，文件、事件和索引无丢失。
- 强杀 owner 后新进程可接管，旧进程恢复时因 epoch 不匹配拒绝提交。
- 只读实例能查询但不能调用任何变更 RPC；错误信息明确说明当前所有者。
- 不对共享网络文件系统承诺强一致，诊断文本不误导用户。

**回滚**

先以默认关闭的角色开关部署只读和诊断模式，再启用写锁。回滚只关闭强制角色检查时，必须保留数据库版本检查和单实例诊断，不能回到多进程无检测写入。

### W2 浏览器与桌面认证会话

**现状与判断**

默认回环绑定、非回环强制 TLS、Origin 校验、常量时间 token 比较都已经正确。问题是浏览器端把同一长期服务令牌放进查询参数和 `sessionStorage`。只要 URL 被代理记录、扩展读取或调试工具显示，长期令牌就会泄露。

**目标设计**

- CLI、脚本和本机控制接口继续使用 `Authorization: Bearer`。
- 浏览器只持有短期 HttpOnly 会话 Cookie，不读取、存储或刷新原始服务令牌。
- 第一次打开使用短期一次性交换码，优先放在 URL fragment；页面读取后立即 POST 到交换端点并清除 fragment。交换码只在服务端有效一次且有短 TTL。
- Electron 主进程在内存持有侧车 token，通过 session header 注入或创建 HttpOnly 会话；renderer 不可见 token。
- SSE 自动携带同源 Cookie，不再使用 `?token=`。
- 服务端会话使用随机 opaque id、过期时间、撤销和轮换；Cookie 加 `HttpOnly; SameSite=Strict; Path=/`，TLS 或非回环必须再加 `Secure`；回环 HTTP 不加 `Secure` 并在真实浏览器验收，避免浏览器拒收 Cookie。
- 所有写请求继续校验 Origin；文件下载、SSE 和 WebSocket 使用同一会话裁决。

**实施步骤**

1. 增加 `/auth/session`、`/auth/logout`、短期交换码签发/消费和会话撤销；每次消费与过期清理有测试。
2. 将 `ServerAuthGuard` 拆成“凭据解析”和“授权策略”，删除普通请求的查询令牌分支。
3. Web 启动读取 fragment 后调用交换端点，移除 `AuthToken` 的 URL 持久化与 `sessionStorage` 逻辑。
4. EventSource 改由 Cookie 认证；删除 SSE `?token=` 查询参数。
5. Electron 主进程注入侧车认证，renderer 不获得服务令牌；工作区切换后重建会话。
6. 对访问日志、错误、诊断包统一脱敏 token、cookie、authorization 和交换码。
7. 保留一个版本周期的兼容诊断，但兼容分支不得继续接受长期令牌查询参数。

**落地文件**

- 计划新增：`src/apps/server/services/auth/AuthSessionService.ts`、`AuthExchange.ts`。
- 计划修改：`ServerAuthGuard.ts`、`HttpServer.ts`、`HttpBridgeTransport.ts`、`AuthToken.ts`、`EventStream.ts`、桌面 `HarnessSupervisor.ts` 与 window/session 创建链。
- 计划测试：`tests/AuthSession.test.ts`、`tests/AuthQueryTokenRejected.test.ts`、桌面 token 不进入 renderer 的静态与运行判据。

**验收**

- 普通 RPC、文件、静态资源、SSE、WebSocket 携带 `?token=` 全部拒绝。
- 一次性交换码只能使用一次，过期、错误 Origin、重放均拒绝。
- 浏览器 Cookie 对 JavaScript 不可读；关闭页面不会持久化原始 token。
- Electron renderer、console、local/sessionStorage 和 URL 中均找不到侧车 token。
- 代理日志和诊断包中不出现 bearer、cookie、模型 Key 或交换码。

### W3 结构化错误、关联 ID 与请求生命周期

**2026-12-18 落地**：`APP_ERROR_CATALOG` 与 `AppError` 已接入主分发和四条传输路径；`X-Request-Id`/`traceparent`、结构化日志、超时/断连信号和客户端 `effect/retryable/category` 已接线。工作区、会话、交付、协作、影响分析、配置、配额、插件、检查点、Diff 与文件服务等 RPC 运行域均已迁移到稳定错误码；静态门禁只允许模块注册、监听绑定和鉴权启动安全裁决保留裸 `Error`。逐方法超时/取消策略与持久化操作 ID 分别继续在 W5、W6 完成，故不把本工作包记成整包完成。

**现状与判断**

当前传输层根据异常文本调用 `rpcErrorCodeFor(text)`，错误语义会受本地化文案和包装层级影响。请求也没有统一关联 ID、应用级截止时间和取消传播。

**目标设计**

定义应用错误类型与契约错误目录：

```text
AppError {
  code, category, messageKey, retryable,
  effect: none | possible | committed,
  details?, operationId?, traceId?, cause?
}
```

- 领域代码抛稳定错误码；传输层只做一次映射，不解析 message。
- JSON-RPC 使用标准错误码承载协议层错误，`error.data` 携带稳定应用错误；HTTP 端点使用同一映射。
- 入站解析 `X-Request-Id`，缺失时生成；W3C `traceparent` 可透传，子进程只接收允许的 trace 字段。
- `AbortSignal` 从连接断开传播到用例和可取消的适配器；写操作的客户端断开不能等价为取消已提交操作。
- 每个 RPC 定义超时类别和取消策略；未知方法、未授权、校验、冲突、限流、暂时不可用和内部错误可区分。

**实施步骤**

1. 在 contracts 建立错误码、类别、是否可重试和 effect 的单一目录，生成类型与文档。
2. 在应用侧实现 `AppError`、包装器和测试辅助，不暴露 HTTP/JSON-RPC 细节给领域层。
3. 增加统一中间件：提取关联字段、建立 context、参数校验、鉴权、调用 handler、结果校验、错误映射、指标与日志。
4. 改造 `AppServer` 与 `HttpBridgeTransport` 共用同一分发/映射函数，禁止两份分类逻辑。
5. 接入取消和截止时间；长操作接口返回操作 ID 后，连接取消只取消订阅，不取消操作。
6. 将现有 `rpcErrorCodeFor(text)` 清零，保留临时适配必须标 TODO 和删除条件。

**验收**

- 自动扫描不存在基于错误文本分类的新分支。
- 同一错误经 HTTP、JSON-RPC、嵌入 API 返回相同稳定 code/category/retryable/effect。
- 每个请求日志都有 requestId、method、耗时、结果类别；秘密字段不出现。
- 慢连接断开、客户端取消和截止时间到期分别产生正确状态，不误杀已提交操作。

### W4 StorageKit、迁移、备份与恢复

**现状与判断**

应用已经有成熟的原子写、备份、损坏隔离和专用锁，但这些是各服务重复实现。`orders.json` 每次修改全量重写，配额等文件仍是直接覆盖写。继续复制同一协议会扩大恢复和迁移成本。

**目标设计**

StorageKit 是应用自有状态基础设施，不替代内核承诺的会话、审计和安全 FS：

- 可变元数据、聚合版本、幂等键、操作、索引和 outbox：Node 内置 `node:sqlite`，启用外键、WAL、busy timeout；关键事务默认完整同步。
- 不可变事件段、证据、附件：追加日志或 `sha256` 内容寻址对象，写入后读回校验大小与摘要。
- 提供统一事务、CAS 版本更新、迁移、备份、恢复、完整性检查、GC、配额和诊断接口。
- 数据库与对象通过事务 outbox 协调；启动时重放未完成 outbox，不把文件系统 rename 当事务提交。
- SQLite 作为权威源；导出 JSON/JSONL 是兼容和审计投影，不作为并发写入真源。
- 缓存、页面数据和可重建索引可放独立表或数据库，损坏后允许重建，不和要求修复混为一体。

**首个数据库最小范围**

第一批只建平台表，不一次迁移所有业务：`schema_migrations`、`workspaces`、`leases`、`operations`、`operation_events`、`idempotency_keys`、`outbox`。业务聚合在各自工作包逐域迁入。

**实施步骤**

1. 写存储 ADR，明确 SQLite、对象存储、内核存储和导出文件的边界。
2. 建 `StorageKit` 接口、SQLite 适配器、迁移器、迁移锁、迁移校验和完整性检查。
3. 迁移文件不可修改；每条迁移记录版本、名称和摘要；新库初始化与旧库升级走同一路径。
4. 实现 `storage status`、`storage backup --to`、`storage verify`、`storage restore --from`；恢复只能在没有所有者时执行。
5. 迁移前自动生成可校验备份，执行 dry-run 和结构检查；失败不切换权威源。
6. 先迁移新的操作账本，再将 `QuotaStore`、`DiffCommentStore` 等原子缺失最明显的小状态迁移；交付存储单独立项，保留导入器和旧文件只读证据。
7. 为文件系统错误、忙锁、磁盘满、半写对象、迁移中断和损坏数据库提供故障注入适配层。
8. 加入保留策略：按年龄/大小清理缓存、临时对象和过期幂等键，不删除受审计、置顶或运行中资产。

**落地文件**

- 计划新增目录：`src/apps/server/storage/`，包含 `StorageKit.ts`、`SqliteDatabase.ts`、`MigrationRunner.ts`、`BlobStore.ts`、`OutboxRepository.ts`。
- 计划新增迁移：`src/apps/server/storage/migrations/0001_platform.sql` 等。
- 计划新增 CLI：`src/apps/cli/StorageCommand.ts`。
- 计划修改：`QuotaStore.ts`、`DiffCommentStore.ts`、`DeliveryRepository.ts` 由适配器逐域替换，不保留双权威写入。

**验收**

- 在写前、fsync 后 rename 前、数据库提交后 outbox 发布前等故障点强杀，重启均得到可解释状态。
- 迁移旧版本夹具不丢字段，dry-run 不改原文件；活跃所有者和磁盘不足时拒绝迁移。
- 数据库 `integrity_check` 失败时 fail-closed，保留原文件并给出备份恢复路径。
- 十万条会话摘要或大量交付记录的分页查询不依赖全量文件扫描。
- 自动生成备份恢复后，聚合版本、操作、outbox 和对象引用一致。

**迁移与回滚规则**

每个域按“新增读取适配器 → 基线对比 → 单次导入 → 切换权威源 → 移除旧写路径”迁移。切换后旧文件只做只读导出。回滚依靠切换前备份恢复；不承诺旧程序直接写新 schema。

### W5 完整协议 schema 与兼容门禁

**现状与判断**

参数表已覆盖 143 个方法，但生成依据仍偏向 handler 消费面；结果由客户端标注并用断言收窄，外部 SDK schema 只有 8 个方法。协议不能只描述“调用可能传什么”，必须描述“服务承诺返回什么、会报什么错、会发什么事件”。

**目标设计**

在 `packages/contracts/` 增加语言无关 schema 源。推荐 JSON Schema 2020-12，若其判别联合表达不够，可在构建期先生成标准 JSON Schema，但产物必须是标准且可被其他语言读取。

每个方法声明：名称、版本、域、传输能力、作用域、参数 schema、结果 schema、错误 code 集合、流事件、超时类别、幂等策略、敏感级别、弃用版本和替代方法。

由同一 schema 生成：

- RPC 名称常量与 owner 清单；
- 入参/结果/事件 TypeScript 类型；
- 通用运行时参数与结果校验器；
- 服务端 handler 参数/返回类型；
- Web 领域客户端与外部 TS/Python SDK；
- 方法文档、权限与错误文档；
- 兼容性快照和 breaking-change 报告。

**实施步骤**

1. 先冻结 schema 元模型和版本规则，不直接批量手写 143 份散文件；可按域一个 schema 文件，单方法为 `$defs`。
2. 建立 `scripts/ContractsDiff.ts`，比较基线分支与当前版本：删除方法/字段、收紧可选或枚举、改类型、改必需错误视为破坏性变更。
3. 用生成器替换 `GenerateContracts.ts`、`GenerateRpcParams.ts`、`GenerateRpcClient.ts` 的职责，保留命令别名一个周期。
4. 先生成 8 个现有方法验证闭环，再按域迁移其余方法；旧 `RpcParams` 表作为临时生成物，不保留两份权威源。
5. 服务端边界校验入参；测试环境校验每个结果和流事件；生成客户端直接得到结果类型，删除手写 `as` 收窄。
6. 将 `delivery.collaboration` 定义为首版兼容适配器的判别联合，随后在 W8 拆成独立方法。
7. 新字段默认只做增量；删字段、改语义或收紧约束必须新增方法版本或替代方法，并按 N-2 规则迁移。

**验收**

- 所有已注册方法都有请求、结果、错误集合和弃用元数据，无遗漏、无重复真源。
- 每个方法至少一个合法请求、一个非法请求、一个合法结果和一个非法结果契约用例。
- 任一破坏性 schema 变化在 CI 中失败，除非显式升级兼容声明和迁移文档。
- 外部 SDK 覆盖与 Web 相同的完整方法集，不再只覆盖 8 个方法。
- 生成物漂移检查在干净工作树中 diff 为空；契约生成过程不依赖扫描 handler 实现文本。

### W6 持久化操作账本与恢复

**现状与判断**

`turns.run` 等接口把长任务完成和单次请求绑定。网络断开使客户端无法知道任务状态，服务重启后也不能从统一列表恢复。SSE 的内存重放和审批查询只能修补部分场景。

**目标设计**

引入通用操作资源，不把“操作”做成无限扩展的伪领域；它只描述异步执行的生命周期和恢复，不替代业务聚合。

状态至少包含：`queued`、`running`、`waiting_input`、`canceling`、`succeeded`、`failed`、`canceled`、`interrupted`、`needs_reconciliation`。每次启动是独立 attempt；操作保存 kind、关联 session/aggregate、输入引用、结果引用、最后进度、错误、幂等键、owner epoch 和版本。

API 目标：

- `operations.start`：持久化意图并返回 operationId；同一幂等键和同摘要返回原操作，不同摘要返回冲突。
- `operations.get/list`：供重连和 UI 恢复，返回摘要，不返回巨大日志。
- `operations.cancel`：请求取消并可追踪到终态，不以 RPC 返回成功当作已停止。
- `operations.events` 或既有 SSE 通知：只做增量传输；服务端持久事件序号是游标。
- `turns.run`、`threads.create/continue` 保留一个兼容周期，内部调用操作服务；新 Web 使用新接口。

**实施步骤**

1. 定义状态机、合法迁移、幂等键作用域和错误语义，先写模型判据。
2. 建操作仓储和恢复扫描器；启动先接管过期 lease，再把遗留 running 操作转为 interrupted 或 needs_reconciliation。
3. 运行器在外部调用前记录 intent；有 provider request id 就保存，可证明只读/幂等的步骤才自动重试。
4. 完成事件与业务事实在同一事务或 outbox 中写入，SSE 发布失败不影响操作已成功。
5. Web 建立操作订阅和快照恢复；页面刷新先查 operation 与 thread snapshot，再订阅增量，不能依赖“还留着 fetch”。
6. 将 turns、交付执行、自动化和其他长动作分阶段接入；短查询继续同步 RPC，不把全部接口异步化。
7. 为保留的同步兼容接口明确内部超时和断连行为，不将客户端断开误判为取消。

**验收**

- 在排队、调用模型前、模型已收到但响应未回、工具执行中、结果落盘后和通知发送前强杀，重启状态符合设计且不重复付费调用。
- 双击发送、响应丢失后重试、两个客户端同时 start，使用同一幂等键只生成一个操作。
- 关闭所有页面不终止已提交任务；显式 cancel 在有限时间内进入终态或诚实报告仍在取消。
- 新 UI 不再等待一个数十分钟的 `turns.run` 请求维持活着。

### W7 模块依赖显式化与传输拆分

**现状与判断**

`registerModules` 的注册表解决了“方法注册在何处”，但模块仍从 `ctx.services` 获取任意协作者。它适合搬迁期，不适合作为长期边界。`HttpServer` 也承担了过多传输职责。

**目标设计**

- 每个业务模块由工厂函数创建并声明窄依赖接口，例如交付模块只拿到交付仓储、执行端口、时钟和事件发布器。
- 组合根可以看全部具体实现；领域模块不能 import 另一个模块的私有服务，只能依赖契约化端口或应用用例。
- 领域事实通过事务 outbox 发布；模块不直接操作全局 transport。
- HTTP 分为 auth/origin、router、static/files、RPC、SSE、health 和 lifecycle 组件；JSON-RPC 与嵌入传输复用同一用例分发。
- 结构规则用 TypeScript AST 或依赖图工具检查，不再继续堆叠容易误伤的正则。

**实施步骤**

1. 先为 threads、configuration、sessions 三个高频模块写窄依赖工厂，保持 RPC 行为不变。
2. 将 `ServerModuleContext.services` 改为模块上下文只含 `rpc/notify` 等最小能力；业务依赖来自工厂闭包。
3. 建 `composeServer.ts` 作为唯一构造位置，把服务创建顺序写成可读的分组；避免动态 getter 互相回读形成隐式环。
4. 拆出 `RequestPipeline`、`AuthMiddleware`、静态文件处理器和 `SseEndpoint`；`HttpServer` 只持有服务器与启动/关闭。
5. 建模块依赖矩阵，任何模块循环、跨层 import 或从 `web` 反向依赖都在静态检查失败。
6. 不要求每个模块独立 npm 包；逻辑边界先成立，只有真实独立发布需求才拆包。

**验收**

- 核心模块可以不实例化 `ServerServices` 完成单测。
- 模块依赖图无环，所有跨模块依赖列在接口清单中。
- 鉴权、请求校验、错误映射、日志和取消在 HTTP/嵌入/stdio 上使用同一实现。
- 新增非生成手写文件以 500 行为拆分预警、800 行为硬上限；超过 800 行必须有架构例外和拆分计划，历史大文件在实质修改时优先顺带收敛。

### W8 领域状态机与协作操作分域

**现状与判断**

交付状态、计划版本和中断恢复已有实质机制，不应推翻。需要补的是显式迁移表、统一命令幂等和审计事实。协作 33 个操作藏在一个 RPC 后，权限、超时、错误和独立演进的粒度不足。

**目标设计**

- 交付单、任务、候选、预算预留、PR 和撤销都有明确迁移表；服务不能通过任意字段赋值跳过迁移。
- 聚合命令包含 `expectedVersion` 与幂等键；更新在一个事务中校验版本、迁移状态、追加 outbox 和递增版本。
- 已验收/归档终态保持不可变；返修创建新聚合或显式新版本，不修改历史证据。
- 外部副作用记录 intent、requestId、响应和不确定性；合并/PR/通知进入 `needs_reconciliation` 后由只读核对恢复。
- 协作命令先成为严格判别联合，随后拆为 `collaboration.repository.*`、`collaboration.order.*`、`collaboration.member.*` 等方法；旧 `delivery.collaboration` 仅作兼容适配器。
- 交付领域和团队协作共享事务边界但保持模型分离，避免继续扩大一个 `switch(op)`。

**实施步骤**

1. 从现有 contracts 状态值表出发写迁移矩阵，列出 owner、前置状态、事件、后置状态、非法条件和副作用类别。
2. 为交付和协作编写模型测试，随机生成命令序列并检查终态、版本单调、不可变证据和非法迁移拒绝。
3. 迁移 `DeliveryRepository` 到 StorageKit；将多表事务和 outbox 作为权威更新，保留旧快照导入器。
4. 给敏感命令统一加幂等键；对历史 requestId 做兼容推导，不能把历史未知值补造为已确认事实。
5. 把协作命令 schema 先做成按 op 判别联合并在边界拒绝多余/缺失字段；然后逐组增加独立 RPC。
6. 删除旧 switch 写路径前至少完成一个兼容周期和 N-2 客户端测试。

**验收**

- 随机命令序列不产生非法状态，重复命令不重复扣费、创建任务或产生外部副作用。
- 计划版本、候选提交、检查、评审和验收始终绑定对应提交与策略版本。
- 协作每个方法有独立权限、错误集合、结果 schema 和审计事件；旧聚合接口不能绕过权限。
- 重启恢复不会把已发生但结果未知的 PR/通知直接重发。

### W9 前端领域状态、请求管理和性能预算

**现状与判断**

前端已经有虚拟流窗口、懒面板、事件路由和大量可访问性判据，不应重写 UI。主要问题是根状态和 `AppController.patch` 覆盖过多领域，请求没有统一取消/截止/重试能力，并发回合仍需全局推断。

**目标设计**

- 保留 React 和现有设计系统，不默认引入 Redux 等新库。使用类型化领域 store/reducer 与 `useSyncExternalStore`，根 App 只做组合和布局。
- `RpcTransport` 统一请求 ID、AbortSignal、截止时间、错误映射、traceId 和重试策略；自动重试只作用于声明幂等的读请求或同一幂等键。
- 连接、会话、回合/输入队列、审批/提问、文件/预览和设置拆为独立状态机；每域只暴露命令和快照。
- 流式增量只更新临时视图；最终以持久事件和快照为准。工作区 epoch、会话 epoch 和操作 ID 共同防止迟到响应写错视图。
- 维护面板懒加载与现有 chunk 分组红线。历史上细拆 antd 造成循环块白屏，不能在未做真浏览器验证时重新按组件硬切。

**实施步骤**

1. 先建立请求管理器和控制器调用记录，支持取消、延迟与错误分类；保持当前 UI 形态和行为。
2. 将 `turns.run` 调用替换为 operations start + 操作快照/订阅，失败分支区分请求失败与操作未知。
3. 先迁出连接与 stream，再迁出 composer/queue，最后迁出会话及设置；每次迁移保留行为测试。
4. `StreamEventRouter` 只接收通过 schema 的事件，未知畸形事件记录指标并丢弃，不污染领域状态。
5. 增加构建 manifest、首屏资源清单和操作预算；当前总产物和最大块只作基线，不能凭目录推测。
6. 用参考 Windows 设备测冷启动、热启动、首屏、会话切换、大会话滚动和空闲内存；预算超标由 CI/评审阻断并附原因。

**建议的初始性能目标**

| 指标 | 初始目标 | 测量条件 |
| --- | --- | --- |
| 热启动到工作台可操作 | P95 ≤ 1.5 秒 | 参考 Windows x64、已有缓存 |
| 冷启动到工作台可操作 | P95 ≤ 3 秒 | 参考 Windows x64、无预热 |
| 空闲 24 小时 RSS 增长 | 稳定后无可解释单调增长 | 固定工作集与周期操作 |
| 1 万事件会话首屏交互 | 不阻塞输入，DOM 数量有上界 | 虚拟窗口探针 |
| Web 资源回归 | 关键路径或总预算增长 >10% 必须解释 | 同一构建模式和压缩口径 |

**验收**

- 工作区或会话切换后旧请求不能回写新视图；取消请求能传到服务端可取消层。
- 并发会话不再依赖“全应用只有一个回合”推断流归属。
- 操作断线重连通过快照恢复，不靠保留中的 fetch closure。
- 首屏、长会话和包体预算形成可复跑报告；不把截图目测当性能结论。

### W10 生命周期、可观测性与资源上界

**现状与判断**

健康探针、SSE 背压、崩溃护栏和优雅退出已有基础。缺口是进程角色和 draining 没有统一生命周期，指标无界且只存在内存，日志关联不足。

**目标设计**

- 生命周期状态机：`created → starting → ready → draining → stopping → stopped`，失败进入 `failed`。
- `readyz` 返回可公开的组件就绪摘要；draining 后立即失败，不再接新变更。
- 关闭按固定顺序：停止监听/摘流 → 拒绝新操作 → 取消可取消订阅和外部请求 → 保存操作 → 发布最终 outbox/落盘 → 关闭存储。总超时统一计算，每步不能各自重新获得完整预算。
- 日志为结构化事件，统一 requestId/traceId/operationId/workspaceId，按大小和时间轮转并脱敏。
- 指标标签只允许已知 method/tool/type；未知值归入 `other`。会话集合改为计数或有界 TTL，缓存快照带上限。
- 支持本地诊断包和可选 OTLP 导出；默认不依赖外部观测服务。

**实施步骤**

1. 建 `LifecycleController` 和 `DrainController`，桌面壳、CLI serve 与嵌入 API 共用。
2. 给 RPC、操作、领域用例和子进程传播 trace 上下文；进程边界用受控环境变量或参数，不携带秘密。
3. 重做 Metrics 内部存储：固定计数器、直方图或有界集合；Prometheus 文本保持兼容。
4. 审计所有 `Map/Set/setInterval` 缓存和重放区，逐项标注上限、TTL、unref 和关闭清理责任。
5. 增加 `diagnostics` 生成器：版本、组件健康、存储校验摘要、脱敏配置来源和最近错误；不打包原始会话与凭据。
6. 建 24 小时浸泡脚本和故障注入脚本，记录 RSS、heap、句柄、事件循环延迟、操作恢复和日志轮转。

**验收**

- `readyz`、日志和 UI 在 draining 阶段一致显示不可接新工作。
- 关闭过程中已提交操作要么完成，要么持久标记 interrupted/needs_reconciliation；没有半写状态。
- 24 小时重复会话、流、模型 mock、失败任务后内存进入平台期，句柄数不持续增长。
- 指标标签不随用户输入模型名、工具名或文件路径无限增长。
- 诊断包可在支持场景定位问题且秘密扫描为 0 命中。

### W11 Secret、插件和发布供应链

**现状与判断**

桌面已有 CSP、导航拦截、IPC 来源校验、权限限制、更新签名与安装包验证，这些是正确基础。长期风险集中在秘密分散、第三方插件权限和发布物可验证性。

**目标设计**

- 建统一 `SecretProvider`：操作系统凭据库优先，Vault 为回退；领域只拿短期 secret handle，不读取整份配置。
- 普通配置只保存凭据引用和非敏感状态；导出、日志、诊断和错误只显示存在/缺失。
- 插件 manifest 声明权限、网络域、文件范围和资源上限；安装时显示授权差异，更新权限需要重新确认。
- 不可信第三方插件在受控子进程/沙箱执行，宿主只暴露语义化 capability；仅第一方可信插件允许进程内加载。
- 插件包与更新包都要签名并记录来源；缺签名时显式降级和警告，不靠文件名判断可信。
- 发布生成 SBOM、校验摘要、签名、通道与兼容版本；更新失败可回到上一安装版本。

**实施步骤**

1. 列出当前所有模型 Key、OIDC、webhook、Vault 和 GitHub 凭据路径，做“读取/存储/日志/导出”四向清单。
2. 实现 `SecretProvider` 适配器和内存清除；迁移顺序先模型凭据、再 OIDC/webhook、最后开发工具消费点。
3. 将插件权限从声明升级为运行时 capability 授予，增加撤销、审计和权限变更确认。
4. 为不可信插件建立独立进程、消息协议、超时、内存/并发限制和崩溃隔离。
5. 发布流水线增加 SBOM、制品摘要、签名和来源信息；签名仍是发布硬门禁。
6. 对 URL 抓取、Provider、Webhook 和插件网络实施私网地址、DNS 重绑定、重定向、大小与解压上限测试。

**验收**

- 凭据明文不进入配置、事件、日志、错误、崩溃信息、诊断包或子进程 argv。
- 插件没有声明权限时调用被宿主拒绝；撤销后下一次调用立即失败。
- 不可信插件崩溃不带走主机，不能直接访问 Node、Electron 或任意文件系统。
- 每个发布物可以从摘要追溯到构建、依赖和签名验证结果。

### W12 单锁工程、版本一致性与分层测试/CI

**现状与判断**

根和 desktop 当前分别安装依赖与维护锁文件；契约包版本为 `0.0.0`，主包版本手工同步。CI 能覆盖 Windows 主链，但单项超时和全链串行使故障定位与反馈偏慢。83 个测试文件包含直接读源码或文件，其中契约/文档门禁合理，行为测试若依赖源码形态会阻止重构。

**目标设计**

- 继续使用 npm workspaces，把 desktop 纳入根 workspace，只保留根 `package-lock.json`，固定 `packageManager` 和 Node 版本文件。
- 一个版本源生成根、Web、桌面和契约版本；发布前验证全部包版本、迁移版本、内核版本和更新通道一致。
- 行为测试以公共接口为准；源码结构只用 AST 或依赖图检查。保留状态词表、契约、审计 golden 和隐藏代码扫描等真正防缺陷的门禁。
- 测试分层：契约/纯逻辑、组件、真实存储/Git 集成、双进程、真实 Chrome、桌面 GUI、安装升级、夜间浸泡。
- PR 快跑稳定，完整验证按时运行，夜间执行长周期与升级测试；失败必须能定位到工作包，不把所有失败归为一个长命令超时。

**实施步骤**

1. 在一个独立提交中把 desktop 加入 workspace，移除子锁，修正所有脚本调用，验证 electron-builder stage 不复制多余依赖。
2. 添加 `scripts/CheckReleaseMetadata.ts` 和版本更新入口；禁止手工只改某一个 package.json。
3. 建 `CheckModuleGraph.ts`，使用 TypeScript Compiler API 解析 import 和模块工厂依赖；把现有反向依赖规则迁入。
4. 按行为重写最容易因搬文件失败的源码文本测试；保留有明确安全价值的硬编码、生成物和 golden 判据。
5. 统一测试夹具：临时 HOME、工作区、内存/mock Provider、可控时钟、故障文件系统和子进程控制器，避免污染真实用户目录。
6. 增加脚本：`test:contract`、`test:integration`、`test:process`、`test:upgrade`、`test:soak`、`verify:fast`。保留 `verify` 作为聚合总门禁。
7. CI 拆分静态、快速单测、集成/进程、Windows 打包和夜间任务；跨平台支持矩阵写清楚。Windows 是正式发行门禁，其他系统不被虚假宣称为正式支持。

**必须新增的非功能测试**

| 类别 | 必测场景 |
| --- | --- |
| 双进程 | owner 竞争、会话并发、回退/删除竞态、接管后旧 token 写入 |
| 崩溃恢复 | 每个提交点强杀、故障注入、半写对象、锁过期、磁盘满 |
| 迁移升级 | N-2 → N、dry-run、迁移中断、备份恢复、未知新 schema 拒绝 |
| 外部副作用 | 请求已发送但响应丢失、重复回调、取消竞争、未知 PR/通知状态 |
| 长期运行 | 24 小时浸泡、缓存淘汰、日志轮转、句柄和 RSS 平台期 |
| 安全 | 查询令牌拒绝、CSRF/Origin、secret 扫描、路径越界、插件撤销 |
| 发行 | 安装、升级、失败回滚、签名、载荷校验、版本元数据 |

## 5. 分阶段执行路线

阶段以出口条件推进，不以日历承诺。一个阶段可以拆多个提交，但不得把多个未验证的大重构合成一个提交。

### 阶段 A：安全与基线闭环

包含 W3 的最小错误/关联 ID 基础、W2、W1。若 W3 schema 目录尚未完成，可先实现应用错误类型与日志关联，但不新增第二套永久错误表。

出口条件：

- 查询参数令牌拒绝；浏览器和 Electron renderer 不持有长期令牌。
- 单工作区单执行所有者；双进程竞争用例通过。
- 每个请求有 requestId，错误不再按文本分类。
- 形成 `docs/adr/` 中关于本地单写者、认证和数据归属的 ADR。

### 阶段 B：持久化与协议基础

包含 W4 的平台表/迁移器/备份恢复、W5 全协议 schema 和 W6 操作账本。先操作账本，后迁移业务存储。

出口条件：

- 143 个方法的请求、结果、错误和弃用信息不再有第二份真源。
- `operations` 可在任意状态崩溃恢复，旧 `turns.run` 通过兼容适配器仍可用。
- `storage backup/verify/restore` 有真实故障与损坏夹具。
- 应用不再新增裸文件覆盖写。

### 阶段 C：降耦与业务收敛

包含 W7、W8 和 W9 的请求/操作迁移。先显式依赖和传输中间件，再迁交付/协作存储，最后切前端领域状态。

出口条件：

- 高频模块不依赖 `ServerServices` 大桩，传输中间件只有一份。
- 交付与协作状态迁移由表和模型测试约束，旧写路径清零或有明确删除日期。
- Web 不再以长 `turns.run` fetch 作为状态恢复依据；请求可取消，过期响应不跨工作区回写。
- 性能预算和构建 manifest 进入评审/CI。

### 阶段 D：长期运行与发布治理

包含 W10、W11、W12 剩余项和完整夜间门禁。

出口条件：

- 24 小时浸泡、升级、双进程和外部副作用测试稳定。
- 凭据不进入普通配置/日志；插件授权和隔离有对抗用例。
- 单 workspace、单锁、单版本源；发布物有 SBOM 与来源证明。
- `verify:fast` 支持日常 PR，完整 `verify` 和夜间任务继续覆盖发布风险。

## 6. 推荐真实提交批次

以下是实施顺序，不要求一批对应一个 PR；每项应能独立评审和回滚。

| 批次 | 内容 | 禁止混入 |
| --- | --- | --- |
| 00 | ADR、基线脚本、指标快照 | 不顺手重构业务 |
| 01 | `AppError`、关联 ID、统一错误映射 | 不改业务返回形状 |
| 02 | 浏览器交换会话、Cookie、桌面注入、拒绝查询 token | 不删 CLI Bearer |
| 03 | WorkspaceOwnership、角色、会话 lease 接口 | 不先迁数据库 |
| 04 | StorageKit 接口、SQLite 平台表和迁移器 | 不一次迁所有服务 |
| 05 | 备份/恢复/完整性命令与故障测试 | 不加入自动删除用户数据 |
| 06 | Operation 契约、仓储、恢复器 | 不删除旧 `turns.run` |
| 07 | 新 operations RPC、Web 兼容接入 | 不同时重写流渲染 |
| 08 | 完整契约 schema 与新生成链 | 不保留双权威手工表 |
| 09 | 先迁 Quota/评论等小状态，再迁 Delivery | 不双写两个权威源 |
| 10 | Server 模块窄依赖与 HTTP 中间件拆分 | 不改变 RPC 名称 |
| 11 | 协作 op 严格联合、独立 RPC 与兼容适配 | 不一次删除旧接口 |
| 12 | Web RequestManager、领域 store 分批迁移 | 不改视觉主题 |
| 13 | 生命周期、有界指标、诊断包 | 不接强制外部观测服务 |
| 14 | SecretProvider、插件隔离、SBOM | 不绕过签名硬门禁 |
| 15 | workspace 单锁、版本一致性、CI 分层 | 不改产品行为 |

每批必须包含：代码、schema/迁移、正向测试、负向与恢复测试、必要文档、兼容说明和回滚说明。涉及生成契约时同一提交包含生成物；涉及数据时同一提交包含旧夹具导入验证。

## 7. 最终“真实实现”清单

### 7.1 新增基础设施

- `src/apps/server/runtime/`：运行角色、工作区所有权、会话租约、draining 与生命周期。
- `src/apps/server/services/auth/`：一次性交换、opaque 会话、撤销和轮换。
- `src/apps/server/storage/`：StorageKit、SQLite、迁移、对象、outbox、备份恢复和保留策略。
- `src/apps/server/services/operations/`：操作状态机、仓储、运行器、恢复和未知结果核对。
- `src/apps/server/core/errors/`：应用错误、错误包装、传输映射。
- `packages/contracts/protocol/` 或等价目录：语言无关协议 schema 与兼容基线。
- `web/src/core/transport/`：请求取消、截止时间、重试和操作订阅。
- `web/src/ui/stores/`：按领域划分的有界状态，不要求引入第三方状态库。
- `scripts/CheckModuleGraph.ts`、`CheckReleaseMetadata.ts`、`ContractsDiff.ts`、浸泡和升级脚本。

### 7.2 必须改造的现有入口

- 内核锁与原子写继续经 `src/host/kernel/` 消费，不绕过对接面，不在应用复制实现。
- `CliServerCmds.ts`、`ServeShutdown.ts`、`ServerAuthGuard.ts`、`HttpServer.ts` 接入角色、会话和生命周期。
- `AppServer.ts`、`ServerModule.ts`、`ServerServices.ts` 从服务定位器迁向组合根和模块工厂。
- `TurnOrchestration.ts`、交付/协作执行服务、自动化和检查点写入口接入操作与租约。
- `Metrics.ts`、日志、桌面 `HarnessSupervisor.ts`、IPC 与事件流接入关联 ID、资源上限和秘密隔离。
- `package.json`、`desktop/package.json`、锁文件、CI、`knip.json` 和发布脚本完成单锁与版本一致性。

### 7.3 完成定义

一项工作只有在以下条件全部满足时才可标记完成：

- 正常路径、非法输入、重启、取消、重复提交和权限拒绝都有行为判据。
- 数据变化有 schema/迁移、旧版本夹具、备份恢复和失败原子性证明。
- 协议变化有生成物、兼容差异说明和 SDK/文档同步。
- 新状态或缓存有容量、TTL、清理和关闭责任。
- 日志有稳定事件名和关联字段，错误有稳定 code，不输出秘密。
- 性能、内存或包体影响有同一口径的前后数据。
- 文档更新架构总览、ADR、运维/迁移说明和 Changelog；未执行的真实外部验收明确列出，不伪造通过。
- 阶段出口前执行受影响定向检查，合并前执行 `verify`；夜间项单独保留真实收据。

## 8. 风险与回滚

| 风险 | 预防 | 触发后的处理 |
| --- | --- | --- |
| 租约误判导致双写 | fencing token 随提交校验，接管只处理过期持有者 | 立即拒绝旧写入，保留原数据；禁止自动覆盖 |
| 迁移中断或新版本数据被旧程序打开 | 迁移锁、备份、版本检查、事务、只读拒绝 | 停所有所有者，从迁移前备份恢复 |
| 认证改造锁死 Web/桌面 | 先兼容 UI 行为但拒绝长期查询 token，桌面真实冒烟 | 保 CLI Bearer 和短期交换，不回退到 URL 长期令牌 |
| 操作重复产生外部副作用 | intent 先落盘、幂等键、未知状态人工/只读核对 | 标记 needs_reconciliation，不盲目重发 |
| 协议一次迁 143 个方法失控 | 先 8 方法闭环，按域迁移，旧表由生成器暂时产出 | 保持旧生成命令一个周期，修复 schema 后重生成 |
| SQLite 替换改变并发/性能 | 平台表先行、真实数据量与忙锁基准、分域迁移 | 单域切回旧读取器，但必须先停写并恢复备份 |
| 前端分批迁移产生双状态 | 一次只迁一个领域，旧控制器只转发不复制权威 | 回退该领域提交，不清用户草稿和设置 |
| 指标/缓存上界误删诊断信息 | 先采样历史基线、保留聚合计数和可配置诊断级别 | 恢复上界参数但保留硬上限，禁止回到无界集合 |
| 单锁/workspace 改造破坏打包 | 单独提交，验证 stage 内容、electron-builder 和安装包 | 恢复旧打包脚本前先查清依赖来源，不混入业务修改 |
| 测试重构降低安全覆盖 | 只迁移实现形态断言，保留安全、契约、golden 门禁 | 任一安全用例缺失即阻断，不以速度为由删除 |

## 9. 交付看板字段

每个工作包在需求或实施记录中使用以下字段，避免“做了很多但没有可核对结果”：

| 字段 | 内容 |
| --- | --- |
| 工作包 | W1～W12 及子项 |
| 负责角色 | 架构/后端/前端/桌面/测试/发布，不要求写个人 |
| 现状证据 | 文件、基线命令、真实故障或量化数据 |
| 改动范围 | 新增/修改路径与明确不做什么 |
| 数据影响 | schema、迁移、备份、兼容周期 |
| 协议影响 | 方法/事件/错误 schema 与兼容差异 |
| 验证 | 定向命令、真实进程/夹具、未执行外部项 |
| 出口 | 可观察验收条件，不以“代码已写”代替 |
| 回滚 | 功能开关、备份恢复或兼容适配器 |

## 10. 结论

当前项目已经跨过“能运行的原型”阶段，接下来最昂贵的不是新增功能，而是让多个长期事实只有一个权威来源：谁是写入者、数据何时提交、操作是否发生、协议承诺什么、错误意味着什么、资源由谁释放。

按本计划实施后，产品应具备以下长期形态：桌面和 CLI 可以安全共存；长任务跨页面和重启可恢复；数据和协议升级有证据、有兼容、有恢复；插件和凭据有硬边界；前端不会随功能线性膨胀；CI 能在几分钟内拦下大部分错误，并用夜间真实故障测试保障发行质量。

任何与上述目标冲突的临时捷径，都应记录 ADR 例外和删除条件。架构定型不是再加一层抽象，而是让这些不变量成为代码、契约和门禁默认会守住的事实。

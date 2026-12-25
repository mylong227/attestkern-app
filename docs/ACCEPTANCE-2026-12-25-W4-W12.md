# W4–W12 实际验收记录（2026-12-25；不含 24 小时浸泡）

本文件记录本轮在真实工作树上补做的可复现验证、代码修复和仍未通过/无法在当前环境完成的外部条件。范围是 W4–W12，按用户要求不包含 24 小时浸泡。历史结论保留在 [架构定型与升级实施计划](ARCHITECTURE-FINALIZATION-PLAN.md) 和 [W12 分层验证](W12-LAYERED-VERIFICATION.md)；本文件不把历史文字当作本轮收据。

## 1. 结论摘要

**已取得真实证据的部分**

- 本机 Windows 10（10.0.19045）、Node `v24.22.1`、npm `11.19.1` 下，分层 static / fast / integration / process / upgrade / 短时 soak 均完成最终复核并退出 0。
- 真实 Electron 开发态隔离 GUI 冒烟 8/8 通过；真实 NSIS 静默安装到隔离目录成功；**安装版**真实 Electron 窗口冒烟 8/8 通过（窗口存在/可见、真实侧车 ready、UI origin、React 挂载与 bridgeVersion=3、托盘创建；通知和深链为观测项）。
- 真实系统 Chrome 定向回归 7/7 通过；真实 `dist` serve + 真实 Chrome 探针验证了 React 工作台真实挂载、HttpOnly 会话 Cookie 对页面脚本不可见、scoped `collaboration.snapshot` 有结果、旧 `delivery.collaboration` 返回 `method_not_found`。
- 真实 NSIS 构建产出了带自签测试签名和 RFC3161 时间戳的安装包，并实际安装后启动验证。**它不是正式可信发行签名**：`Get-AuthenticodeSignature` 状态为 `UnknownError`（证书链不受本机信任），`npm --prefix desktop run signing:check` 退出 1。
- W8 恢复新增真实 SQLite/DPAPI/本机 loopback HTTP 回归 2 条通过；W10 可选 OTLP 导出真实 loopback collector 3 条通过；W11 不可信插件真实独立 Worker 子进程隔离/崩溃恢复 1 条通过；W11 真实 DPAPI/Vault/OIDC 13 条通过、1 条需 opt-in 的 CLI serve 用例跳过（该 3 条在显式 opt-in 下另行 3/3 通过）。
- 完整 Web 套件两次运行各 386 个文件、1724 条用例。第一次 1720 通过、3 失败、1 跳过（失败为本轮新增旗标登记缺失、BrowserSwitch 环境隔离、工作区构建产物导致真实树节点预算不一致）；前两项已修复，第三项经把构建 intermediates 移出仓库后复跑通过。第二次 1720 通过、3 条 W11 用例在重负载下 120s 超时、1 跳过；两份 W11 测试文件单独复跑 13 通过、1 跳过。**整层没有一次绿色退出**，因此不能写“verify:web 整层通过”，只能记录以上实际结果和已完成的修复。

**仍未通过或无法在当前环境完成的部分**

- 无公信代码签名证书/HSM/云签名账户：只能使用临时自签测试证书；无法验证受信 Authenticode、SmartScreen 放行、外部机器安装体验。
- 无正式已发布的 N-1 安装包和线上更新通道：`electron-updater` 实跑报 `No published versions on GitHub`；正式发行后升级、真实 N-1→N 数据迁移、失败回滚、升级后 GUI 均未完成。本地试装的“覆盖旧构建”结果见 §5，未成功。
- 真实交互式安装向导、默认 `%LOCALAPPDATA%\Programs\AttestKernel` 安装、开始菜单/桌面快捷方式、卸载器真实清理、保留用户数据、高 DPI/IME、系统通知和深链注册未完成；本机自动化卸载器两次退出 0 但未删除安装目录，不能记通过。
- 真实公网 GitHub PR/webhook 外部副作用未知结果对账、公网模型厂商/付费模型、真实外部 IdP、外部 Vault、真实外部 OTLP collector 和 SaaS 服务均未验收；W8/W10/W11 的相关证据是本机真实 SQLite、DPAPI、HTTP loopback 和真实 OS 子进程。
- W11 插件隔离测试显式设置 `ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX=0` 与 `ATTESTKERN_PLUGIN_WORKER_PERMISSION=1`，证明的是真实 Worker 进程隔离与崩溃恢复，**不证明 OS 级沙箱**。
- W9 真机冷启动/长会话性能目标未达成：安装版冒烟日志测到 `harness.ready` 4691ms、`ui.ready` 5691ms，高于仓库声明的 ≤3s 目标；只证明功能启动，不记性能通过。真实设备长会话性能未验证。
- GitHub Actions 远端 CI 未取得绿色执行收据；本文件只记录当前工作区本机命令，不替代远端 CI。
- macOS/Linux 未验证；24 小时浸泡按用户要求排除，短时 100 周期 soak 不等于长时浸泡。

## 2. 环境与源码基线

- 操作系统：Windows 10，版本 `10.0.19045.0`；当前为管理员/受限桌面自动化会话。
- 运行时：`C:\nvm4w\nodejs\node.exe`，Node `v24.22.1`，npm `11.19.1`。
- Git 基线：`f15838d`（`docs: record verified runtime fixes and remaining release gaps`）。本轮全部改动**未提交**，保留在工作树；未改动无关锁文件、依赖地址或 registry。
- 本轮新增/修改且通过最终静态检查的源码与测试在 §3；原有未提交修改（`desktop/README.md`、`desktop/scripts/Test.mts`、`desktop/src/main/main.ts`、`packages/contracts/src/EnvKeys.ts`、`desktop/src/main/app/DesktopUserData.ts`）被保留并纳入验证。
- 临时证据位于忽略目录 `.tmp/`（本地日志、JSON、截图；不入库）。大型临时安装目录和 `desktop/release/win-unpacked` 已移到工程外缓存 `D:\CodexData\.codex\project-temp-cache\attestkern-app\acceptance-r8-archive\`；签名的安装包本体保留在 `desktop/release/AttestKernel-Setup-0.6.0-alpha.5.exe`（ignored）。

## 3. 本轮代码修复与测试增量

| 范围 | 实际修改 | 原因与证据 |
| --- | --- | --- |
| 真实 Electron GUI | `desktop/src/main/main.ts` 移除全局 `app.enableSandbox()`，保留全部窗口 `webPreferences.sandbox: true`；`desktop/src/main/app/DesktopUserData.ts`、`packages/contracts/src/EnvKeys.ts`、`desktop/scripts/Test.mts`、`desktop/README.md` 增加显式 `ATTESTKERN_DESKTOP_USER_DATA` 隔离档案入口 | 当前 Windows 会话中 Electron 45.8.2 调用全局 `enableSandbox()` 后创建窗口即 `0xC0000005 / STATUS_BREAKPOINT`；移除后配合本环境 `--no-sandbox` 可真实启动。**正常无参数系统沙箱启动未在本会话单独证明**，不能把 `--no-sandbox` 当成生产默认。 |
| 打包态契约运行时 | `desktop/scripts/StageHarness.mts` 增加 `stageContractsRuntime()`，把共享契约源编译为 ESM `.js` + JSON 写入 stage 的 `node_modules/@attestkern/app-contracts`，只重写打包 manifest 的 exports；`desktop/scripts/VerifyPackage.mts` 增加打包态必须存在 `src/index.js`、不得存在 `src/index.ts` 的门禁；同时修安装包查找器接受 `AttestKernel-Setup-*` 与 `AttestKernel Setup *`（排除 `__uninstaller`） | 原安装版侧车启动报 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`（Node 禁止在 `node_modules` 内剥 TS）。开发工作区 `packages/contracts/src` 不变。已确认 stage 内 `index.js` 存在、`index.ts` 不存在。 |
| 打包态工作台静态根 | `src/apps/server/transport/StaticFiles.ts` 的 `root()` 优先 `<webDir>/dist/index.html`，其次 `<webDir>/index.html`，最后回落 `<webDir>/dist`；`tests/W7TransportPipeline.test.ts` 增加打包布局/开发布局真实 HTTP 用例 | 安装版把 Vite 产物铺在 `resources/harness/web/`，原逻辑总拼 `dist` 导致真实 `/` 404。W7 测试 4/4 通过。 |
| W8 恢复 | 新增 `tests/W8RecoveryLoopback.test.ts` 并加入 `config/verification/VitestIntegrationDelivery.config.ts` | 真实 SQLite + 真实 Windows DPAPI + 本机 loopback HTTP GitHub 模拟端点：远端 PR 已创建/合并但响应丢失，关闭重开存储与 DPAPI 后重试不重复创建 PR、不重复 merge，能对账并更新正文/确认合并；真实 loopback webhook 入口 + DPAPI + SQLite：签名事件激活返修意图后下游失败，重启恢复持久 intent 派发一次，同 deliveryId 重放返回 duplicate 不重复排队，不同内容返回 409。日志 `.tmp/accept-verify-integration-r8.log`。 |
| W10 可选 OTLP | 新增 `src/apps/server/services/observability/OtlpDiagnosticsExporter.ts`；`DiagnosticsCommand.ts` 增加异步 `runWithOtlp` 与 `--otlp-endpoint URL`，支持 `--out`，默认不联网；`CliDataCmds.ts` 接线；`src/apps/cli/KnownFlags.ts` 登记 `--otlp-endpoint`；新增 `tests/OtlpDiagnosticsExport.test.ts` 并加入 `VitestProcessBackend.config.ts` | 显式 endpoint 时 POST `<endpoint>/v1/logs` OTLP/HTTP JSON；拒绝非 HTTP(S)、凭据、查询串、fragment；限 payload/超时/禁重定向；错误不回显 collector 响应/凭据；发送前脱敏。`DiagnosticsReportBuilder` 的未配置默认 `observability.otlp` 仍为 `disabled`，不是常驻自动导出。测试 3/3 通过（真实 loopback collector）。 |
| W11 插件进程隔离 | 新增 `tests/W11PluginWorkerIsolation.test.ts` 并加入 `VitestProcessBackend.config.ts` | 未在宿主信任记录的已安装插件经真实子进程执行工具；断言工具在非宿主 PID；工具让 worker `process.exit(23)` 后宿主存活且调用失败；supervisor 重启后新调用使用新 PID；shutdown 后工具注销。测试 1/1 通过；边界见 §1 的 OS 沙箱说明。 |
| CLI 旗标纪律 | `src/apps/cli/KnownFlags.ts` 登记 `--otlp-endpoint` | 完整 Web 套件中的 `tests/CliFlagsDiscipline.test.ts` 抓到新增读取旗标未登记；修复后该文件 3/3 通过，且 OTLP 用例 3/3 通过。 |
| 测试环境隔离 | `web/test/BrowserSwitch.test.ts` 的 `runNarrowJudge` 先清除继承的 `ATTESTKERN_REQUIRE_BROWSER` / `ATTESTKERN_REQUIRE_NATIVE`，再应用显式 env | `verify:web` 层会设置这些开关，原自测的“开关关”子进程继承了开关而错误失败；修复后真实 Chrome 下该文件 4/4 通过。 |
| 真实仓库树差分失败定位 | 未改产品代码；把 `desktop/release/win-unpacked`、`dist.next` 等未跟踪构建产物移到工程外缓存 | `tests/FsResearchParity.test.ts` 真实仓树 depth=8 因 JS 扫描 5,000 节点预算被构建产物耗尽而截断，原生扫描继续到 `web/src` 产生差异。清理后该文件 5/5 通过；说明是验收工作区污染，不是文件树实现回归。 |

## 4. 最终分层执行结果

所有结果来自本机实际命令；日志为 `.tmp/` 下本地忽略文件。started/finished 退出码按实际记录。

| 入口 | 实际结果 | 事实边界 / 备注 |
| --- | --- | --- |
| `npm run verify:static` | 退出 0。模块图 975 文件 / 5122 imports / 25 域；kernel surface/check、release metadata（0 deferred lockfile actions）、docs（61 Markdown 相对链接）、六份 typecheck（backend/web/desktop/scripts/tests/contracts）、knip unused 全部 PASS | 日志 `.tmp/accept-verify-static-r8.log`（初次）；文档与两处修复后的最终重跑退出 0，docs 62 文件，日志 `.tmp/accept-verify-static-r8b.log`（见 §7）。 |
| `npm run verify:fast` | 退出 0。fast-backend 9 文件 25 条；fast-web 3 文件 20 条；fast-contracts 1 文件 8 条 | 日志 `.tmp/accept-verify-fast-r8.log`；修复后最终重跑退出 0，同为 25/20/8 条，日志 `.tmp/accept-verify-fast-r8b.log`。 |
| `npm run verify:integration` | 退出 0。integration-core 6 文件 24 条；integration-delivery 4 文件 32 条（含 W8 新 2 条）；contracts-generated PASS | 日志 `.tmp/accept-verify-integration-r8.log`。真实 SQLite/DPAPI/HTTP/Git 夹具，不是公网服务。 |
| `npm run verify:process` | 第一次在 `process-smoke` 前置 `npm run build` 报 EPERM 被阻塞；重跑退出 0。process-backend 8 文件 47 条（含 OTLP 3、W11 Worker 1）；process-smoke 真实 serve 冒烟全过；web-bundle-budget 全部阈值 PASS（entry raw 415.0 KB / gzip 125.3 KB；initial raw 2219.9 KB / gzip 655.5 KB；total raw 3014.7 KB / gzip 907.0 KB；largest gzip 319.1 KB）；process-desktop-logic 59 条全过 | 日志 `.tmp/accept-verify-process-r8b.log`。首次失败日志 `.tmp/accept-verify-process-r8.log`。`web-bundle-budget` 是真实构建后的 W9 预算门禁，不是启动性能。 |
| `npm run verify:upgrade` | 退出 0。seeded schema 1，upgraded schema 3，migrationsApplied 2；rollbackBackupVerified / restoredStateVerified / futureSchemaRejected / dryRunLeftDatabaseUntouched 均 true | 真实 SQLite 迁移与备份恢复；不是正式已安装旧版→新版发行升级。日志 `.tmp/accept-verify-upgrade-r8.log`。 |
| `npm run verify:soak` | 退出 0。soak-cycle 通过 100 周期（recoveredRunningOperations=100、persistedTerminalOperations=100、observedMaxSessions=32、foldedLabels=200）；`soak-long` 因未设置 `W12_SOAK` 明确跳过 | 24h 项不在本轮范围；日志 `.tmp/accept-verify-soak-r8.log`。 |
| `npm run verify:web` 层入口 | 3 次在层前置 `npm run build` 被 EPERM 阻塞（`.tmp/accept-verify-web-r8*.log`），未得到层绿色退出 | 不是测试失败；本机刚结束的 node 测试/目录换名存在短暂占用，后续手工 rename 验证可用。改用同层相同的 `web-suite` 命令并保留层环境变量直接执行（不经前置 build），见下两行。 |
| 直接执行 `web-suite`（第 1 次，修复前） | 退出 1。386 文件、1724 条：1720 通过、3 失败、1 跳过，耗时 1653.89s。失败：`tests/CliFlagsDiscipline.test.ts`（`--otlp-endpoint` 未登记）、`web/test/BrowserSwitch.test.ts` ④（继承层开关）、`tests/FsResearchParity.test.ts`（真实树被构建产物撑过 JS 5,000 节点预算） | 日志 `.tmp/accept-web-suite-direct-r8.log`。 |
| 修复后的定向复核 | 退出 0。4 文件 15 条通过：CliFlagsDiscipline 3、OtlpDiagnosticsExport 3、BrowserSwitch 4（真实 Chrome）、FsResearchParity 5 | 日志 `.tmp/accept-web-fix-targeted-r8b.log`；真实 Chrome/原生内核门禁均开启。 |
| 直接执行 `web-suite`（第 2 次，修复/清理后） | 退出 1。386 文件、1724 条：1720 通过、3 失败、1 跳过，耗时 2225.08s。3 条失败均为 `tests/W11VaultCredentialIntegration.test.ts` / `tests/W11ModelCredentialIntegration.test.ts` 的真实 DPAPI/Vault/OIDC 用例在 120s 超时；其余全部通过 | 日志 `.tmp/accept-web-suite-direct-r8b.log`。本轮同时 Chrome 用例耗时放大（如 ShellDensity 30s 对比前次 5.7s），说明同机重负载；同一批 W11 用例在第一次全量运行中已通过。 |
| W11 两文件单独复跑 | 退出 0。2 文件 13 条通过、1 条跳过，耗时 89.49s（含 W11 真实 DPAPI 11 条 + Real Vault 2 条） | 日志 `.tmp/accept-w11-standalone-r8.log`。跳过的 1 条是默认未启用的 CLI serve opt-in；设置 `ATTESTKERN_W11_CLI_SERVE=1` 的既有定向复跑 3/3 通过，日志 `.tmp/accept-w11-cli-serve-optin.log`。 |
| 真实 Chrome 定向回归 | 退出 0。`web/test/W9BundleBudget.test.ts` 5 条 + `web/test/E2eCdp.test.ts` 1 条 + `web/test/E2e.test.ts` 1 条 = 7 条通过（Chrome 真实进程；E2E 使用假后端） | 日志 `.tmp/accept-real-browser-r7.log`。 |
| 真实 `dist` serve + 真实 Chrome 探针 | 页面标题 `AttestKernel 工作台`、root 有子节点、Cookie 对脚本不可见（0）、scoped `collaboration.snapshot` 有快照、旧 `delivery.collaboration` 返回 `method_not_found`；产生 1264×709 截图 60,003 字节 | 隔离 workspace/profile 的临时探针，不等于完整可交互桌面或公网服务；日志 `.tmp/accept-live-browser-r7.log`，截图 `.tmp/accept-live-browser/live-ui.png`。 |

## 5. 桌面 GUI、签名安装包与升级/卸载实测

### 5.1 真实桌面 GUI

- 开发态隔离 GUI 冒烟：报告 `.tmp/gui-accept-isolated-20261225120133/smoke.json`（`pass=true`，8/8）；隔离档案由 `ATTESTKERN_DESKTOP_USER_DATA` 指定。启动参数包含本环境必需的 `--no-sandbox`。窗口级 `sandbox: true` 仍在主进程代码中，但本会话未证明正常系统沙箱无参数启动。
- 安装版 GUI 冒烟：对隔离安装目录的真实 `AttestKernel.exe` 运行，状态 0、`pass=true`、8/8；报告 `.tmp/installed-smoke-1798176782167/smoke.json`，日志 `.tmp/accept-installed-smoke-r7b.log`。观测项显示系统通知不可用、深链协议未注册（自动化会话权限/开发态），不据此声称通知或深链功能通过。
- 启动日志：`window.created` 35ms，`harness.ready` 4691ms，`ui.ready` 5691ms（`installed-smoke-1798176782167/profile/logs/main-*.log`）。未达到 W9 ≤3s 目标，不记性能通过。安装版启动时 `electron-updater` 报 `No published versions on GitHub`（真实更新通道缺失的证据；UI/侧车未因此退出）。

### 5.2 签名安装包与安装

- 产物：`desktop/release/AttestKernel-Setup-0.6.0-alpha.5.exe`，大小 `176245784` 字节，SHA256 `4999B5E6215E8C3D359C5DADB88325AB27B7CA8045C4BA6830F52A78A3742F4A`（r7 构建时刻；之后仅重跑了工作区构建，没有重新绑定这个包）。
- 签名：用临时自签测试 PFX（主题 `CN=AttestKernel Development, O=AttestKernel`）签四个 PE：主程序、侧车 node、原生 CLI、安装包；均含 RFC3161 时间戳，时间戳者 `DigiCert SHA256 RSA4096 Timestamp Responder 2026 1`。`Get-AuthenticodeSignature` 均为 `UnknownError`；`npm --prefix desktop run signing:check` 退出 1，列出 4 项“证书链不受信”。**这是内部测试签名链，不是正式发布签名，不能消除 SmartScreen/未知发布者。** 测试 PFX/证书在 `.tmp/accept-signing-r4` 原位置，已随临时目录移到工程外缓存，不含入版本库。
- 构建时刻 `npm --prefix desktop run verify:package`（r7）：退出 0（报告模式），载荷 513.5 MB / 15,616 文件，载荷与当前工作树一致（build `0.6.0-alpha.5`，内核 `vendor/attestkern-kernel-0.1.0-alpha.66.tgz`），签名 4 项为上述不受信警告；该次日志在 VerifyPackage 安装包查找器修复前显示 `installer=未生成`，而 VerifySignature 已列出安装包。之后工作树重新构建产生新的 Vite chunk 哈希，最后一次重跑 `verify:package` 退出 1，报告包内 `web/index.html`/assets 与当前工作树不一致（`.tmp/accept-verify-package-r8.log`）；这是构建与校验之间的时间差，**同时也意味着修好的 VerifyPackage 查找器尚未在新建包上取得最终绿色日志**。
- 版本对齐说明：r7 安装包构建于 13:29；之后为通过完整套件补的 `KnownFlags` 登记、`BrowserSwitch` 测试隔离及 `VerifyPackage` 安装包查找器修复未重新打包，因此当前源码与这个安装包在验收工具/登记表上不完全同一构建；本轮没有重新封装最终绿色包。
- 真实安装：隔离自定义目录，`AttestKernel-Setup-0.6.0-alpha.5.exe /S /D=<...\.tmp\install-r7-20261225132950\AttestKernel>`，使用短自定义 TEMP/TMP/TMPDIR 避免 NSIS 临时目录过长失败。结果退出 0，耗时 156402ms，15,697 文件、540,069,605 字节，主程序与 `Uninstall AttestKernel.exe` 均存在。日志 `.tmp/accept-install-r7.log`。该安装目录已在验证后移到工程外缓存归档。
- 已安装版 GUI 冒烟见 §5.1。**默认 `%LOCALAPPDATA%\Programs\AttestKernel` 路径、桌面/开始菜单快捷方式、安装向导交互页、高 DPI/IME 未在本轮完成。**

### 5.3 卸载与本地覆盖升级（未通过，如实记录）

- 卸载器试验 1：`Uninstall AttestKernel.exe /S`（短 TEMP）；退出 0，但 90 秒观察安装目录节点数始终 17,092、未删除；TEMP 留 `~nsuA.tmp`，外部保留标记文件未受影响。日志 `.tmp/accept-uninstall-r8.log`。
- 卸载器试验 2：`Uninstall AttestKernel.exe /S _?=<target>`；退出 0（21.1s），TEMP 为空，但 90 秒后目录仍 17,092 节点、未删除；外部保留标记未受影响。日志 `.tmp/accept-uninstall-r8b.log`。两次均不能记为卸载清理通过；不清楚是自动化会话/卸载器启动方式限制还是产品安装脚本问题，需要真实交互式安装会话复核，不据此直接修改产品。
- 本地旧构建覆盖升级：以旧 r4 安装目录（12:35 本地构建，`FileVersion 0.6.0-alpha.5`，早于打包运行时/静态根修复）为目标，运行 r7 安装包 `/S /D=<旧目录>`。安装器退出 0、197159ms、报告 15,695 文件/540,324,584 字节，但实测目录内 `AttestKernel.exe`、`resources/app.asar`、`app-update.yml`、`resources/harness/...` 仍是 12:29:46 旧文件；随后已安装 GUI 冒烟没有生成 `smoke.json`，侧车日志报旧契约 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`（`.tmp/accept-upgrade-local-r8.log`、`.tmp/accept-installed-smoke-upgraded-r8.log`）。这证明**本次本地覆盖尝试没有替换旧安装文件，不能记升级通过**；也不能冒充正式已发布 N-1→N 升级。

## 6. 仓库声明的其他验收项与外部条件

- [W12 分层验证](W12-LAYERED-VERIFICATION.md) 声明的本地 static/fast/integration/process/upgrade/soak 均已实际执行；24h soak 显式排除。`verify:layers`/兼容 `npm run verify` 未在本轮整体重跑；其组成步骤由上述分层覆盖，不能把分层通过写成 `npm run verify` 单命令通过。
- `npm --prefix desktop run typecheck` 由 static 的 desktop tsconfig 检查覆盖；`desktop` 逻辑 59 条由 process-desktop-logic 复跑通过（含 `DesktopUserDataDirectory` 新用例、SigningConfig/SignatureVerdictPolicy/打包裁剪/CSP/IPC/状态存储等）。
- 正式 `desktop-official` / `W12_DESKTOP_PACKAGE=1` 发布门禁未通过：签名硬门禁失败，且本环境无法提供可信发布证书、正式 N-1 制品与已发布更新通道。
- 直接运行 `npm run verify:web` 层因本机目录换名 EPERM 未拿到整层绿色退出；直接运行同配置 `web-suite` 的两次完整结果、修复后的定向复核与 W11 单独复跑见 §4。不能把定向通过替代整层绿色，也不能把两次套件中已定位的环境失败写成产品回归。
- 公网 GitHub 仓库/PR/webhook、真实外部模型提供商、真实 OIDC IdP、外部 Vault、外部 OTLP collector 和任何付费调用都没有在本轮验收；相关测试使用本机 loopback 模拟器/真实本地存储与 DPAPI，边界已在 §1/§3 标明。
- 远端 CI（GitHub Actions）没有在本机产生通过收据；`.github/workflows` 的静态编写不等于运行通过。

## 7. 收尾复核与变更状态

- 最终补跑的静态/定向结果见下；工作树改动全部保留、未提交、未推送。原有未提交文件与新增文件见 `git status --short`。
- 已清理：误生成在仓库根目录的 `probe.exe`（已删除）；临时调度任务 `AttestKernelInstallR6`、`AttestKernelInstallR6b`、`AttestKernelInstallR6c`（已注销）；`%LOCALAPPDATA%\Programs\AttestKernel\probe.txt`、`%LOCALAPPDATA%\CodexSchedProbe`、桌面 `codex-desktop-probe.txt`（已删除）；大型临时安装目录、`win-unpacked`、`dist.next` 与测试 PFX 移出工作区到上述工程外缓存。签名的安装包本体仍在 `desktop/release/`（ignored）。
- 收尾后（含文档与 `KnownFlags`/`BrowserSwitch` 修复）再次执行：`npm run verify:static` 退出 0（模块图 975 文件 / 5122 imports / 25 域、docs 62 个 Markdown 相对链接、六份 typecheck、knip unused 全 PASS，日志 `.tmp/accept-verify-static-r8b.log`）；`npm run verify:fast` 退出 0（fast-backend 9 文件 25 条、fast-web 3 文件 20 条、fast-contracts 1 文件 8 条，日志 `.tmp/accept-verify-fast-r8b.log`）。
- W11 独立两文件 13 通过 / 1 跳过（`.tmp/accept-w11-standalone-r8.log`）以及 4 个文件 15 条定向复核全部通过（CliFlagsDiscipline 3、OtlpDiagnosticsExport 3、FsResearchParity 5、BrowserSwitch 4；`.tmp/accept-web-fix-targeted-r8b.log`）发生在上述修复之后。integration、process、upgrade、soak 的大项在 `KnownFlags`/`BrowserSwitch`/文档修改之前运行，未在最后三处修改后重跑；这些修改不在对应运行路径，回执以其实际运行时间为准。

## 8. 证据索引（本地、ignored）

- 分层：`.tmp/accept-verify-static-r8.log`、`accept-verify-fast-r8.log`、`accept-verify-integration-r8.log`、`accept-verify-process-r8.log`、`accept-verify-process-r8b.log`、`accept-verify-upgrade-r8.log`、`accept-verify-soak-r8.log`、`accept-verify-web-r8*.log`、`accept-web-suite-direct-r8.log`、`accept-web-fix-targeted-r8b.log`、`accept-web-suite-direct-r8b.log`、`accept-w11-standalone-r8.log`、`accept-w11-cli-serve-optin.log`。
- 真实浏览器/桌面：`.tmp/accept-real-browser-r7.log`、`accept-live-browser-r7.log`、`accept-live-browser/live-ui.png`、`installed-smoke-1798176782167/smoke.json`、`gui-accept-isolated-20261225120133/smoke.json`、`accept-installed-smoke-r7b.log`。
- 打包/安装/卸载/覆盖：`.tmp/accept-pack-r7.log`、`accept-verify-package-r7.log`、`accept-signing-check-r7.log`、`accept-install-r7.log`、`accept-uninstall-r8.log`、`accept-uninstall-r8b.log`、`accept-upgrade-local-r8.log`、`accept-installed-smoke-upgraded-r8.log`（证书/大型目录在工程外缓存，不在版本库）。
- W8/W10/W11 新增定向：`.tmp/accept-verify-integration-r8.log`、`.tmp/accept-w11-plugin-worker.log`、`.tmp/accept-web-fix-targeted-r8b.log`、`.tmp/accept-w11-cli-serve-optin.log` 及对应测试文件。

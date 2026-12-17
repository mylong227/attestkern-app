# cli 应用层深度 Review — 2026-12-17

> 范围：`src/apps/cli`（60 文件 / 12343 行，全目录逐行精读，全仓最大模块）。
> 交叉验证：`enterprise/OidcClient.ts`（auth-state 落盘权限）、`server/transport/*`（绑定/令牌裁决）、`server/services/session/SessionFileScanner.ts`（坏行处理对照）、`ServerAuthGuard`（回环/非回环判定）。
> 基线：HEAD `2e5f486`，工作树除 `docs/reviews/` 外干净。
> 门禁：`npm run typecheck`（web/desktop/scripts/tests 四段）全通过。

## 结论

**未发现 P0 / P1 / P2 级缺陷。**

cli 是全仓体量最大、安全面最杂的模块（凭据保险库、OIDC、serve 绑定/令牌、端口接管、插件/资产包安装、会话导入）。逐行审查确认：安全参数一律枚举白名单 fail-closed、凭据不落日志/argv、令牌不回显 stdout、破坏性操作（接管/回滚/安装/导入）均有显式门禁或 fail-closed 边界，且大量历史事故以代码注释 + 判据双重固化。记录 1 个 Low 与 6 条 Info 级观察，均不产生错误数据或越权。

---

## 一、Low

### Low-1：`SessionCommand.describe()` 对单个损坏会话文件的 JSON.parse 未捕获
- **位置**：`SessionCommand.ts:172-180`，尤其 `:176`：
  ```ts
  const first = lines[0] === undefined ? undefined : (JSON.parse(lines[0]) as { sessionId?: string });
  ```
- **现象**：`session list` 逐个 `describe()` 每个 `.jsonl`，若某文件首行不是合法 JSON（半截写入 / 手工损坏），`JSON.parse` 抛错且无 try-catch，整个命令中断退出（经 Exec 顶层 catch 变为退出码 1），导致其余正常会话也列不出来。
- **对照**：`SessionFileScanner.ts:36-38` 对坏行有 `try/catch` 跳过处理；`AuditCommand` / `TraceCommand` 也都用可读错误收口。同模块内健壮性策略不统一。
- **影响**：只读诊断命令的可用性问题——单个坏文件拖垮整批列表；不出错数据、不越权、不写盘。
- **建议**：`describe()` 包 try-catch，坏文件打一行 "(无法解析: name)" 后继续；或复用 `SessionFileScanner` 的解析入口。
- **分级理由**：触发需本地存档损坏，且只影响 `session list` 一个冷门只读命令，故 Low 而非 P2。

---

## 二、Info（非缺陷）

1. **`CliArgs.reasoning` 注释与事实漂移**：`CliArgs.ts:110` 写"无 CLI 旗标"，但 `CliFlagTable.ts:174` 与 `CliValueFlags.ts:22` 均已登记 `--reasoning`。属注释滞后（功能实际齐全），不影响行为。
2. **`CliArgReader.value()` 不校验下一 token 是否为旗标**：`--flag --flag2` 会把 `--flag2` 当作值返回。全局 `ArgParser` 有未知旗标 fail-closed，子命令多为自解析，属既有宽松口径，未造成实际错误路径。
3. **`StorageFactory.createFor()` 未知 adapter 回落 memory**：与 `KvStoreFactory.createFor()` 的 fail-closed 抛错策略不统一；但 adapter 值在上游 `CliFlagTable.enumOf(STORAGE_ADAPTERS)` 已白名单校验，未知值到不了此分支。
4. **`EvolutionCommand.rollback()` 的 `--dir` 用 `resolve(workspace, --dir)` 可含 `..`**：逃逸工作区写盘，但这是用户显式提供的本地路径参数，属授权范围；台账写操作另有 `--yes` 门禁。
5. **`StoreCommand.vault get` 明文输出凭据到 stdout**：属 CLI 预期语义（用户主动取凭据），非日志/非错误体；`init --print` 与 `--dump-config` 均已打码。
6. **`ServePortConflict.takeOver()` SIGTERM 后不等待进程真正退出**：靠轮询 `/healthz` 判空闲（最多 6s）而非等 PID 退出，理论上存在 PID 存活但端口先释放的窄窗；fail-closed 仅在确认自己人 + 正整数 PID 时 kill，风险面极小。

---

## 三、纵深亮点（逐行确认的正确性设计）

### 入口与冷启动
- `Exec.ts` 两段加载（本地子命令走 `execLocal`、链顶走 `execCli`），`--version`/裸 `--help` 零重模块；`CrashGuard` 在 serve 路径让出信号所有权避免双收尾抢 exit；`isEntry` 判定防 import 副作用；main 浮动 Promise 顶层兜底。
- `ExecCli.run()` 三段分发（版本→链基委托→链顶→agent）；`--dump-config` 经 `SecretRedactor.redact` 打码（修复过 apiKey 明文泄漏历史）。

### 能力真实性 fail-closed（本模块最成体系的一条线）
- `assertExecPathSupported`：`--approval ask` / `--plugin-profile` / `--audit-*` 在单跑路径零消费者，一律当场拒绝，绝不静默全放行/空审计。
- `assertHeadlessSafe`：`-p` 下 `approval=ask`/`escalation=ask` 会永久挂起，显式拒绝。
- goal / workflow 子命令各自复刻 `approval=ask` 拒绝（因不经 `assertExecPathSupported`）。
- `CliBuildConfig.assertSandboxWired`：OS 级沙箱只裁决未接执行包装时拒绝启动。
- `--help` 早退：model probe / goal / workflow 历史 P1「求助却真跑」已修。

### 参数解析
- `ArgParser` 未知旗标 fail-closed + OSA 拼写建议（`FlagSuggestion` 首字符一致/并列不给Threshold，纯叶子模块避免撑大架构环）；`--` 终止符；`=` 形式仅对取值型旗标展开；resume/fork 缺 prompt 抛错。
- `CliEnums` 全部枚举 `satisfies` 联合类型（漂移即编译报错），安全档位禁裸强转；`numberOf` 统一拦 NaN（防 `NaN >= maxDepth` 恒 false 静默取消深度上限）。
- 三张旗标表（FLAG_TABLE / VALUE_FLAGS / KNOWN_EXTRA_FLAGS）职责分离、判据机械核对防漂移。

### 凭据与认证
- `CliCredentialBuild` / `VaultKeyDefaults`：默认用户级密钥文件 0600 自动生成，`ATTESTKERN_VAULT=0` 显式关闭；`--vault-hydrate` fail-closed（读不动即抛，不冒充"凭据不存在"），环境变量优先不覆盖；GCM 换密钥后明确报错而非返回错误明文。
- `CliAuthCmds`：OIDC `--state` 必带（修复 CSRF 缺省跳过）、PKCE、10 分钟 TTL、换码后立即删中间态、token 仅显前 6 后 4；`OidcClient.writeAuthState` 0600 + chmod（Windows 例外诚实注释）。
- `StoreCommand`：`--vault-backend` 显式枚举校验；`KvStoreFactory` 未知值抛错；close 在 finally。
- `InitCommand`：`--print` 打码（前 3 后 4）、DPAPI 按平台如实披露、只填空缺 / `--force` 才覆盖、（沿用 mock 时）当场点破生效适配器。
- `ModelRouterCredentials`：凭据/端点只在内存物化，apiKey 不写回配置文件。

### serve 信任边界
- `runHttpServe` 默认回环；非回环必须显式令牌 + TLS 反代声明（`ServerAuthGuard.assertBindSafe`）；回环自动生成临时令牌首屏换 HttpOnly cookie。
- `ServeAnnounce`：实例记录/就绪文件均不含令牌；非回环绝不把令牌回显 stdout（防 CI 日志泄漏）；桌面 `noUiUrl` 抑制令牌。
- `ServePortConflict`：仅健康体 `status=ok` + 正整数 PID 才判自己人；非 JSON/非健康体一律 foreign（不杀别人进程）；实例记录与健康体不一致时以健康体为准。
- `ServeWorkspace`：工作区三档优先级、来源显式打印、仅显式 `--workspace` 才登记本机固定项目（避免测试污染用户配置）；`loadServeConfig` 仅显式 `--config` 才交内核。
- `ServeShutdown` / `ServeControl` / `ServeReadyFile`：收尾先取消回合落盘再关监听；stdin 控制通道仅 `ATTESTKERN_CONTROL_STDIO=1` 启用、只认父进程管道；就绪文件原子写 0600 不含令牌。
- `CliIdentityDaemonCmds.daemon`：令牌不落实例记录，以生成值固定给 stdio:ignore 的子进程（避免 401），报实际绑定地址避免 localhost/::1 拒连。

### 崩溃护栏与诊断
- `CrashGuard`：rejection 窗口计数（默认 5/60s）升级致命、uncaughtException fail-closed、信号 130/143、收尾有界 3s 且抛错不阻塞；平台诚实边界（Windows SIGTERM 不触发监听器）。
- `DoctorRunner`：纯 node 内置；沙箱"实现存在 ≠ 本机真能跑"能力表；隔离强度 L2/L3 自述不虚报；注入自检 recall/FP 实测；退出码可判定（有问题即 1）。

### 命令协作者（只读/写分离）
- `CapabilityCommand` / `EvolutionCommand` status/list/metadata 结构性只读（只持只读回调）；install / cycle / rollback 需 `--yes`，签名严格档 / 台账验签 fail-closed。
- `SessionTransfer`：导入永远生成新 sessionId、降级投影如实上报 skipped、无法映射时 fail-closed 不造空会话、seq 归零重排。
- `BundleCommand`：H1 评级三条腿真跑、评级即门禁（C⇒退出码1）；沙箱腿最小权限预期拒绝如实标注 minimalAuthority；私有源 Team 档闸门在入口、严格档默认拒无签名包。
- `CliSkillFlags`：签名技能包强制可信公钥锚（未配置 fail-closed）；同名旗标优先合并避免注册表重名冲突。
- `CliNativeCmds` / `SdkCommand` / `TraceCommand` / `AuditCommand` / `GcCommand` / `LicenseCommand` / `PluginCommand` / `ProfileCommand`：参数取值校验、read-only 纪律、危险权限标注、降级不误报等均到位。

---

## 四、验证与边界

- 60 文件全部逐行读完（12343 行），无跳读；跨文件交叉验证 4 处（OIDC 落盘权限 / 绑定令牌裁决 / 坏行处理对照 / 引擎注释事实）。
- 与 server 核心层的职责边界清晰：cli 只做参数解析、配置装配、组合根构造与子命令分发；真正的鉴权裁决、账本写入、安全边界在 `server/transport` 与各 services，本轮与模块 4（SERVER-CORE）结论一致、无重复缺陷。
- 未改动任何源码；`docs/reviews/` 为本轮唯一新增。

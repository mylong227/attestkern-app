# Review 发现项修复报告 — 2026-12-17

- 修复对象：`D:\deepseek\attestkern-app`（基线 HEAD `2e5f486`）
- 触发：用户「现在把发现的问题全部进行修复掉」
- 口径：逐模块 review 的全部发现项逐条定性——**真实缺陷必修、报告明确建议且低风险的加固落地、被判定为非缺陷/预期语义/设计取舍的逐项说明理由保持不动**（盲目改这些反而破坏功能或引入风险）。
- 验证：`npm run typecheck` 五段、`npm run contracts:check`、相关 vitest 全部通过；新增 2 个回归测试。

---

## 一、已修复（真实缺陷 + 安全加固）

### 1.1 Low 缺陷（2/2 已修）

| ID | 缺陷 | 修复落点 | 修复方式 |
|---|---|---|---|
| L1 | `ImpactService.project()` 缓存键在正常路径(git 根)与降级路径(`resolve(workspace)`)不一致，workspace 为 git 子目录 + 仓库临时失效时降级读缓存 miss | `ImpactService.ts` | 新增 `workspaceRootKeys: Map<workspaceKey, rootKey>`：正常路径写入映射，catch 分支先经映射反查 git 根 key 再查 `projects`，`close()` 一并清理 |
| L2 | `SessionCommand.describe()` 对损坏会话首行 `JSON.parse` 未捕获，单个坏文件拖垮整个 `session list` | `SessionCommand.ts` | try-catch 包住解析，坏文件退回文件名并标注 `(首行无法解析)`，与 `SessionFileScanner` 坏行跳过策略对齐 |

**回归测试**：
- `tests/ImpactAnalyzer.test.ts` 新增 `service degrades to cached project when workspace is a git subdirectory and repository becomes unavailable`：子目录 workspace 建立缓存 → 移走 `.git` 使 `root()` 抛错 → 验证 `list()` 仍从缓存列出报告（修复前必然 miss 抛错）。
- `tests/SessionCommandList.test.ts` 新增：同目录放 1 坏 1 好两个 `.jsonl`，捕获 stdout 验证 `run(['list'])` 退出码 0、好会话被列出、坏文件带可读标注。

### 1.2 报告明确建议的一致性/原子性加固（3/3 已修）

| ID | 观察 | 修复落点 | 修复方式 |
|---|---|---|---|
| Info | `ProofService.exportOf()` 一次导出两次 `loadTurn`（`buildOf` 内一次、自身一次），并发回合改写会导致证书与 bundle 不同源 | `ProofService.ts` | 抽出 `assembleOf(threadId, turnIndex, loaded)`，`buildOf` 与 `exportOf` 共享同一次 `loadTurn` 快照，彻底消除双加载窗口 |
| Info | `ProofSignerService` 损坏密钥重建分支直接 `writeFileSync` 写目标，崩溃留半截 PEM | `ProofSignerService.ts` | 抽出 `writeKeyAtomically()`（临时文件 + fsync + rename，pid+时间戳后缀防多进程撞名），首次生成与损坏重建共用同一原子写路径 |
| Info | `FleetRegistry.attachPatchBytes` 只做词法白名单 + 拒 `..`，未 realpath 校验，与 `FleetPatchReader` 策略不统一 | `FleetRegistry.ts` | 复用与 `FleetPatchReader` 相同的 realpath 守卫：解析真实路径后确认仍在 patch 目录内，防符号链接逃逸 |

### 1.3 低风险安全/健壮性改善（2/2 已做）

| ID | 观察 | 修复落点 | 修复方式 |
|---|---|---|---|
| Info | `WorkspaceChanges.gitFilePatch` 未复用 `RepoPathGuard`，且 `fileParam` 拼进补丁头 `+++ ${path}` 可注入换行 | `WorkspaceChanges.ts` | 入口经 `RepoPathGuard.resolve()` 校验（拒空串/绝对/盘符/`..`/控制字符），规范化后的 `path` 用于 git 参数、文件读取与补丁头文本 |
| Info | `FsExplorer.sanitizeFolderName` 未拦 Windows 保留设备名（`CON`/`NUL`/`COM1`…） | `FsExplorer.ts` | 取点号前主名大写后按保留名正则提前拒绝，返回空串由调用方统一抛错，避免依赖平台相关的 mkdir 报错 |

### 1.4 纯格式/注释残留（6/6 已清）

| 位置 | 清理内容 |
|---|---|
| `SessionArchive.ts` | 删除 `runningChecker` 上方孤立 JSDoc（`/**` + `}` + 空 `/**` 吞进同一注释块） |
| `WebLiveView.ts` | 修正 2 处 JSDoc 缩进异常（`@beta` 行少一空格、空注释行带尾随空格） |
| `ContextStudioService.ts` / `ContextStudioSnapshot.ts` | 「v1 恒无数据 / scratchpad 未接线 / 恒 false」注释滞后于 `ServerServices.ts:437` 已注入 scratchpad 的事实，改为「如实反映是否注入」 |
| `CliArgs.ts` | `reasoning` 注释「无 CLI 旗标」滞后，改为三路来源（`--reasoning` 旗标 + 配置文件 + 环境变量） |
| `SessionCommand.ts` | 顺带清掉 `describe()` 注释里的孤立空格行 |

---

## 二、保持不动（逐项说明理由）

以下项在 review 中均被明确判定为**非缺陷 / 预期语义 / 设计取舍 / 需运行时取证**，修改会破坏既有行为或引入风险，故不改动：

| 项 | 来源报告 | 不动理由 |
|---|---|---|
| `ApprovalTierCatalog.of` 未知档 fail-soft 回退默认 | server 核心 Info-3 | 这是 UI 展示目录、非实际权限裁决点（裁决在 `AgentRuntimeHost.effectiveApproval`）；改 fail-closed 会让脏配置导致整个权限区空白，反而更差。注释已诚实标注。 |
| 端口分配 TOCTOU（`DeliveryEnvironmentManager.allocatePort`） | delivery Info | 本地回环任务端口，prepare 失败有报错兜底；TOCTOU 无法在用户态彻底消除。 |
| `TaskContractEnforcer` 依赖 `process.cwd()` | delivery Info | path 与 entry 同基准解析、`relative` 比较一致，`..` 已 fail-closed，逻辑正确。 |
| `AgentRuntimeHost.invalidateGraph()` 未 dispose 图运行时 | server 核心 Info-2 | 运行时归属 vendored 内核，需运行时取证确认内核是否自行回收 worker/timer；不据此判缺陷，更不盲改生命周期。 |
| sqlite 快照先拷主库再拷 `-wal` | impact Info-2 | 只读分析的可接受近似，失败收敛为 corrupt + 告警；改拷贝顺序不消除瞬时写入窗口。 |
| `ImpactReportStore.hashOf` 依赖 `JSON.stringify` 键序 | impact Info-1 | 当前 `validate` 原样返回解析对象、生成与校验同源；若改为稳定序列化会**使全部历史报告哈希校验失败**，风险远大于收益。仅保留预防性提示。 |
| `CliArgReader.value()` 不校验下一 token 是否旗标 | cli Info-2 | 既有宽松口径，众多子命令依赖子命令自解析；改动有广泛行为兼容风险。 |
| `StorageFactory` 未知 adapter 回落 memory | cli Info-3 | 上游 `CliFlagTable.enumOf` 白名单已挡未知值，回落分支到不了；无实际缺陷。 |
| `EvolutionCommand.rollback --dir` 可含 `..` | cli Info-4 | 用户显式提供的本地路径参数，属授权范围；台账写另有 `--yes` 门禁。 |
| `vault get` 明文输出凭据 | cli Info-5 | CLI 预期语义（用户主动取凭据），非日志/非错误体；`init --print`/`--dump-config` 已打码。 |
| `ServePortConflict.takeOver` SIGTERM 后轮询判空闲 | cli Info-6 | fail-closed 仅对确认自己人 + 正整数 PID kill，风险面极小；改等 PID 退出有挂起风险。 |
| 权限看门狗频率不一致（200ms vs 指数退避） | collaboration Info | 执行期为快速撤权用固定 200ms 可能有意为之，统一会削弱撤权实时性；保留待评估。 |
| `refreshedAt` Map 无界 | collaboration Info | 键为 order id（有界），archive 后不再 refresh，可忽略。 |
| `CollaborationCharge.ts` 无运行时转发层 | collaboration Info | 契约层文件但无任何代码从该路径 import，typecheck 通过；补转发层属冗余。 |
| `ContextStudioService.snapshotOf` 空 threadId 仍调 `usage` | session/context Info-3 | `empty()` 签名需要 `report`，usage 内部已短路无 IO；改成短路需构造等价空 report，增加出错面。 |

---

## 三、验证收据

| 门禁 | 结果 |
|---|---|
| `npm run typecheck`（backend/web/desktop/scripts/tests 五段） | ✅ 全通过（0 error） |
| `npm run contracts:check` | ✅ OK — 143 方法入参映射 / 12 枚举引用一致 |
| `npx vitest run tests/ImpactAnalyzer.test.ts tests/ControlProof.test.ts tests/ControlFleetControl.test.ts tests/FleetWiring.test.ts tests/ImpactDependency.test.ts` | ✅ 5 文件 / 39 测试通过 |
| `npx vitest run tests/SessionCommandList.test.ts`（新增） | ✅ 1 测试通过 |
| `npx vitest run tests/ImpactAnalyzer.test.ts -t "degrades to cached project…"`（新增回归） | ✅ 1 测试通过 |

改动文件：12 个源码 + 2 个测试（`ImpactAnalyzer.test.ts` 追加、`SessionCommandList.test.ts` 新增）。未改动任何契约层文件。

---

*本报告为逐模块深度 review 的修复收尾。前序报告见 `docs/reviews/*-DEEP-REVIEW-2026-12-17.md`。*

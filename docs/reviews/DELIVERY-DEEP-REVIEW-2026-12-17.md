# Delivery 执行域专项深度 Review

- 日期：2026-12-17
- 范围：`src/apps/server/services/delivery/` 全域
- 方法：逐行精读，25 文件 / 2047 行，全部覆盖
- 定位：collaboration 的执行底座（单仓交付引擎）

---

## 一、覆盖清单（25 文件）

`DeliveryProject`(242) · `DeliveryRepository`(179) · `TaskExecutionService`(177) · `IntegrationService`(152) · `DeliveryStoredState`(143) · `DeliveryProcess`(125) · `TaskContractEnforcer`(121) · `TaskOrchestrator`(120) · `DeliveryGit`(96) · `DeliveryService`(90) · `DeliveryInput`(74) · `DeliveryPlanService`(66) · `TaskWorkspaceManager`(65) · `DeliveryEnvironmentManager`(57) · `DeliveryOrderState`(57) · `DeliveryEnvironmentInspector`(45) · `TaskReviewService`(44) · `VerificationService`(44) · `DeliveryUsageCollector`(27) · `DeliveryCapacity`(26) · `DeliveryModel`(26) · `DeliveryAttentionBuilder`(24) · `DeliveryTargetGuard`(24) · `DeliveryToolEnvironment`(12) · `DeliveryRuntimeFactory`(11)

---

## 二、总体结论

**未发现 P0 / P1 / P2 级缺陷。** 与 collaboration 域同级，是全仓工程质量最高的域之一。持久化原子性、进程隔离、Git 身份校验、状态机不变量都做了 fail-closed 设计。

---

## 三、发现分级

| 级别 | 项 | 位置 | 结论 |
|---|---|---|---|
| — | `TaskOrchestrator.run()` finally 无条件置 `needsAttention` | `TaskOrchestrator.ts:116-118` | **非缺陷**。单仓交付执行成功后需人工触发 `integrate()` 生成候选（`awaitingAcceptance`）；执行阶段结束本身不是可验收态。collaboration 走自己的 `run()` 路径，不经过此 finally。 |
| Info | 端口分配 TOCTOU | `DeliveryEnvironmentManager.ts:284-294` | TCP 探针分配后 `server.close()` 再返回，端口可能被外部进程抢占；`ports` Set 仅防进程内重复。为本地回环任务端口，且 prepare 失败会报错兜底，影响有限。 |
| Info | 路径裁决依赖 `process.cwd()` | `TaskContractEnforcer.ts:113-120` | `resolve(path)` / `resolve(entry)` 用同一 cwd 解析，`relative` 比较一致，穿越 `..` 已 fail-closed 拒绝。逻辑正确，仅记录。 |

---

## 四、逐行确认的设计亮点

### 持久化（`DeliveryRepository` / `DeliveryStoredState`）
- `commit()`：写临时文件 → `fsyncSync` → 复制 `.bak` → 原子 `rename`，state 与 sequence 一起提交。
- `read()` 主文件损坏时，仅当上一版 `.bak` 可解析才回退，并把坏文件隔离为 `.corrupt-<ts>` 留证；无可用备份则 fail-closed 抛错，绝不覆盖原字节。
- 文件租约 `FileLock`（30s lease / 5s 心跳续租），单写者跨进程互斥；租约丢失触发 `onCompromise` 回调（collaboration 层据此拒绝后续写）。
- `DeliveryStoredState.parse()` 把持久化数据当不可信边界：唯一 ID、状态枚举、哈希格式、计划版本单调、依赖环、环境绝对路径、端口范围等全量校验，损坏即拒。

### Git（`DeliveryGit`）
- `.env*` 整族排除（`**/.env`、`**/.env.*`），模板文件（`.env.example` 等）单独 `git add --force` 重加，防密钥进候选提交/评审 patch/push。
- 每次 revision 用随机临时 index（`GIT_INDEX_FILE`），并在 finally 清理 index 与 lock；清理继承的 `GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE`/`GIT_COMMON_DIR`/`GIT_NAMESPACE` 环境。
- `seal()` 分支归属校验 + `updateRef(ref, commit, parent)` 乐观锁 + 提交前后 revision 复核，防并发切换分支/新改动。
- `serialized()` 用 Promise 队列串行化跨工作树操作。

### 进程与验证（`DeliveryProcess` / `VerificationService` / `EnvironmentInspector`）
- 子进程环境白名单：仅传工具链必需变量，剥离全部 `ATTESTKERN_*`、API key、云凭据（防 postinstall 恶意依赖外传宿主凭据）。
- 进程树 kill（`taskkill /T /F` / `process.kill(-pid, SIGKILL)`）、2MB 输出上限、超时、输出脱敏、StringDecoder 防多字节截断。
- 检查证据绑定精确 revision，检查后站点代码变化即标 `stale`；前置失败后续标 `notRun`。
- 验证/环境输出落 0600 权限日志，评审 patch 二次脱敏 + 100k 上限。

### 状态机与编排（`DeliveryOrderState` / `TaskOrchestrator` / `TaskExecutionService`）
- `invalidate()` 沿依赖图传递中断 + 标记证据 stale + 归档候选；`inputsMatch`/`verified` 保证上游 artifact 与证据 revision 闭环。
- 执行幂等：输入匹配 + 状态 ready + revision 一致时跳过重跑。
- 依赖 artifact 在 capacity 内 merge，`keepOnFailure` 决定失败工作树去留。
- `DeliveryCapacity` 信号量：abort 的等待者不占槽，释放时唤醒全部等待者。

### 契约强制（`TaskContractEnforcer`）
- 路径约束「禁后允」（forbidden 优先于 allowed），集成期逐产物预检 + 合并后整体复核（防后并产物改写先并路径）。
- 预算四维（steps/toolCalls/outputTokens/墙钟）按回报裁决；契约缺省不收紧。

---

## 五、与 collaboration 域的边界

- `DeliveryService` 是两域共同入口：`project()` 管单仓交付，`collaboration()` / `scopedProject()` 管协作交付，共享 `validationCapacity`(1) 与 `capacity`(3)。
- collaboration 复用 `DeliveryGit`/`VerificationService`/`DeliveryProcess`/`DeliveryProject` 等底座能力，但执行编排走自己的 `CollaborationExecution.run()`，不经过 `TaskOrchestrator`。

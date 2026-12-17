# impact 子域深度 Review — 2026-12-17

> 范围：`src/apps/server/services/impact`（19 文件 / 1764 行，全子域逐行精读）。
> 交叉验证：`delivery/DeliveryGit.ts`（`root()` / `run()`）、`core/ServerServices.ts`（装配）。
> 基线：HEAD `2e5f486`，工作树除 `docs/reviews/` 外干净。
> 说明：本子域在全仓基线 review 中已识别 1 个 Low（`ImpactService` 缓存键），本轮复核确认仍在并补齐精确触发条件。至此 server services 全部 8 个子域（collaboration / delivery / host / 核心顶层 / session / context / decision / proof / fleet / impact）均已完成逐模块报告。

## 结论

**未发现 P0 / P1 / P2 级缺陷。**

impact 是本次 pull 新增的「交付影响分析台」（REQ-20261216-001），设计定位是**只读、可复核、有界**的分析器：只读 Git 差异（不写 index / 不 checkout）、只读交付订单与协作账本（复制快照 / 严格解析，不触发 recover）、报告不可变（wx 独占 + contentHash + 幂等索引）。整体实现质量与前序高价值模块同级。复核确认 1 个 Low（缓存键不一致，触发条件极窄）与 2 条 Info 级观察。

---

## 一、Low（复核确认仍在）

### Low-1：`ImpactService.project()` 缓存键在正常路径与降级路径不一致
- **位置**：`ImpactService.ts:98`（catch 分支）vs `:102/:122`（正常路径）。
- **现象**：
  ```ts
  try {
    root = await this.reader.root(workspace, undefined);   // 返回 git --show-toplevel
  } catch (error) {
    if (!allowMissingRepository) throw error;
    const cached = this.projects.get(this.keyOf(resolve(workspace)));  // ← 用 workspace 查
    if (cached !== undefined) return cached;
    throw error;
  }
  const key = this.keyOf(root);                            // ← 用 git root 存
  const existing = this.projects.get(key);
  ```
- **交叉验证**：`DeliveryGit.root()` = `realpathSync.native(git rev-parse --show-toplevel)`，即 git 仓库顶层；`resolve(workspace)` 是配置的工作区根。二者仅在「workspace 恰好是 git 顶层」时相等。
- **触发条件（双条件同时成立）**：① workspace 是 git 仓库的**子目录**（非顶层）；② `git rev-parse` 临时失败（仓库目录被移动 / .git 临时不可用 / git 进程异常）。
- **影响**：catch 分支用子目录 key 查缓存必然 miss，于是把本来可复用的缓存 ProjectEntry 丢弃、抛出错误。`get/list/dismiss`（`allowMissingRepository=true`）在仓库瞬时失效时本应能靠缓存继续服务，此路径会失败；`analyze`（`=false`）本就直接抛错，不受影响。
- **分级理由**：只影响"仓库临时不可用 + workspace 为子目录"这一窄窗口下的**可用性**（降级读缓存失败），不产生错误数据、不越权、不丢数据；修复只需把 `resolve(workspace)` 换成一次 `this.projects` 按 root 的查找或维护 `workspace→root` 映射。保持 Low。

---

## 二、只读边界与依赖源防御（重点核查，全部通过）

### ImpactGitReader.ts（142 行）
- **只读三件套**：只跑 `rev-parse` / `diff --name-status --find-renames -z` / `status --porcelain`；注入 `GIT_OPTIONAL_LOCKS=0` 防 `status` 回写 `.git/index`；不 checkout / commit / 写 index。
- **ref 白名单**：`commit()` 只接受 `HEAD` 或 `^[a-f0-9]{40,64}$`，再用 `git cat-file -t` 确认对象类型确为 commit（`assertCommit`），拒绝用分支名 / tag / 任意参数注入。
- **`-z` + `parseNameStatus`**：NUL 分隔保留原样路径（非 ASCII 不转义），严格校验 status token `^[A-Z][0-9]*$`，rename/copy 双路径解析；格式不符抛错而非静默。
- `isCommitInRange` 用 `merge-base --is-ancestor` 双向判定，哈希格式校验 + cat-file 类型检查 + 异常吞为 false。

### ImpactDeliveryReader.ts（53 行）
- 按交付中心目录键（repoRoot 的 sha256 前 24 hex）直接读 `orders.json`，**不构造 DeliveryRepository**（避免 recover / 写盘 / 加锁）；`DeliveryStoredState.parse` 严格解析，缺失→`missing`、损坏→`corrupt`。
- `findInOtherProject` 只读扫描其它项目账本做跨项目绑定校验，其他项目账本损坏不阻断当前判定。

### ImpactCollaborationReader.ts（80 行）
- **临时副本快照**：把 `collaboration.sqlite`（及 `-wal`）复制到 `mkdtemp` 临时目录后 `readOnly:true` 打开——不在源目录创建 `-wal/-shm`、不获取写锁、不触发 `recover()`；`finally` 里 close + `rmSync(recursive)` 清理，且清理失败不覆盖分析结果。
- 用 `CollaborationStateValidator.validate` 校验账本结构，按 projectId 过滤仓库/订单；任何异常收敛为 `corrupt`。
- 这是三子域里最讲究"只读不干扰生产数据"的一处，与协作模块的 SQLite 事实源边界处理一致。

---

## 三、报告不可变存储（ImpactReportStore，334 行）★核心

- **wx 独占 + fsync**：`openSync(file, 'wx')` 不可覆盖，`writeFileSync` 后 `fsyncSync`；`EEXIST` 明确报"已存在不可覆盖"。
- **contentHash 同源**：`hashOf` 排除 `contentHash` 字段后 `JSON.stringify(rest)`；写入时 `complete = {...report, contentHash: hashOf(report)}`；`load()` 时 `validate` 直接 `return value as ImpactReport`（保留 JSON.parse 的键顺序），再 `hashOf(report) === report.contentHash` 比对——生成与校验使用同一序列化顺序，无键序漂移风险。
- **幂等索引 + 回滚**：`requests.jsonl` 记 `requestId/semanticKey → impactId`，与报告写入同一临界区；索引写失败时 `unlinkSync` 回滚刚写的报告（回滚失败则保留，让"索引缺失"暴露不一致而非覆盖）。
- **语义去重**：`semanticKey = repo+base+head+orderId+planVersion+policyVersion`，先按 requestId 再去重，绑定不一致（`orderId/planVersion` 不符）时 fail-closed 抛错。
- **跨项目隔离**：`indexedReport` 对读目录遍历，旧目录中其他仓库不占用本仓库请求标识；非本目录的 repo 不匹配直接抛"索引不一致"。
- **`serialized()` 有界异步等待**：`tryAcquire()` 循环 + 25–50ms 随机退避，`LOCK_WAIT_MS` 超时显式报"正被另一进程占用"，不静默重试写盘、不阻塞事件循环；`finally` 必 release + `lock.assertHeld()` fencing。
- **损坏处理**：`load()` 校验 id 正则 `^imp_[a-f0-9-]{36}$`、schema、全字段词表（`ImpactReportValidator`）、哈希一致性；损坏文件保留原字节——`get` fail-closed 抛错，`list` 跳过并回 `corruptReport` 告警。
- **豁免幂等**：`dismiss` 同报告同 finding 重复返回既有记录；append 式 `dismissals.jsonl`（0600）；读取时按 `reportId + reportHash` 过滤，报告变更后旧豁免自动失效。

---

## 四、分析编排与规则（全部只读、有界、诚实）

### ImpactAnalyzer.ts（142 行）
- 变更文件数 > `MAX_CHANGED_FILES`、受影响对象 > `MAX_AFFECTED` 均显式抛错（有界）；依赖源缺失/损坏不阻断基础分析，只记 `missingDelivery/corruptDelivery/missingCollaboration/corruptCollaboration` 告警。
- `contentHash` 在最后统一计算（`withHash` 先置空再 `hashOf`），不可变报告。
- `nonAncestor` 时 status 降为 `partial`（不冒充 complete）。

### ImpactCollaborationMatcher.ts（109 行）
- **拓扑排序传播**：`affectedPaths` 用 `pending` 集合逐轮取"所有依赖已处理"的任务，避免订单中任务排列与依赖顺序不一致导致的漏传播；无 ready 时 `break`（防环死锁），每条路径 `slice(0,20)` 有界。
- 只沿 active 仓库 + active 依赖边传播，`missingRepository` 单独标记（未注册 ≠ 无依赖）。

### ImpactDeliveryMatcher.ts（105 行）
- 按 commit 去重查询（同一分析内 `checked` Map 缓存 Promise），outputs 命中不再做范围判定（按需回退）；`seen` 集按 `orderId:taskId` 去重。

### ImpactClassifier / ImpactFindings / ImpactPathOverlap / ImpactInput 等
- 分类：契约 → API → 桌面 → Web → 服务端 → 测试 → 文档 → 配置 → 其它，先具体后兜底；敏感路径正则只判布尔不读内容。
- 发现项 id 用 FNV-1a 稳定短哈希（`ImpactStableHash`，注明"不用于安全校验"）；风险 high 单调最高。`ImpactInput` 统一校验（文本非空/长度/NUL、ref 哈希白名单、整数区间）。
- `ImpactService.guarded()` 统一经内核 `SecretRedactor.redactText()` 处理对外错误，凭据/URL 口令不进错误正文。

---

## 五、观察项汇总

- **Low-1**：`ImpactService.ts:98` 缓存键 `resolve(workspace)` vs 正常路径 `git root`，双条件窄窗口下降级读缓存失败（详见第一节）。
- **Info-1**：`ImpactReportStore.hashOf` 依赖 `JSON.stringify` 键顺序，当前因 `validate` 原样返回解析对象而同源；若未来有人在 `validate` 中重建对象（改变键序），会导致所有历史报告哈希校验失败。属脆弱耦合的预防性提示，非当前缺陷。
- **Info-2**：`ImpactCollaborationReader` 复制 sqlite 时先拷主库再拷 `-wal`，若拷贝瞬间有写入提交，可能出现"主库与 WAL 不同步"的瞬时快照；作为只读分析的可接受近似（失败收敛 corrupt + 告警），非缺陷。

## 六、门禁

- 本模块为纯 review，未改动任何源码；HEAD `2e5f486` 下 `npm run typecheck` 此前已全通过，无需重跑。

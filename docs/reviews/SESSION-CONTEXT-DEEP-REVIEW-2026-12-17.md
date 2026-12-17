# Session / Context 子域深度 Review — 2026-12-17

> 范围：`src/apps/server/services/session`（13 文件 / 2341 行）、`src/apps/server/services/context`（4 文件 / 676 行）。
> 本次为逐行精读 + 装配路径交叉验证（非模式扫描）；共读 17 文件 / 3017 行。
> 交叉验证文件：`core/ServerServices.ts`（装配）、`modules/ContextStudioModule.ts`（RPC 边界）、`services/ContextUsageService.ts`（同源读）、`services/session/SessionEventsCache.ts`（失效点）。
> 基线：HEAD `2e5f486`，工作树除 `docs/reviews/` 外干净。

## 结论

**未发现 P0 / P1 / P2 级缺陷。**

session 子域是全仓"文件级状态改写"最密集的区域（归档 / 回退 / 检查点 / 侧车 / 分区），本轮重点核查三类高风险路径：① 事件流改写与读档缓存的一致性；② 跨进程并发写的 fencing / 乐观并发；③ 会话 id / workspace 边界。三条全部闭合。context 子域把"压缩是否真写回事实源"和"策略读模型是否诚实"作为核心，实现与注释口径一致。记录 1 个 Info（格式残留）与几条 Info 级口径观察，均不影响功能。

---

## 一、session 子域（13 文件）

### SessionArchive.ts（705 行）— 会话列表 / 归档 / 改名 / 置顶 / 删除 / 分叉
- **会话 id 白名单**：`/^[A-Za-z0-9_-]{1,128}$/`，从源头拒绝路径穿越式 id（delete / archive / rename 全部先过闸）。
- **工作区过滤**用 `WorkspaceIdentity.same()` 归一路径比较：同一项目的不同拼写（`D:\x` / `d:/x/`）不会被误判为两个项目，也不会误归类。
- **运行态感知**：`setRunningChecker` 注入 `isSessionRunning()`，删除运行中的会话直接拒绝，避免截断活动事件流造成写盘互相覆盖。
- **分叉**：`appendFileSync(dest, '\n' + meta)` 追加式写入，不重写原档；新 id 重新生成。
- **用量聚合 / 排序**：读写只针对侧车与摘要，不整档回放（性能边界清晰）。
- **Info（格式残留，非缺陷）**：约 474–478 行 `runningChecker` 字段上方存在孤立 JSDoc：
  ```ts
  /**
  }

  /**
   * 判断某会话是否正在运行……
   */
  ```
  第一个 `/**` 未闭合，中间的 `}` 和第二个 `/**` 实际都落在同一注释块内，真正的字段注释被吞入前块。`typecheck` 不受影响、运行行为正确，属注释格式残留，建议后续清理。

### SessionSidecars.ts（281 行）— 标题 / 归档 / 置顶 / 排序侧车
- **原子写**：临时文件 → `fsyncSync` → `renameSync`，杜绝半条 JSON 落盘。
- **跨进程并发**：`FileLock.tryAcquire()` 抢锁；抢不到走 `rev` 乐观并发重试（读最新 rev → 合并 → 再抢），不是简单失败。
- **fencing**：持锁后 `lock.assertHeld()` 再写，防止租约过期后旧持有者仍写入。
- 写失败抛错（用户操作必须可见，不静默吞）。

### SessionScanCache.ts（231 行）— 文件戳缓存 + 旁路摘要
- 按 threadId 缓存解析结果，文件戳未变直接复用；
- 命中 `.jsonl.summary.json` 旁路摘要时**不读整档**（大会话关键优化）；
- `FileParseCache` 超过 4096 条整体清空（避免无界增长，代价是偶发全失效，可接受）；
- **并发加载去重**：`inflight.set(file, task)`，同文件并发请求合流到同一 Promise。

### SessionEventsCache.ts（64 行）— 空闲会话事件读档缓存
- **冻结副本**：缓存条目 `Object.freeze(events)`，调用方（排序 / 补拉 / 压缩）若原地修改会显式抛错而非静默串味——这是本子域最关键的防御。
- **三处显式失效**：rewind 截断后、checkpoint 回滚后、turn finally；本轮新增第四处：压缩写回成功后（`ContextCompactionService` 直接 import `invalidateEventsCache`）。
- TTL 30s 兜底 + `CACHE_MAX_ENTRIES` LRU 上限；注释诚实说明"最坏 30s 陈旧只发生在回合运行期，而运行期增量走内存不落盘"，边界自洽。

### SessionContentSearch.ts（200 行）
- query 长度 2–64，扫描最多 200 会话，每会话命中 50 条封顶，片段 ±30 字符——三重有界，防大档搜索拖垮服务。

### SessionTraceService.ts（200 行）— 只读 trace 自省
- 事件源必须是**纯读** `Agent.eventsOf`，不能是 `Agent.replay`（replay 会跨会话广播事件，污染 trace）。
- 缓存 16 会话 FIFO，`limit` 钳到 `[1, MAX_LIMIT]`。

### SessionModeStore.ts（135 行）
- 目标 / 计划 / 绘图模式存储；空态删除条目而非留空值，避免无限增长。
- 写失败抛错，不让用户在 UI 上"以为保存成功"。

### SessionCheckpoints.ts（113 行）
- rollback 前取会话锁（与 runTurn / 压缩共用 `activeTurns`），回滚后 `invalidateEventsCache()`；
- **`workspaceRoot` 支持 getter**：切项目后检查点不会拍到启动快照的旧根（与 `ServerServices.effectiveRoot()` 注入一致）。

### SessionRanking.ts（113 行）— 排序 v2
- 三层：新会话置顶 → 显式顺序 → 历史垫后；`densify()` 保序并推进 `at`，避免软删除后顺序值稀疏。

### SessionRewindService.ts（90 行）— 服务端真回退
- 三重拒绝：会话不存在 / `keepEventId` 不存在 / 有回合运行；
- 无需截断时不写盘（幂等）；截断后立即失效事件缓存。

### SessionWorkspaceAssigner.ts（74 行）
- sessionId 白名单防路径穿越；只改 `session_meta.payload.workspace`，其他行逐字不动（不重排、不改 seq）。

### ThreadPage.ts（68 行）— `threads.get` 分页
- `before` 找不到返回 `unknown_before`，不猜测游标位置；页大小钳到 `RuntimeConfig.server.threadMaxLimit`。

### SessionFileScanner.ts（67 行）
- 逐行解析 JSONL；空行 / 坏行 / 非对象跳过，不整份报废；解析结果只取 `type / timestamp / payload`（不放大攻击面）。

---

## 二、context 子域（4 文件）

### ContextCompactionService.ts（215 行）— `context.compact` 后端 ★核心
- **只在空闲会话压缩**：`compactOf` 先 `tryAcquire(threadId)`，失败直接返回 `sessionRunning` 判别失败；`finally` 成对 `release`。锁实现（`ServerServices.tryAcquireSession`）为同步 check+add，中间无 `await`，与 runTurn / rewind / checkpoint 共用 `activeTurns`，无竞态窗口。
- **真写回，不是 UI 假压缩**：`ContextAssembler.build(events)` 投影 → `ContextCompactor.compact(..., force=true)` 确定性摘要（零模型调用）→ 把 `ATTESTKERN_COMPACTION_V1` 游标作为 system 事件追加 → `storage.save` 全量原子写回。下次续跑由内核 `StepContextBuilder` 恢复游标。
- **seq 单调**：`nextSeq` 取 `max(seq)+1`，旧事件无 seq 时也不倒退。
- **失败判别完整**：不可读 / 空会话 / 降级无损 / 内核无游标 / 写回失败分别返回不同 `COMPACTION_FAILURE` code，不抛异常打断面板。
- **写回成功即失效读档缓存**（`invalidateEventsCache(threadId)`），否则 30s TTL 内 `threads.get` / 搜索仍读旧帧，UI 看不到压缩游标——这个失效点本轮确认已补齐。
- 交叉验证：读用 `eventsOf`（Agent 纯读），写用 `options.config.storage.save`（唯一事实源）；`options.config` 在 `switchWorkspace` 时原地替换，故压缩写到当前工作区，正确。

### ContextStudioService.ts（214 行）— `context.studio` 快照后端
- **同源复用** `ContextUsageService`（不重投影六类构成两次），空 threadId 时 `usage` 内部短路返回 empty 报告，无额外 IO。
- **压缩记录从事件流解码**：只认 `system` 事件里以 `COMPACTION_MARKER` 开头的 `payload.content`，经内核 `CompactionStateCodec.decode` 解码（R26 起 codec 为承诺面，旧的 extensions 深路径已删除）。
- **fail-closed 解析**：坏记录跳过（"坏记录 ≠ 没压缩"），`auditRecorded: state.audit !== undefined`——旧游标无证据时如实标 false，绝不把"没证据"渲染成"审计通过"。
- **交接便签诚实口径**：scratchpad 未接线时 `handoff: []` + `handoffAvailable: false`；接线后 `recent(20)` 只读，append / clear 是显式写操作。
- `turnIndex = max(userCount-1, 0)`，与凭证回合切分同口径（压缩发生在第几轮 user 之后，0 起）。

### KernelContextViewBuilder.ts（144 行）— 内核上下文策略只读视图
- **单一解析口径**：`semanticRecallRequested()` 显式 `mode` 优先，段缺省才认环境别名 `ENV.semanticRecall`；健康桥 `KernelHealthBridge` 与 studio 快照共用此函数，杜绝两处漂移。
- **诚实标记**：未配置的枚举报内核默认 `off`（不猜用户意图）；`degraded = requested && !active`（请求了语义召回但嵌入端口不在位 → BM25 降档），UI 必须显示降级而非正常/关闭。
- 纯读，不构造 Agent、不改配置；运行时未装配按"不在位"处理。

### ContextStudioSnapshot.ts（103 行）— 快照类型定义
- `error` 字段明确：事件流不可读时 `compactions: []` + error，UI 必须显示错误而不是"尚未压缩"。
- `audit` / `signals` 可选字段对应"有证据才有"，类型层强制 UI 处理缺省态。
- **Info（注释口径漂移）**：`HandoffNote` / `handoff` 注释写"v1 恒无数据 / scratchpad 未接线"，但装配路径 `...(options.config.scratchpad !== undefined ? ...)` 表明 serve 可注入。实际运行时 `handoffAvailable` 如实反映接线状态、行为诚实，仅注释是历史遗留口径，建议更新。

---

## 三、装配与边界交叉验证（非缺陷澄清）

| 核查点 | 结论 |
| --- | --- |
| 压缩读 / 写是否同源 | 读 `eventsOf` → Agent 纯读；写 `storage.save` → 唯一事实源；空闲会话下 Agent 从 storage 读，一致。 |
| `tryAcquire`/`release` 是否成对无竞态 | `tryAcquireSession` 同步 check+add 无 `await`；`compactOf` `finally` 必 release；与 runTurn / rewind / checkpoint 共用同一 `activeTurns`。闭合。 |
| 压缩期间 `switchWorkspace` 是否写错根 | 理论上窗口存在，但压缩为纯计算无模型调用、窗口极短，且 `options.config` 原地替换保证写当前根；非缺陷。 |
| `context.compact` 是否要求确认 | RPC 模块层 `params['confirm'] === true` 才放通，返回 `confirmRequired` 判别失败；分层合理。 |
| 内核 `CompactionStateCodec` / `ContextAssembler` 行为 | 属 `node_modules/@attestkern/kernel` 编译产物（外部依赖边界，版本 alpha.65），不在本仓 review 范围；app 层调用契约与注释一致，`kernel:check` 门禁防对接面漂移。 |
| `ContextStudioModule` 错误边界 | 会话 id 原样透传，服务 fail-soft 返回空快照 / 判别失败，不抛 JSON-RPC 错误打断面板。 |

---

## 四、观察项汇总

- **Low**：无（本子域未发现）。沿用全仓 review 的 `ImpactService` 缓存键观察属模块 4 范围，不在此重复。
- **Info-1**：`SessionArchive.ts` 约 474–478 行 `runningChecker` 上方孤立 JSDoc（格式残留，typecheck 不受影响）。
- **Info-2**：`ContextStudioSnapshot.ts` 与 `ContextStudioService.ts` 中"v1 恒无数据 / scratchpad 未接线"注释与"serve 可注入"实现存在口径漂移，行为诚实、仅注释滞后。
- **Info-3**：`ContextStudioService.snapshotOf` 在空 threadId 时仍先调用 `usage`（其内部短路，无 IO），顺序无害、仅略冗余。

## 五、门禁

- `npm run typecheck`：模块 4 完成后已全通过（web / desktop / scripts / tests 四段 0 error）；本模块为纯 review，未改动任何源码，无需重跑。

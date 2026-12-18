# ADR-0002：每个工作区单执行所有者，每个会话跨进程单飞

- 状态：已接受
- 日期：2026-12-18
- 关联计划：[长期架构定型计划](../ARCHITECTURE-FINALIZATION-PLAN.md)

## 背景

`activeTurns` 与 `tryAcquireSession` 只在单进程内生效。桌面、CLI 和多个 `serve` 可以同时以同一工作区启动，并在同一会话上执行回合、回退、删除、检查点或压缩；后写者可能覆盖先写者的事件历史。内核 `ServeInstance` 只记录和清理诊断信息，明确不是锁。

内核已经提供 `FileLock`：原子 `mkdir` 获取、过期接管、心跳续租、fencing token 与 `assertHeld` 都是成熟实现。本应用不再复制第三套锁协议。

## 决策

1. `AppServer` 默认以 `owner` 角色申请工作区写权；锁位于 `ATTESTKERN_HOME/locks/workspaces/<identity-hash>`，不写入用户仓库。
2. 工作区身份使用 `WorkspaceIdentity.normalize` 并解析现有真实路径；Windows 比较键大小写不敏感，POSIX 保持大小写语义。
3. owner 冲突在启动阶段 fail-fast，不自动抢占其他进程。`serve --read-only` 与嵌入 `readOnly: true` 不申请写权。
4. read-only 实例只允许显式查询白名单；未知方法、插件自定义方法和所有变更 RPC 默认拒绝。
5. 切换工作区先取得新锁，再释放旧锁；新锁冲突时保持旧工作区所有权。仍有本进程回合、检查点、回退等会话工作时拒绝切换。
6. 轮询循环、回退、删除、分叉、归属修改、检查点、压缩和回合执行使用 `ATTESTKERN_HOME/locks/sessions/<session-id-hash>` 的跨进程会话租约；session id 不以明文进入路径。
7. owner 与会话租约都启用定期续租。续租失败或写前 fencing 失败时标记 compromised、停止心跳并取消对应运行工作，后续写入拒绝继续。
8. 正常关闭与构造失败都会释放本进程租约；异常退出留下的锁在租约过期后由新进程原子接管，fencing epoch 单调递增。

## 运行语义

- `/healthz` 返回 `runtimeRole` 与 `workspaceOwner`，不暴露锁路径、PID 或用户路径。
- 默认 owner 实例 `workspaceOwner=true`；read-only 返回 `runtimeRole=read-only`、`workspaceOwner=false`。
- `serve --read-only` 不启动自动化调度；查询可用，任何变更返回稳定可读的只读拒绝。
- 同进程既有 `tryAcquireSession` 继续作为快速本地判重；跨进程入口统一走异步 `acquireSession`，冲突立即失败而不阻塞事件循环。
- 自定义文件系统不保证跨机器强一致；本决策只覆盖单机多进程或同一操作系统文件锁语义成立的部署。

## 兼容性

- 未带 `--read-only` 的第二个 owner 启动不再允许，需先关闭旧所有者或显式启动只读实例。
- 既有 CLI Bearer、浏览器会话、RPC 名称和会话数据格式不变。
- `sessions.delete`、`threads.rewind` 等在原“本进程运行中”检查之外，新增跨进程租约冲突拒绝。

## 验证

- 真实子进程：父进程持有时子进程冲突；释放后子进程接管且 epoch 增长。
- 模拟崩溃：子进程获取后不释放直接退出；租约过期后新所有者可接管。
- fencing：旧所有者被接管后 `assertHeld/guard` 拒绝，`release` 不删除新所有者锁。
- `AppServer` 集成：第二个 owner 启动失败；read-only 可查询但变更拒绝；外部会话租约阻止删除与回退。
- 完整 `npm run verify`、真实 `serve` 冒烟与桌面判据作为合并门禁。

# ADR-0003：结构化错误、关联 ID 与请求生命周期

- 状态：已接受
- 日期：2026-12-18
- 关联计划：[长期架构定型计划](../ARCHITECTURE-FINALIZATION-PLAN.md)

## 背景

原传输层用 `rpcErrorCodeFor(text)` 对异常文案做正则分类，HTTP、WebSocket 与嵌入路径还各自拼接错误响应。本地化文案、包装层或错误来源变化都会改变 JSON-RPC 码；客户端也无法判断“失败后是否可能已经写入”。请求没有稳定的 `requestId`，W3C `traceparent` 也未进入服务端上下文与受控子进程。

## 决策

1. 错误码、类别、可重试性、副作用状态和 JSON-RPC 兼容码只声明在 `packages/contracts/src/Errors.ts` 的 `APP_ERROR_CATALOG`。展示文案可以本地化，不参与分类。
2. 应用层统一抛 `AppError`。领域校验、冲突、权限、资源不存在和暂时不可用必须选择稳定 `code`；未知异常只归一为 `internal`，并保守标记 `effect: possible`。
3. JSON-RPC 错误保留 2.0 的 `code/message`，稳定字段写入 `error.data.appError`。HTTP JSON 错误使用同一 `AppErrorData` 加 `message`；HTTP、JSON-RPC、WebSocket 和嵌入传输不再各自分类。
4. 每个入站请求生成或校验 `X-Request-Id`，读取/生成 `X-Trace-Id` 与 W3C `traceparent`，并在响应头回传。关联 ID 限制字符集和长度，拒绝换行注入；日志只记录 requestId、方法、耗时、结果与错误码，不记录凭据或错误详情正文。
5. 请求上下文通过 `AsyncLocalStorage` 传播。传输等待超时与连接断开只中止“等待/响应生命周期”信号；业务处理器收到同一个 `AbortSignal`，但客户端断开不等于已提交动作的补偿或回滚。
6. 普通与长任务 RPC 的等待超时产生 `timeout`，`effect: possible`、`retryable: true`；调用方不能据此自动重放有副作用的动作。真正的持久化操作取消由后续操作账本和显式操作 ID 表达。
7. 受控子进程只额外接收 `ATTESTKERN_REQUEST_ID`、`ATTESTKERN_TRACE_ID`、`ATTESTKERN_TRACEPARENT`。不传播 Bearer、Cookie、模型 Key 或任意请求头。

## 当前边界

- 已完成分发主链、HTTP 数据面、JSON-RPC、WebSocket、嵌入传输、客户端解析与请求头传播。
- 工作区、会话、交付、协作、影响分析、配置、配额、插件、检查点、Diff 与文件服务等 RPC 运行域已全部改为 `AppError`。静态判据扫描 `src/apps/server`；仅模块重复注册、监听绑定失败和启动期鉴权安全裁决允许保留裸 `Error`，新增例外必须显式修改判据。
- 当前超时策略沿用普通/长任务两类并已进入统一上下文；143 个方法的显式超时与取消策略应随 W5 请求 schema 生成，不另建第二份手工表。
- 同步 `turns.run` 仍是等待型 RPC。断开连接不会杀死后台已开始的回合；操作 ID、恢复与“结果未知”核对由 W6 交付。

## 后果

- 新增错误码必须先改契约目录，前后端会同时获得字段和类型；从异常文案猜码视为回归。
- 调用方应按 `category/effect/retryable` 决定提示和重试，而不是匹配中英文消息。
- 不显式迁移的历史领域异常会显得更保守（`internal` / `possible`），这比把内部故障误报为参数错误或安全重试更安全。

## 验证

- `tests/RpcErrorCodes.test.ts`：目录完整性、重试/副作用语义、生产分发链不残留文案分类器、RPC 运行域裸 `Error` 白名单门禁。
- `tests/ErrorLifecycle.test.ts`：HTTP 与嵌入语义一致、`X-Request-Id`/`traceparent`、超时信号、真实 HTTP 断连不误杀已开始写入、受控子进程 trace 字段。
- `tests/HttpRequestIsolation.test.ts`、`web/test/RpcFailureMessage.test.ts`：长请求超时与客户端结构化错误消费保持兼容。

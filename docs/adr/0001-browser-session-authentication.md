# ADR-0001：浏览器与桌面使用短期会话，不在 URL 中携带长期服务令牌

- 状态：已接受
- 日期：2026-12-18
- 关联计划：[长期架构定型计划](../ARCHITECTURE-FINALIZATION-PLAN.md)

## 背景

服务端此前把长期 `ATTESTKERN_SERVE_TOKEN` 同时用于 CLI Bearer、浏览器查询参数、浏览器会话 Cookie 和 SSE 重连。页面启动后还把同一令牌写入 `sessionStorage` 并发送 `Authorization`。这会把可执行任意工具的管理凭据暴露到浏览器历史、代理日志、调试记录和前端存储。

## 决策

1. 长期服务令牌只保留给 CLI、脚本和显式嵌入宿主 Bearer。
2. CLI 打印的浏览器地址只在使用 fragment 携带一次性 bootstrap；fragment 不进入 HTTP 请求和访问日志。
3. 页面启动立即从地址栏清除 fragment，并 POST `/auth/session` 交换随机 opaque 会话。
4. 浏览器会话只保存在服务端内存，通过 `HttpOnly; SameSite=Strict` Cookie 传输；TLS/非回环加 `Secure`，回环 HTTP 不加 `Secure`。
5. SSE、文件、WebSocket 和 RPC 共用会话 Cookie；普通路由拒绝任何 `?token=`。
6. Electron renderer 不接触令牌，由主进程按 harness origin 注入 Bearer。
7. `/auth/logout` 撤销服务端会话并清理 Cookie；bootstrap 单次消费且 60 秒过期，服务端会话最长 12 小时并在进程重启时失效。

## 兼容性

- 旧版 `?token=` 页面、SSE 查询令牌和把长期令牌直接写 Cookie 的调用不再被接受。
- CLI Bearer、嵌入 API 的显式 token 和 CORS/Origin 边界保持有效。
- 旧浏览器页面需使用服务端新打印的 `#bootstrap=` 地址，或在 401 横幅中提交访问令牌换取会话。
- 嵌入式宿主应使用 `createAttestKernel()` 返回的新 URL；若自行构造地址，应直接访问 base URL 后通过会话端点认证。

## 验证

- 查询参数令牌在 `/rpc` 返回 401；原始长期令牌伪装为 Cookie 也被拒绝。
- bootstrap 只能交换一次，过期、重放和跨 Origin 请求拒绝。
- Cookie 会话可访问 RPC/WS/SSE，注销后立即拒绝。
- Electron 主进程只向精确 harness origin 注入认证头，工作区端口变化会替换规则，跨 origin 不注入。
- 真实 `serve` 冒烟覆盖 fragment bootstrap、会话交换、Cookie RPC 和原生内核加载。

## 后果

- 服务端重启会使浏览器会话失效；这是内存会话的预期安全属性，页面通过新启动地址或横幅恢复。
- 会话表与 bootstrap 表有硬上限并惰性清理，不创建独立定时器。
- 不提供重新启用查询令牌的运行时开关；回退路径只能是 CLI Bearer 或一次性/粘贴令牌换会话，不能回退到长期凭据进入 URL。

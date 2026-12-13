# CR-2026-12-13 修复报告

- 修复对象：`D:\deepseek\attestkern-app`（HEAD `e767f95` + 本轮工作树改动）
- 修复日期：2026-12-14
- 口径：按 CR 清单逐项修复；能落代码的全部落地，需要外部资源/产品决策的保留并说明
- 验证：`npm run verify` 全链已跑（见第 4 节收据）

## 1. P1（10/10 已修）

| ID | 修复 | 关键落点 |
| --- | --- | --- |
| P1-01 | 预览源校验 `Host`/`Origin` 必须是回环；`/healthz` 只对已认证请求返回 `previewPort` | `previewServer.ts`、`serverAuthGuard.ts`、`httpServer.ts` |
| P1-02 | 交付快照一次 `git add --all` + `**/.env*` 排除，模板单独重加；评审 patch 再做密钥打码 | `DeliveryGit.ts`、`TaskReviewService.ts` |
| P1-03 | 验证子进程改环境白名单，剥离全部 `ATTESTKERN_*` / `*_KEY` / `*_TOKEN` / 云凭据 | `DeliveryProcess.ts` |
| P1-04 | SSE 按 `writableLength` 设 16 MiB/连接上限，超限 `destroy()` | `sseFanout.ts` |
| P1-05 | 定时 tick 全部 catch；`due()`/`markRun()` 失败不再产生未处理 rejection | `serverAutomations.ts` |
| P1-06 | 检查点 `workspaceRoot` 改 getter，切项目后 create/rollback 跟随当前根 | `sessionCheckpoints.ts`、`serverServices.ts` |
| P1-07 | `threads.fork`、`automations.run` 纳入长任务预算（30 min） | `httpBridgeTransport.ts` |
| P1-08 | 审计日志窗口校验以首条 `seq/prev` 为锚，并如实回报 `truncated/firstSeq` | `auditSink.ts` |
| P1-09 | Composer 首次挂载无条件读回草稿；发送时清掉 300ms 防抖定时器 | `Composer.tsx` |
| P1-10 | 非回环强制显式 `ATTESTKERN_BEHIND_TLS_PROXY=1`；cookie 加 `Secure`；非回环横幅不回显 token | `serverAuthGuard.ts`、`serveAnnounce.ts`、`httpServer.ts` |

## 2. P2（41 项全修，4 项部分/按口径收敛，1 项保留）

已全修：P2-01~13、16~27、29~30、32~35、37~48。

部分/收敛说明：

- **P2-14**：写盘加 `fsync`、保留 `orders.json.bak`、启动清理残留 `.tmp`；主文件损坏且无可用备份时仍 fail-closed 抛错（保留原字节，不静默接受坏数据）。
- **P2-15**：新增 `ATTESTKERN_ENTERPRISE_SUBJECTS` 主体允许列表；`/rpc`/WS 验签后下发 HMAC 签名会话 cookie，`/events` 与 `/files` 也必须携带该 cookie。**未实现**按方法/租户的细粒度 RBAC（缺产品规格，避免臆造权限模型）。
- **P2-31**：新增鉴权矩阵、`..\`/`%2e%2e`/junction 逃逸、XSS 回归判据；预览源 Host 校验由代码路径覆盖，未单起 HTTP 夹具。
- **P2-36**：根依赖 `cross-spawn`→7.1.2、`css-what`→8.1.0、`npm audit` 0 漏洞；desktop 升 `tar`→8.1.8，critical/high 清零，仍有 11 个 moderate（electron-builder 工具链，需破坏性升级，未强推）。

保留：

- **P2-28**：59 处模板字符串裸 CJK 未做批量翻译（涉及 40+ 条 en 词条与占位符改写，风险高于收益）；门禁扩展与逐条修复留待单独批次。
- **P2-49**：`packArtifacts.mts` 的两段改动已随本轮保留在工作树；按“未获明确指示不提交”的规则本轮未 commit，因此 manifest 的 `git.commit` 仍指向 HEAD。提交后该项即闭合。

## 3. P3（15/24 完成，2 项部分，7 项保留）

已修：P3-01、03（已有 mtime/size 缓存）、04、06、08、09、11、12、14、15、17、19、21、23、24。

部分：P3-02（事件缓存返回冻结数组，侧车仍只有 size，Kernel 侧无 mtime 字段）、P3-10（已优先 cookie，EventSource 仍可能带 `?token=`）。

保留（原因）：

- P3-05：协作入口隐式重置 `team.enabled` 属恢复动作，改显式审计需要新增审计类型与 UI。
- P3-07：`--take-port` 交叉校验实例记录需要改 CLI 接管协议，属独立设计项。
- P3-13：`docs:check` 的 RPC 数改从 `coreModules()` 实测需改门禁取数路径。
- P3-16：桌面安全基线静态判据未新增（现有 desktop 判据已覆盖窗口/侧车，安全守卫无判据）。
- P3-18：Vite 8 `advancedChunks` 迁移需确认 Rolldown 新 API，未冒险改分包边界。
- P3-20：容量坞轮询节流未改（涉及会话 tick 与浮层生命周期）。
- P3-22：宽断言收敛未改（需要逐条改测试契约）。

## 4. 验证收据（2026-12-14 本机实跑）

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck`（后端/前端/桌面/脚本/判据 5 份） | ✅ 0 error |
| `npm run kernel:check` | ✅ 368 源文件 / 51 处包导入 / 20 域 / integrity 一致 / native ping |
| `npm run docs:check` | ✅ 29 个 Markdown 链接与域/RPC 数一致 |
| `npm run check:exports`（knip） | ✅ exit 0 |
| `npm run web:test` | ✅ 261 文件 / 1224 用例 |
| `npm run build` | ✅ 原子换入 dist |
| `npm run build:web` | ✅ |
| `npm run smoke` | ✅ 8/8，原生 ping |
| `npm run desktop:build` | ✅ |
| `npm run desktop:test` | ✅ 57/57 |
| `npm audit`（根） | ✅ 0 漏洞 |
| `npm --prefix desktop audit --audit-level=high` | ✅ 无 high/critical（11 moderate） |

## 5. 行为变化（部署需知）

1. **非回环 serve 必须设 `ATTESTKERN_BEHIND_TLS_PROXY=1`**，否则拒绝启动（P1-10）。
2. 预览 iframe 改为不含 `allow-same-origin` 的 sandbox：依赖同源存储/凭据的预览页会降级。
3. 主服务在 `web/dist` 缺失时返回 404，不再回落到 `web/` 源码目录（P3-19）。
4. 交付验证子进程不再继承宿主任意环境变量；依赖脚本需要额外变量的项目应写进项目自身配置（P1-03）。
5. 插件默认不再授予 `net.connect` / `env.read`，需用 `ATTESTKERN_PLUGIN_PERMISSIONS` 显式授权（P2-16）。
6. 同名定时任务跨 scope 直接拒绝（P2-07）。
7. 企业鉴权下 `/events`、`/files` 需要先经 `/rpc` 认证换取签名 cookie（P2-15）。
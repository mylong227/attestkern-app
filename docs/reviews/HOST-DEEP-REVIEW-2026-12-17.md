# Host 控制平面专项深度 Review

- 日期：2026-12-17
- 范围：`src/host/kernel`、`src/host/contracts`、`src/host/extensions`
- 方法：逐行精读（kernel 为自动生成的 re-export，contracts 为类型 DTO，重心在 extensions）

---

## 一、覆盖与结论

| 子域 | 规模 | 性质 |
|---|---|---|
| `host/kernel` | 20 文件 / 252 行 | 自动生成的 re-export 对接面，有 `npm run kernel:check` 第 8 条门禁防漂移，无独立逻辑 |
| `host/contracts` | 13 文件 / 695 行 | 端口类型 DTO（OIDC / license / server audit / tui） |
| `host/extensions` | 29 文件 / 2993 行 | 实质逻辑：Laya 决策引擎、MCP、安全自检、调度、Wasm 资产 |

**结论：未发现 P0 / P1 / P2 级缺陷。**

---

## 二、发现分级

| 级别 | 项 | 位置 | 结论 |
|---|---|---|---|
| Info | JSDoc 缩进异常 | `WebLiveView.ts` | 两处注释行（`归属裁决`、`@returns`）前多空格，纯格式问题，不影响功能。 |

---

## 三、逐行确认的设计亮点

### 注入护栏自检（`InjectionSelfCheck`）
- 诚实口径：明确声明输入是 curated 离线快照（32 例手工撰写，AgentDojo/InjecAgent 代理），数字回答「护栏对这批用手感」，不是真实攻击分布下的召回/误报率；真实证据由 enforcement shadow 档在生产流量上攒。
- fail-closed：快照缺失/JSON 非法/用例缺字段/id 重复一律抛错，由 doctor 转问题项，绝不静默输出空报告冒充通过。

### Laya 决策引擎（`LayaDecisionEngine` + `LayaWarmWorker` + 4 个配套类）
- fail-open 明确定位为「质量信号，非安全边界」：Python 不可用/未装/超时/失败一律返回 `{available:false}`，不抛错不阻断。
- **拒绝静默 fail-open**：每次探测落结构化日志（可用 info / 不可用 warn），区分「冷启动跳过」（isLoading=true，预期）与「真失败」（推理错误/超时/崩溃），各只落一次防刷屏——修掉了「装了 1.7GB venv 却零调用且无告警」的历史缺陷。
- 负可用性缓存 60s 后重探（可用永久缓存），修掉「一次探测超时把整个进程判死」。
- 热进程生命周期极严谨：
  - exit/error 回调带**子进程身份校验**，防迟到旧进程事件污染新进程的 ready/framer/pending；
  - `pending.failAll` 保证进程死亡时在途请求不永久挂起；
  - 有在途请求 `ref()`、空闲 `unref()`（实测 unref 后 Node 393ms 自然退出）；
  - 主动回收**不摘 error 监听**（防 uncaughtException），stdin.end() 让 Python EOF 自然退出 + pid 存在时 kill 兜底；
  - JSONL 分帧独立成类（子进程 stdout 任意切分，直接 JSON.parse 必偶发丢帧）。
- 路径解析零配置：显式 → 环境变量 → 项目内 venv/权重 → 平台兜底；Windows 拒绝 `.bat/.cmd` 解释器（cmd.exe 不转发 stdin 协议帧）。

### MCP（`McpRegistryClient` / `McpServerCommand`）
- Registry 只读发现，不自动 spawn 远端包；`redirect:'error'`、10s 超时、响应规范化容错（`{server:{...}}` 包装）、结果上限钳制 1–100。
- `NAME=URL` 识别 http/https 为远端形态，否则按 stdio `command [args...]`。

### 调度与资产
- `CronerSchedule`：默认时区钉死 UTC（不用宿主本地，避免同配置不同机器触发时刻不同），DST 顺延正确（croner），编译结果有界缓存 128 条，三类失败语义分明（非法/合法但永不匹配/起始时刻非有限数）。
- `WasmSkillPack`：冒烟载荷与运行时载荷同源（都从资产体 entry/input/fuel 生成），缺入口返回 undefined 不冒充（防凑出的载荷掩盖「资产没声明入口」），造包期就校验避免装包期炸，签名统一走 `AssetPackCodec.sign` 保证清单公钥与实际签名一致。
- `SubagentPorts`：显式透传 `plan`/`planMode`/`supervisor`，避免委派路径成为安全语义旁路。

---

## 四、治理纪律观察

多个文件（LayaJsonlFramer / LayaProcessLiveness / LayaReadyWaiters 等）引用 `scripts/auditStandards.mjs` 的「上帝类 >25 成员即红」门禁，采用**抽类而非放宽阈值**的纪律，并通过 `@maturity` / `@maturityEvidence` 标注成熟度与判据来源（部分上游判据注明「本仓未随迁」，属诚实标注）。

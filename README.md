# AttestKernel App

> **独立应用仓：完整后端宿主 + React 工作台 + Electron 桌面端。**
> 内核是 [`@attestkern/kernel`](../omniharness-kernel) 的**固定发行物**（vendored tarball，当前 `0.1.0-alpha.66`），
> 应用经 `src/host/kernel/` **分域对接面**消费内核（全仓唯一的包导入点，门禁强制），
> app 自有能力收留在 `src/host/extensions/`（原 `kernel-compat/`，M27 兼容层清零后更名）。
> 2026-11-04 从 [OmniHarness](https://github.com/mylong227/OmniHarness) 切出并完成内核包迁移（M2），
> M21–M30 已把内核切片期的影子副本退役；2026-11-08 起门禁第 9 条再把「内核**已承诺**能力的
> 同名副本」钉死（`CryptoVault`/`EnvVault` 即由此迁回对接面，M32 又把 5 件按 curated 子路径
> 承诺的维护/隔离/MCP 实现迁回，门前扫描同时补上「再导出桶穿透」）；本仓不依赖上游任何文件。

## 1. 三个部分

| 目录 | 内容 | 规模 |
| ---- | ---- | ---- |
| `src/` | **后端宿主**：HTTP/SSE、JSON-RPC（181 方法，25 个域模块声明式注册）、会话存储、审批/沙箱、插件宿主、CLI、MCP/ACP/AG-UI | `src/apps` + `src/host/kernel/`（20 域对接面）+ `src/host/extensions/`（app 自有扩展层） |
| `web/` | **前端**：React 19 工作台（会话/工具/计划/变更/设置/审计/插件…） | React 工作台与 en 词条分片；前后端判据数量以本次原生命令收据为准 |
| `desktop/` | **桌面端**：Electron 主进程 + preload（窗口/托盘/菜单/更新/侧车监督） | 39 个源文件，57 条纯逻辑判据 |

运行形态：

```text
Electron main（受信） ──spawn──▶ node dist/src/apps/cli/exec.js serve --port 0
        │                              │  HTTP+SSE 127.0.0.1:<port>（Bearer + HttpOnly Cookie）
        └── BrowserWindow ──load──▶ http://127.0.0.1:<port>/?token=…
                                       ├─ GET  /            → web/dist（Vite 产物）
                                       ├─ POST /rpc         → JSON-RPC 2.0（181 个方法）
                                       ├─ GET  /events      → SSE 事件流
                                       ├─ GET  /files       → 工作区文件
                                       └─ GET  /healthz     → 运行时自述（含 previewPort）
```

后端的「内核」不再由本仓源码提供：全部内核符号经 `src/host/kernel/<域>.ts` 对接面导入
（52 处包导入、20 个**自动生成**的域文件；门禁第 7 条强制单点、第 8 条拒绝生成物漂移、
第 9 条拒绝「已承诺能力的同名副本」）；
桌面的「后端根目录」缺省就是本仓根；`ATTESTKERN_BACKEND_ROOT` / `ATTESTKERN_HARNESS_ENTRY` 仍可指向
另一份后端工作树。

## 2. 快速开始

```powershell
npm ci                 # 安装依赖（含 vendor/ 内核 tarball；Node >= 22.18）
npm start              # 构建 dist + web/dist，然后起 serve（默认 127.0.0.1:8787）
npm run dev            # 开发回路：后端 serve + Vite dev server（HMR，5173）
```

`npm start` 打印的 `AttestKernel UI: http://127.0.0.1:<port>/?token=…` 是唯一可用入口
（回环 serve 默认带一次性令牌，裸地址会 401）。

### 一键启动 / 一键打包（Windows 双击）

不想记命令时，仓库根有两个双击即可的入口（缺依赖会自动 `npm ci`，失败会停在窗口里显示错误）：

| 文件 | 作用 |
| ---- | ---- |
| `start.cmd` | 构建后端 + 前端，起 serve 并自动打开带 token 的工作台；`start.cmd mock` 用零凭据 mock 模型，`start.cmd desktop` 启动 Electron 桌面应用 |
| `package-desktop.cmd` | 构建后端 + 前端 → stage → electron-builder，产出 `desktop/release/` 下的 NSIS 安装包 |

两者是 `npm start` / `npm run desktop:dist` 的薄包装，参数语义与对应命令一致。

> **安装包当前未签名**：Windows 首次运行会弹 SmartScreen「Windows 保护了你的电脑」→
> 「更多信息 → 仍要运行」。这是没配代码签名证书的**预期行为**，不是安装包损坏；先用发布页的
> SHA-256 校验再放行。签名路线、成本、配置（含 CI secrets）与「为什么买了证书也需累积信誉」
> 见 [docs/RELEASE-SIGNING.md](docs/RELEASE-SIGNING.md)。

接真模型（缺省 mock 适配器，零凭据可跑）：

```powershell
attestkern init                  # TTY 交互式：选厂商 → 填 Key → 写 ~/.attestkern/attestkern.json
attestkern init --provider deepseek --api-key sk-xxx   # 脚本/CI 直达
attestkern doctor --probe-model  # 环境诊断 + 模型连通性探测
```

桌面端：

```powershell
cd desktop
npm install            # Electron（首次约 100 MB）
npm start              # 构建主进程并启动窗口；后端由侧车自动拉起
```

嵌入到别的 Node 应用（3 行；本包当前 `private`——仓内先 `npm run build` 后经相对路径导入，
发布形态决策见 CONTRIBUTING）:

```ts
// 完整可运行版见 examples/embed-demo.mjs（npm run example:embed，需先 npm run build）
import { createAttestKernel, defineModule } from './dist/src/index.js';
const harness = await createAttestKernel({ transport: { http: { port: 0 } } });
console.log(harness.url);            // http://127.0.0.1:<port>/?token=…
```

## 3. 脚本

| 命令 | 作用 |
| ---- | ---- |
| `npm run build` | 后端：`tsc` → `dist`（原子换入）+ 伴生资源/原生库镜像 |
| `npm run contracts:generate` / `contracts:check` | 契约清单 → 参数 schema → 类型化客户端入参映射；`contracts:check` 只校验生成物不写盘 |
| `npm run build:web` / `web:dev` | 前端 Vite 构建 / 开发服务器 |
| `npm run web:test` | 全部前端/后端判据，按 fast → delivery → chrome 三组顺序执行（单元并行 6；Git 交付和浏览器串行） |
| `npm run typecheck` | 后端 + 前端 + 桌面 + 脚本 + 判据五份 strict 类型检查 |
| `npm run check:exports` | knip：未用文件 / 依赖 / 导出 / 二进制告警必须为零（CLI 入口 `Exec.ts` 是根工作区显式 entry，勿再删） |
| `npm run kernel:check` | **内核边界门禁（9 条）**：vendored 钉定 / 无内嵌副本 / 对接面单点 / tarball 与锁文件一致 / 原生内核实载 / **对接面生成物不漂移** / **已承诺能力无同名副本** |
| `npm run docs:check` | **文档门禁**：README/CONTRIBUTING/docs 的相对链接必须存在；域数/域模块数/RPC 方法数必须与代码实测一致 |
| `npm run kernel:surface` | 从「业务代码实际 import + 内核包 .d.ts」生成 20 个域文件（新增符号无需手写 re-export） |
| `npm run kernel:vendor` | 从内核仓重新构建并固定 `vendor/*.tgz`（tag 自 package.json 钉定版本解析） |
| `npm run smoke` | **端到端**：真起 serve，验启动令牌、`/healthz` `/readyz` `/`、`/rpc config.get` |
| `npm run serve` | 只起 backend serve（需先 `npm run build` + `build:web`） |
| `npm run example:embed` | 跑可运行嵌入样例（需先 `npm run build`；见 examples/embed-demo.mjs） |
| `npm run desktop:build` / `desktop:test` | 打包主进程 / 57 条纯逻辑判据 |
| `npm run desktop:smoke` | **真实桌面 GUI 验收**：窗口 / 侧车 / UI origin / DOM 挂载，退出码即结论 |
| `npm run desktop:stage` / `desktop:dist` | 打包资源（含 vendor）/ NSIS 安装包（按签名配置自动签名） |
| `npm run desktop:signing:plan` / `desktop:signing:check` | 只打印签名计划（不发包）/ 签名硬门禁（Valid + 时间戳 + 发布者一致） |
| `npm run verify` | kernel:check → docs:check → typecheck → check:exports → verify:web（构建并强制真实浏览器）→ web-bundle-budget → 冒烟 → 桌面构建与判据 |

## 4. 环境变量

| 变量 | 消费方 | 含义 |
| ---- | ------ | ---- |
| `ATTESTKERN_BACKEND_PORT` | serve / vite 代理 | 后端端口（默认 8787；`--port` 旗标更高优先） |
| `ATTESTKERN_UI_PORT` / `ATTESTKERN_DEV_HOST` | vite 代理 | 开发服务器端口 / 回环主机 |
| `ATTESTKERN_BACKEND_ORIGIN` | vite 代理 | 整条后端 origin（指向别的后端时用） |
| `ATTESTKERN_BACKEND_ROOT` | 桌面主进程 / stage | 后端工作树根（缺省本仓根） |
| `ATTESTKERN_HARNESS_ENTRY` | 桌面主进程 | 侧车入口脚本（优先于 backendRoot 推导） |
| `ATTESTKERN_NODE_BIN` | 桌面主进程 / stage | 侧车 Node 可执行文件 |
| `ATTESTKERN_SERVE_TOKEN` | serve | 固定访问令牌（缺省每次启动随机生成；daemon start 由 CLI 生成并注入子进程） |
| `ATTESTKERN_SERVE_HOST` | serve | 绑定主机（缺省 127.0.0.1；非回环必须配 `ATTESTKERN_SERVE_TOKEN`，否则拒启） |
| `ATTESTKERN_KERNEL_ROOT` / `ATTESTKERN_KERNEL_TAG` | `kernel:vendor` | 内核仓位置（缺省 `../omniharness-kernel`）/ 发行 tag（**缺省 = package.json 钉定的版本**，可覆盖） |
| `ATTESTKERN_KERNEL_TARBALL` | `kernel:vendor` | 已发布 tarball 直取（跳过源码构建，只钉版/更新锁文件） |
| `ATTESTKERN_HOME` | 内核 / 应用 | 用户级归属根（缺省 `~/.attestkern`；会话、插件、配置、密钥随之整体搬盘） |

## 5. 内核依赖：唯一真源、单点对接

`package.json`：

```json
"dependencies": {
  "@attestkern/kernel": "file:vendor/attestkern-kernel-0.1.0-alpha.66.tgz"
}
```

> 版本沿革：2026-12-24 vendor 升至 `v0.1.0-alpha.66`（公开组合根收敛：协议构造器统一注入
> 宿主能力门面，模型适配器注册表改由 `createModelAdapterRegistry()` 工厂创建；应用侧以
> `KernelHost` / `ModelAdapters` 共享适配点显式注入）。2026-12-13 vendor 升至
> `v0.1.0-alpha.64`（首个 `@attestkern/kernel` 包名版本；同日进一步升至 `v0.1.0-alpha.65`，
> 随 `WorkspaceSafeFs` 下沉一起发版）：
> 项目更名——包名、公开符号（`AttestKernel` / `AttestError` / `AttestConfig` / `AttestRuntime` /
> `AttestHome` 等）、环境变量前缀 `ATTESTKERN_*`、用户目录 `~/.attestkern`、配置文件名
> `attestkern.json`、原生件 `attestkern_napi.node` / `attestkern-cli` 全部换新，不保留别名 shim；
> A2A 采用官方 1.0、MCP 固定 2026-07-28。应用侧已按新名完成对接面、配置路径与原生件迁移。
> 2026-11-29 的 `v0.1.0-alpha.56`：R36 收口——UTF-16 码元工具收进共享
> `TextUtf16`（FsScan 单一来源），原生两件产物重编译；行为零变更。该版是应用仓 vendored
> 用的本地包（未发布 npm）。
> 2026-11-27 的 `v0.1.0-alpha.48`：**模型路由缺凭据不再阻塞启动**——
> 条目支持 `provider` / `baseUrl` / `apiKey` / `apiKeyEnv`（端点随厂商预设、凭据可由宿主从
> `providerKeys` 物化），`serve` 缺凭据时注入占位模型、先起服务再到设置页补配置；未发布 npm。
> 2026-11-26 的 `v0.1.0-alpha.47` 包含新建 Rust 工程的原生产物与安全修复。
> 2026-11-22 的 `v0.1.0-alpha.38` 为 R27 worker 域收编轮。
> R26（alpha.37）：codec 深路径 + maintenance/autonomy 四件收编；R27（alpha.38）：
> `CliWorker` / `ExternalCliWorker` / `WindowsShim` 上 worker 域（三条深路径承诺 + 23 条判据）。
> 应用侧两轮合计删除 extensions 五件 + worker 三件（1,408 行），登记表归零；
> `kernel:check` 九条复绿（286 源文件 / 51 处包导入 / 原生内核实载），内核 cross:check
> 跨仓契约一致。vendor 重建自该 tag，tarball integrity 与 `package-lock.json` 已同步。

对接全景——谁在哪里、怎么连、哪条门禁在把守：

```text
package.json 钉定 vendor/attestkern-kernel-0.1.0-alpha.66.tgz
      │  npm ci（lockfile integrity 钉死 tarball —— kernel:check 第 1/5 条）
      ▼
@attestkern/kernel —— vendored 固定发行物（dist/** + native/<platform>-<arch>/attestkern_napi.node 随包）
      │  全仓唯一导入点（kernel:check 第 7 条强制）
      ▼
src/host/kernel/<域>.ts —— 20 个自动生成的分域 re-export，无实现
      │  （kernel:surface 生成，第 8 条拒绝漂移、第 9 条拒绝已承诺能力的同名副本；
      │   分域而非单文件桶，避免 CLI 冷启动 ~700ms 税）
      ├─▶ src/apps/**             宿主：25 个 RPC 域模块（181 方法）+ CLI + 嵌入 API
      └─▶ src/host/extensions/**  app 自有扩展层：Laya 决策引擎 / CLI worker / doctor /
                                 图存储 / web 广播…（同样禁止直接 import 内核包名）
```

- **对接只有一条路**：业务代码一律 `import { X } from '<相对路径>/host/kernel/<域>.js'`，
  全仓不出现 `@attestkern/kernel` 包名（实测 385 源文件 / 52 处包导入全部命中对接面）。
  新增内核符号的姿势：在业务代码里正常 import 包名 → 跑一次 `npm run kernel:surface`
  生成/扩充对应域文件 → 提交生成物（忘了跑，`kernel:check` 第 8 条与
  `tests/KernelSurface.test.ts` 都会红）。
- **`src/host/extensions/`（app 自有扩展层，原 `kernel-compat/`）**：M22–M27 迁移后，
  内核形状的影子副本已全部退役（plugin 域 44 件、终批 41 件删除；36 件收编回归内核），
  目录只剩真应用形状的实现；2026-11-08 M31 `CryptoVault` / `EnvVault`、M32 维护/隔离/MCP
  共 5 件迁回对接面后，内核**已承诺**能力的同名副本为 **0**（门禁第 9 条把守）。
  归属契约见[其 README](src/host/extensions/README.md)：
  app 自有、随 app 演进、不得反向要求内核兼容。
- **181 个 RPC 方法**由 `src/apps/server/modules/` 的 25 个域模块声明式注册
  （parity 快照 `tests/ServerModulesParity.test.ts` 钉住全表）；stdio 与 serve 两条组合根
  共用 `composedServerCore()` 不变量核心（历史「serve 漏接 doctor」缺陷类已结构性消灭）。
- **原生内核随包**：内核 tarball 包含 `native/<platform>-<arch>/attestkern_napi.node`（从 kernel 仓内 Rust 构建），
  `NativeKernel.available() === true`，`kernel:check` 会实载并 ping。
- **升级回路（四步，常态业务代码零改动）**：
  ① 改 package.json 钉新 tgz（或 `npm run kernel:vendor` 从内核仓构建钉定，tag 缺省自
  package.json 解析）→ ② `npm run kernel:surface` 重新生成对接面 → ③ `npm run typecheck`
  指出真正不兼容的符号（只适配对接面与个别消费点）→ ④ `npm run verify` 全链验收。
  细节见 [docs/KERNEL-CONTRACT.md](docs/KERNEL-CONTRACT.md)。

## 6. 扩展指南（三种方式，按介入深度递增）

| 方式 | 适合 | 最少改动 |
| ---- | ---- | ---- |
| **插件**（`attestkern.plugin.json` + `~/.attestkern/plugins`） | 第三方能力包：加工具/服务，**可注册新 RPC 方法**（需声明危险权限 `rpc.register`，缺省拒绝） | 一个 JS 文件 + manifest；`plugin load --file …` 安装 |
| **技能**（`attestkern.json` 的 `skills` 数组 / `--skills` / `SKILL.md`） | 只改提示词与流程，不写代码 | 一段 JSON 或一个 markdown |
| **模块**（`src/apps/server/modules/` 或嵌入方 `defineModule`） | 一等能力：新 RPC 域、新服务 | 新建 1 个模块文件 + `modules/index.ts` 登记 1 行；嵌入方 0 行（`createAttestKernel({ modules })`） |

加一个新 RPC 能力的完整清单：`modules/<域>.ts` 写 `ctx.rpc('x.y', handler)` →
（可选）在 `tests/ServerModulesParity.test.ts` 快照补方法名 →（可选）`web/src/core/ApiClient.ts` 加客户端方法。
冲突（两处注册同名）在启动期即抛错。

## 7. 验证口径与基线（易变数字以 `npm run arch:metrics` 与本次收据为准）

生产体量、RPC 覆盖与前端产物大小的当前快照在 [docs/metrics/architecture-baseline.json](docs/metrics/architecture-baseline.json)（由 `npm run arch:metrics -- --write` 生成，记录 `generatedAt`；它是会随提交变化的基线，不是手抄数字）。

稳定事实（门禁实测）：`npm run kernel:check` 守 467 个源文件 / 52 处内核包导入收敛于 20 个域对接面；`npm run docs:check` 守域数 / 域模块数 / RPC 方法数；`npm run check:exports`（knip）为未用文件/依赖/导出零告警。

可执行链路：`npm run verify` 依次跑 kernel:check → docs:check → typecheck（五份）→ check:exports → verify:web（自动构建前后端并强制真实浏览器跑全量 web 套件）→ web-bundle-budget → smoke → desktop:build → desktop:test。预算与浏览器要求在正式 `verify:layers` 中分别由 process 层和 web 层强制。

具体一次运行的命令与结果记录在需求档案的「验证收据」中（如 [REQ-20261216-001 实现记录](docs/requirements/REQ-20261216-001-delivery-impact/implementation.md)），未执行项保持未执行，拿旧收据冒充现状按缺陷处理。

契约生成闭环：`npm run contracts:generate`（契约清单 → 参数 schema → 类型化客户端 `RpcParamsOf.ts`）与只校验不写盘的 `npm run contracts:check`（`tests/ContractsParity.test.ts` 也直接执行它）。

## 8. 与上游 / 内核仓的关系

- 应用代码来自上游 `OmniHarness@main`（0.4.0）；本仓的仓库级解耦、内核包迁移（M2）、
  模块化重构与 M21–M30 影子清零迁移用 `git log` 可审。
- 内核来自 npm registry 的 `@attestkern/kernel@0.1.0-alpha.66` 发布包（源码仓为
  `../omniharness-kernel`）；`vendor/*.tgz` 是它的发行物，**不是**第二份源码。重建用
  `npm run kernel:vendor`（tag 缺省自 package.json 解析；已发布产物可经 `ATTESTKERN_KERNEL_TARBALL` 直取）。
- 上游的 `tests/`、`crates/`、`third-party/`、看板与审计脚本没有切过来：本仓的判据文件数为前端 204 + 后端 70（用例数以本次 `web:test` 收据为准）+ 桌面 57 条 + 冒烟 9 条 + 内核边界 9 条；文件数同样由 `arch:metrics` 现测。

## License

Apache-2.0。见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。

### 任务交付中心

工作台「任务交付」面板支持目标、可编辑依赖计划、1–3 个并行任务、独立 Git 工作树、验证和独立评审、候选集成及人工验收。每单最多 5 项任务；验证命令由用户明确配置。详见[使用与验收说明](docs/task-delivery-center.md)。

后续功能的需求、实现步骤、CR与回归测试设计统一维护在[需求管理目录](docs/requirements/README.md)。

新增交付影响分析台（`impact.analyze/get/list/dismiss` 4 个只读方法 + 工作台「影响」面板），用于分析提交范围的变更文件分类、契约/RPC/敏感路径风险、同仓库交付任务与跨仓库协作依赖影响；报告不可变并按提交与策略版本判定过期。

# src/host/extensions —— app 自有扩展层（归属契约）

## 这是什么

**app 自有、随 app 演进的一等扩展层**——历史上叫 `kernel-compat/`（M4 切片期的收容所），
M27 兼容层清零后更名 `extensions/`：内核形状的部分已全部回归内核包
（M22 plugin/eval/media、M25 RPC、M26 终盘收编 36 件、M27 SDK/打码终批，共 40+ 件影子退役），
本目录只剩**真应用形状**的实现（Laya 决策引擎、CLI worker、doctor 诊断面、web 广播、
daemon/routine 契约、图存储等产品件）——它们不是「兼容」，是产品。

## 归属契约（三条，机检于 `scripts/checkKernelBoundary.ts`）

1. **归属**：本目录的所有权在 app 仓。内核不承诺这里的任何模块存在或兼容；
   内核升级**不**需要同步本目录（除非 app 主动想让某个模块回归内核）。
2. **依赖方向**：本目录只允许依赖 `../kernel/<area>.ts`（内核对接面）与目录内相对路径。
   禁止直接 `import '@attestkern/kernel/...'`——那是 `src/host/kernel/` 的专属通道。
3. **不得反向要求内核**：某个模块若未来回归内核包，删除本目录对应文件、
   把消费点改指 `../kernel/<area>.ts` 即可（M26/M27 的 40+ 件影子就是按这条退役的）；
   不存在「内核必须保留」的诉求。

## 结构

```
contracts/   app 形态的端口契约（daemon/routine、doctor 报告、spec 端口等）
kernel/      上述契约的实现（Laya 决策引擎、CLI worker、doctor/注入自检、
             资产 wasm 技能包、web 广播、模型能力探针、…）
protocols/   MCP 客户端活代码（mcpRegistryClient / mcpServerCommand，src/index.ts 与 CLI 消费）
```

2026-11-06 起 `src/host/kernel/` 只保留**自动生成**的分域 re-export（无实现）。

## 「同名副本」的准确口径（2026-11-08 校准，M32 清零）

此前这里写的是「本目录不再含任何与内核包同名/同体的影子副本」——**这句话当时不成立**，
现已改成可机检的两条：

1. **内核已承诺的能力**（在 `exports` 里）：本目录**不得**再有同名实现。`kernel:check` 第 9 条
   逐名比对内核承诺面与这里声明的符号，回归即红。
2. **内核未承诺的实现**（内核包里带着同体代码，但没进 `exports`，app 侧无通道可用）：
   **只能自有**，并在此登记。

**2026-11-08 M32 收口后，登记表为 0。** 上午那批「内核未承诺」的 5 件（连同 6 个同名配套类型）
并不是真的没有通道——内核把 `IsolationLadderFactory` / `SdkPreferredMcpConnector` /
`SessionGc` / `SessionStorageLocation` / `TmpSweep` 承诺在 **curated 子路径**
`./sandbox` / `./mcp` / `./maintenance` 的**再导出桶**里；旧影子扫描只认 `.d.ts` 的
`export class` 直接声明，扫不到桶里的 `export { X } from './…'`，于是门禁全绿、双份维护照留。
本轮把扫描器改成「直接声明 + 再导出名单 + `export *`」递归可达，11 个名字立刻判红；随后
删除 5 件（约 760 行），消费点改经 `src/host/kernel/{maintenance,adapters-sandbox,adapters-misc}.ts`
对接面，由生成器落到内核 curated 子路径（不再为应用消费倒逼深路径承诺膨胀）。

**2026-11-11 登记新增 1 条 → 2026-11-21 终态清偿**：`kernel/context/compactionMarkerReader.ts`
（`CompactionMarkerReader`）当年因 vendored alpha.19 的 `exports` 未承诺 codec 深路径而自有
（登记理由与逐字节对齐口径见 git 历史）；**内核 R26（alpha.37）已承诺
`kernel/context/compactionStateCodec.js`**，本件按归属契约第 3 条删除，消费点
（contextCompactionService / contextStudioService）改指对接面。**登记表现归零。**

**2026-11-21 R26 同轮清偿**：`kernel/util/serveInstance.ts`（ServeInstance）、
`kernel/util/maintenanceRunner.ts`（MaintenanceRunner）、`kernel/autonomy/graphStore.ts`
（GraphStore）三件随内核 alpha.37 收编进 maintenance/autonomy 域（跨仓交换条件在内核
ROADMAP `m4-source-lines` 记账），消费点改指 `src/host/kernel/{maintenance,autonomy}.ts`
对接面；GraphSummary 契约随迁内核 contracts/ports/autonomy/。

**2026-11-22 R27 worker 域清偿**：`kernel/worker/cliWorker.ts`（CliWorker）、
`externalCliWorker.ts`（ExternalCliWorker）、`windowsShim.ts`（WindowsShim）三件
（461 行）随内核 alpha.38 收编进 worker 域，消费点 3 处改指 `src/host/kernel/worker.ts`
对接面；跨仓交换条件在内核 ROADMAP/planCheck 记账（源行上限提额，条件=应用侧退役 483 行
口径）。本目录 worker 子目录清空删除。

## 消费方式

业务代码经相对路径直接引用本目录，或经 `contracts/ports/index.ts`
聚合桶（`src/index.ts` 公共端口面的来源）。内核包符号一律走 `src/host/kernel/` 对接面。

# audit 模块 review 发现项修复报告（模块 9）

日期：2026-12-17
来源：`docs/reviews/AUDIT-DEEP-REVIEW-2026-12-17.md` 第五节 6 条 Info（均非缺陷）
原则：能低风险加固的落地，属于刻意设计取舍的保持不动并说明理由，注释与实现不一致的对齐。

---

## 一、结论

对模块 9 的 6 条 Info 逐项定性后：**修复 5 项（4 加固 + 1 注释对齐，含 1 保持不动的设计确认），新增 1 个回归测试文件**。未发现需要按 P0/P1/P2 处理的缺陷。全程未改动任何契约层文件。

| 项 | 定性 | 处置 |
|---|---|---|
| Info-1 `AuditReportStore.write` 非原子写 | 出证加固 | ✅ 已修：temp + fsync + rename |
| Info-2 `AuditSourceLoader.load` 先读后查上限 | 内存安全加固 | ✅ 已修：stat 预检 + read 后双保险 |
| Info-3 `AuditSourceDetector.envelopeOf` 全量 parse | 性能加固 | ✅ 已修：includes 预筛 |
| Info-4 `ClaudeCodeParser.filesOfResult` 伪去重 | 注释与实现不一致 | ✅ 已修：Set 真去重 |
| Info-5 `AuditTool.reportTargets` 称"限量" | 注释滞后 | ✅ 已修：改为"去重" |
| Info-6 `AuditRedactor.replaceAssignments` 子串命中 | 刻意保守设计 | ⛔ 保持不动（理由见第三节） |

---

## 二、已修复项明细

### Info-1：报告原子落盘（`src/apps/audit/AuditReportStore.ts`）
- **改动**：`write()` 从单次 `writeFileSync(path)` 改为同目录 `temp`（带 pid）→ 写盘 → `openSync` + `fsyncSync` → `renameSync(temp, path)`，与 `DeliveryRepository.commit()` 的账本落盘惯例一致。
- **权限口径**：刻意**不设 `mode: 0o600`**——报告是交付第三方的出证文件，沿用默认权限；凭据账本才需要 0600，套用反碍分发。
- **收益**：进程在写盘中途崩溃不再留半截文件。原实现虽能被 `verify` 的自指纹判坏（fail-closed 检出），但原子写从源头杜绝，出证场景值得。

### Info-2：超限文件读入前拒绝（`src/apps/audit/AuditSourceLoader.ts`）
- **改动**：`load()` 在 `readFileSync` 前先用 `statSync(path, { throwIfNoEntry:false })` 检查 `size`，超限即在读入内存前抛错；保留 read 后的 `byteLength` 检查作双保险（防 stat 与 read 之间文件被增大）。
- **收益**：注释"拒绝读入"名副其实，避免把 GB 级文件读进内存再拒绝。

### Info-3：信封识别预筛（`src/apps/audit/AuditSourceDetector.ts`）
- **改动**：`envelopeOf()` 在 `startsWith('{')` 后追加 `includes('attestkern.session.v1')` 预筛，与同模块 `AttestSessionParser.envelopeEvents()` 的权威写法一致。
- **收益**：60MB 普通 JSONL 不再触发一次注定失败的全量 `JSON.parse`；真信封仍正常识别。

### Info-4：文件路径真去重（`src/apps/audit/ClaudeCodeParser.ts`）
- **改动**：`filesOfResult()` 末尾 `found.filter(path => path !== '')` 改为 `[...new Set(found.filter(path => path !== ''))]`。
- **约束**：用内联 `Set`，**不新增方法**——本类受"上帝类 <25 方法"判据约束。
- **收益**：`filePath` / `path` / `file_path` 三字段指向同一路径（含 `./` 规范化后同值）时只记一次，注释"去重"名副其实。下游 `collectFiles`（Map）/ `summary.filesChanged`（Set）本就收敛，属防御性加固。

### Info-5：注释对齐（`src/apps/audit/AuditTool.ts`）
- **改动**：`reportTargets()` JSDoc 的"排序、限量"改为"排序、去重"。
- **取舍说明**：不加限量的理由与报告一致——`verify` 是用户显式给定的报告路径/目录（非不可信外部输入），且报告有自指纹校验，强制限量反而妨碍合法批量复核。仅修正注释口径。

---

## 三、保持不动项及理由

### Info-6：`AuditRedactor.replaceAssignments` 保守子串匹配（`AuditRedactor.ts`）
- **现象**：`SECRET_ASSIGN_RE` 的 `[A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)[A-Za-z0-9_]*` 会让 `MONKEY = x` 命中（含子串 KEY）。
- **保持理由**：改成精确词边界会漏掉 `dbPassword` / `myToken` / `api_key` 这类合法变量名——它们恰恰是真实世界最常见的密钥命名，正是需要脱敏的对象。当前"宁可多遮、不可漏遮"是脱敏的正确方向，且 `hits` 与标记自洽、复核器可对账。属刻意保守设计，非缺陷，不动。

---

## 四、验证收据

- **源码改动**：`src/apps/audit/` 5 文件（+36 / -5 行）。
- **新增测试**：`tests/AuditReviewFix.test.ts`（122 行，4 个聚焦回归测试）。
- **门禁**：
  - `npm run typecheck`（backend/web/desktop/scripts/tests 五段）✅ 全通过
  - `npm run typecheck:tests` ✅
  - `npm run contracts:check` ✅ —— 143 方法一致
  - `vitest run tests/AuditReviewFix.test.ts tests/AuditCanonicalJcsGolden.test.ts` ✅ —— 8/8 通过
- **测试覆盖**：
  - Info-1：原子写无 `.tmp` 残留 + read 往返 + `AuditReportVerifier.verify` 通过（端到端钉住出证链未被破坏）。
  - Info-2：临时压低 `MAX_BYTES` 至 16，1024 字节文件在 stat 阶段即被拒。
  - Info-3：普通 JSONL 走逐行识别（claude-code）、真信封识别为 attestkern。
  - Info-4：同一路径经三字段传入只记一次。

## 五、边界说明

本轮仅针对模块 9（audit）已 review 的 6 条 Info。全仓剩余未逐模块深挖的部分（web core api、web features、web components/models、enterprise/i18n/license/tui、scripts、tests）不在本次范围。

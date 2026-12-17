# audit 应用层逐行深度 review（模块 9）

日期：2026-12-17
范围：`src/apps/audit` 全部 **24 文件 / 5020 行**（逐行精读，无跳读）
交叉验证：`AuditCanonicalJcsGolden.test.ts` 黄金判据、内核 `Jcs` 实现、`ServerServices` 装配边界
HEAD：`2e5f486`（工作树仅含上一轮修复项，本模块为纯 review，未改动任何源码）

---

## 一、结论

**未发现 P0/P1/P2 缺陷。**

audit（审计出证）是全仓"诚实边界"写得最完整的模块之一：每一处"能证明什么 / 不能证明什么"都落在注释、页脚与失败语义里。三条主链（脱敏标记、哈希链、离线复核器）经黄金测试逐字节钉住，跨端同源成立。发现 6 条 Info，均为注释滞后 / 性能预筛 / 保守策略，非缺陷。

---

## 二、出证链核心（逐文件精读要点）

### AuditChain.ts（115 行）— 哈希链
- 算法 `hash_n = SHA-256(prev + "\n" + Jcs(canonical(record_n)))`，`prev_1` 为 64 位全零创世哈希；`verify` 逐条重算，首处不一致即返回 `brokenAt/reason`（`genesis`/`prev`/`hash`），fail-closed。
- **诚实边界到位**：类注释明确"这是完整性检测，不是签名——能检出报告被改/被删/被换序，不能证明出自谁之手"；刻意不加 HMAC（报告要交付第三方验，密钥不能随报告走），与内核落盘日志的 HMAC 模式场景区分清楚。
- `seal(head, canonicalRedaction)` 用域标签 `redaction` + 分隔符把脱敏摘要绑定进链头，使"删 redaction 字段 / 把 mode 改回 off / 改 rules"都会让复核器 `head` 对账失败。

### AuditRedactor.ts（364 行）+ AuditRedactionValues.ts（72 行）— 脱敏
- 三类规则（`absolute-paths` / `secret-prefix` / `secret-assignment`）+ 高熵兜底；标记是**原值纯函数** `[REDACTED:<rule>:<段>#<sha8>]`，同值同标可交叉比对、不可还原。
- 哈希基于**规范化形态**（`\`→`/`、折叠斜杠、小写；secrets 仅剥 `Bearer ` 前缀），实测抓到过"一条路径三种标记"并修正——细节扎实。
- 熵阈值 4.3 的数学依据写清：16 符号字母表（hex）上限 4.0，故 git SHA / 摘要不会被误伤；`hits` 定义为"脱敏载体里的标记数"，输入自带字面标记用 NUL 槽占位保护，防后置规则二次替换产生嵌套标记导致 verify 多算。
- `source.sha256` 不参与脱敏（绑定原始输入文件），明确"尽力而为遮蔽，不是 DLP"。

### AuditReportVerifier.ts（124 行）+ AuditReportStore.ts（145 行）— 复核与落盘
- `verify` 顺序：schema → algorithm/genesis → 链重算 → redaction hits 对账 → `integrity.head`（含 `seal`）→ summary.total → coverage.recognized，任一处不符给出精确原因；off 模式不查 redaction（会话正文讨论脱敏时自带字面标记，不能当篡改）。
- `verifyFile` 增加**文件级自指纹**：`artifact.sha256` 在渲染时以占位符参与整份文本哈希，改一个显示字符也能检出；要求摘要在文本中**恰好出现 1 次**（0 或多次都判失败），防"把摘要抄进正文让替换重算产生歧义"。
- `parse` 按内容识别（裸 JSON / HTML 的 `oh-audit-payload` 标签 / Markdown 围栏标记），不只看扩展名（用户会改名、会贴邮件）；`parseJson` 最小形状校验后 fail-closed 抛错。

### AuditVerifierScript.ts（144 行）— 浏览器内嵌离线复核器
- 纯 ES5 + 零依赖，手写 SHA-256 + `canon()`，与 Node 侧同一公式。关键验证：内核 `Jcs` 用 `Object.keys().sort()`（JS 默认 UTF-16 码元序），浏览器脚本 `canon` 同样 `.sort()`；`AuditCanonicalJcsGolden.test.ts` 已用 GOLDEN_MATRIX（键序 / -0 / 代理项 / 控制字符）证明两边逐字节一致，并测链头端到端与篡改检出。跨端同源成立。
- 诚实口径一致：页内按钮只复核载荷链，文件级完整性提示用 `attestkern audit verify <本文件>`。

### AuditReportBuilder.ts（229 行）
- 统一编号（1 起始、按时间线），`coverage.recognized = chained.length` 供机械对账；脱敏报告 head 用 `seal`，与复核器同源。摘要每个数字可从 records 重算；工具结局按 `callId` 回填（缺结果保持 pending，不臆测）。

---

## 三、四类解析器（外部输入健壮性）

四者共同口径：**未知类型一律以 `other` 记录保留原始载荷（证据不丢）+ 计入 `unrecognized`，不猜语义**；坏行计数不中止（崩溃留半行恰好最需要出证）；文本/meta 有硬上限；token 口径按来源分别计（cached 不并入 prompt）。

- **AttestSessionParser.ts（402 行）**：`session export` 信封先 `includes('attestkern.session.v1')` 预筛再全量 parse，避免对 60MB JSONL 做注定失败的解析；`model` 事件逐条进链（汇总若不被链覆盖，改"花了多少"就检不出）。
- **AcpTranscriptParser.ts（415 行）**：兼容三种帧形态；`session/update` 增量合并成一条消息（避免 token 级记录撑爆时间线）；审批一问一答用 `pendingApprovals` 配对；无时间戳写 null 不编造。`unrecognized` 用局部计数（实例字段会顶破上帝类 25 方法上限）。
- **ClaudeCodeParser.ts（353 行）**：诚实声明 transcript 不记审批，故不伪造审批记录；只认写类工具的文件（读类工具带 path 不当变更，避免伪造证据）。
- **CodexSessionParser.ts（258 行）+ CodexLineWriter.ts（436 行）+ CodexParseContext.ts（33 行）**：`response_item` 与 `event_msg` 双支路去重口径集中在一处（有 response 消息则以 response 为准，跳过 event 文本副本）；`token_count` 是累计值取最后一次覆盖；`seenCalls` 防工具重复记。拆分是为满足"上帝类 <25 方法"判据。

---

## 四、编排 / 加载 / 渲染（诚实 + 有界 + 转义）

### AuditTool.ts（297 行）
- `report` 流程：多输入去重展开 → 脱敏 → 构建 → 逐份落盘；`--strict` 下任一输入有未识别条目退出码 1，但**报告仍逐份生成**（严格失败不销毁证据）；输出文件名 `stemOf` 白名单化（`[^A-Za-z0-9._-]` → `-`，空则 `session`）。
- `verify` 机读 JSON / 人读双通道，退出码 0/1 语义明确。

### AuditSourceLoader.ts（125 行）+ AuditSourceDetector.ts（147 行）+ AuditJsonl.ts（61 行）
- 单文件 64MiB / 目录 100 文件 / 单文件 10 万行三重上限；超限抛错不静默截断（截断报告会让复核方以为"就这些"，比明确失败更危险）；格式认不出明确拒绝并给出 `--source-format` 逃生口。
- 识别**只看结构不看文件名**（改名也该能读；按路径会静默产出空报告）；识别顺序有理由（ACP 特征 → Codex 独有类型 → Attest/Claude 按 payload/message 区分）；采样 60 行避免全量两遍。
- BOM 容忍；JSONL 坏行计数不中止。

### AuditValues.ts（169 行）+ AuditToolPaths.ts（230 行）+ AcpToolWriter.ts（98 行）
- 所有取值 fail-soft（形状不符返回 null，不抛不猜）；`describe` JSON.stringify 包 try/catch。
- `AuditToolPaths` 只认结构化证据（写类工具路径参数 / apply_patch 头 / unified diff），**刻意不解析 shell 重定向**（`> x`/`tee` 需真 shell 语法，猜错会把没改的文件写进报告 = 伪造证据）；未知工具一律不计；单工具最多 100 文件。

### AuditFormatting.ts（118 行）+ AuditHtmlRenderer.ts（244 行）+ AuditMarkdownRenderer.ts（204 行）+ AuditTypes.ts（237 行）
- HTML 实体转义 + 内嵌 JSON 的 `< > &   ` 转义防提前闭合 `<script>`；Markdown 围栏长度按载荷最长反引号串动态选取（防正文 ``` 提前闭合），行内代码反引号替换成直角引号。
- 报告为**单文件零外部资源**（可进邮件/U 盘/内网只读目录）；时间线展示上限 1000 条（完整数据仍在内嵌载荷）；页脚与类型注释一致声明链"不证明会话真实、不证明生成者身份"。
- `AuditTypes` 一切"不知道"写 null / 缺省，可选字段（coverage/redaction/artifact）注释说明兼容存量报告。

---

## 五、观察项汇总（均非缺陷）

- **Info-1**：`AuditReportStore.write()` 用非原子 `writeFileSync`，与全仓其他账本/密钥文件的 `temp + fsync + rename` 惯例不一致。进程写盘中途崩溃会留半截文件，但 `verify` 的自指纹+链会判坏（fail-closed 检出），不会误当有效证据。出证场景建议原子写，属加固非缺陷。
- **Info-2**：`AuditSourceLoader.load()` 先 `readFileSync` 整份读入再检查 64MiB 上限，注释"拒绝读入"口径略夸张（实际读入后拒绝解析）。可用 `statSync` 预检改进；CLI 本地工具，用户对输入负责，非缺陷。
- **Info-3**：`AuditSourceDetector.envelopeOf` 对任何以 `{` 开头的文本做全量 `JSON.parse`（60MB 多行 JSONL 会触发一次注定失败的解析），与 `AttestSessionParser.envelopeEvents` 的 `includes` 预筛策略不一致。纯性能，非缺陷。
- **Info-4**：`ClaudeCodeParser.filesOfResult` 注释写"去重"但实际只 `filter(path !== '')`（`filePath`/`path`/`file_path` 同时命中同一路径会重复入列表）。下游 `collectFiles` 用 Map 聚合、`summary.filesChanged` 用 Set，最终报告不重复。注释滞后，非缺陷。
- **Info-5**：`AuditTool.reportTargets` 注释"（排序、限量）"但实现只 `sort()` 未见限量。`verify` 是用户显式给路径/目录（非不可信外部输入），且报告有自指纹校验。注释滞后，非缺陷。
- **Info-6**：`AuditRedactor.replaceAssignments` 的字串匹配会让 `MONKEY = x` 命中（含子串 KEY），脱敏偏保守方向（多遮不漏遮），`hits` 仍自洽。非缺陷。

---

## 六、门禁

- 本模块为纯 review，未改动任何源码；工作树改动均为上一轮 review 修复项。
- `AuditCanonicalJcsGolden.test.ts` 从源码钉住跨端同源：Jcs 历史矩阵逐字节恒同、fail-closed 显式抛错、链端到端篡改检出、浏览器 `canon` 与 Jcs 同矩阵一致。

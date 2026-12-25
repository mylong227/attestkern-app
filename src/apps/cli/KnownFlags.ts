/**
 * **子命令 / 装配层自行解析**的旗标登记表（2026-10-06 第五十八轮）。
 *
 * 条目数以本文件的 `Set` 字面量为准——**故意不在注释里写死数字**：写死了就会漂移
 * （第五十八轮写"72 项"，第五十九轮把三个审计旗标移进 `VALUE_FLAGS` 后实际是 69，注释没跟着改；
 * 一次**真实 API 跑测**里模型读到这个不一致并如实报告了它）。维护规则由
 * `上游判据 knownFlags.test.ts（本仓未随迁）` 机械核对，不靠注释里的数字。
 *
 * ## 为什么要有这张表
 *
 * `ArgParser.parseArgs` 现在对**未知的 `-` 开头 token** fail-closed（`throw`）。修复前的行为是
 * 静默 `continue`：拼错的旗标**无声无效**，而且它的取值还会被 `collectPositional` 当成 prompt
 * （`--porad x` ⇒ prompt 变成 `x`）——这是本板反复出现的"拼错 = 没生效"的**共同放大器**。
 *
 * 但有一批旗标**不经过 FLAG_TABLE**，它们由各子命令用 `CliArgReader` 直接读
 * （`serve --port`、`mcp call --server`、`store kv --key`…），或由装配层在 `parseArgs` **之前**
 * 扫描（`--auth-required`）。这些名字必须显式登记，否则新规则会把**正在工作的子命令**一起打掉。
 *
 * 为什么单独一个文件（而不是塞进 `cliFlagTable.ts`）：那份文件加完这张表就越过"上帝类"阈值
 * （codeLines > 500）——本仓的惯例是**抽出去**而不是放宽阈值；顺带也让"表数据"与"解析器"两件事分开。
 *
 * ## 维护规则（由 `上游判据 knownFlags.test.ts（本仓未随迁）` 机械核对，不靠自觉）
 *
 * 1. 新增子命令旗标 ⇒ 本表补一行（判据①：源码里任何 `reader.value(...)` 式的字面旗标读取都必须被认识）；
 * 2. 已在 `FLAG_TABLE` / `VALUE_FLAGS` 的名字**不得**重复登记（判据②：防两处各写一份而漂移）；
 * 3. 本表出现但全仓无人读取 ⇒ 判据红（判据③：防它腐化成"什么都放行"的白名单）。
 */
export const KNOWN_EXTRA_FLAGS: ReadonlySet<string> = new Set([
  // 装配层在 parseArgs 之前自行扫描（runServe）。注意 `--config` / `--profile` / `--tool`
  // **已在 VALUE_FLAGS**（那本就是"取值型旗标"清单），故不在此重复——判据②会拒绝重复登记。
  '--auth-required',
  // serve 的端口接管（显式请求；仅当占用者确认是 AttestKernel serve 时才终止它）。
  '--take-port',
  // serve / server
  '--port',
  '--dir',
  '--allow',
  '--catalog',
  // mcp serve（2026-07-28 Streamable HTTP）：由 `cliMcpCmds.runMcpServe` 用 `flagValue` 直读，
  // 不经 FLAG_TABLE。`--mcp-http-port` 是传输开关（给则起 HTTP、不给仍 stdio）；
  // `host` / `path` 只有配合 port 才生效。未登记会被「未知旗标 fail-closed」直接打死。
  '--mcp-http-port',
  '--mcp-http-host',
  '--mcp-http-path',
  // serve：`cliServerCmds.ts` 用 `serveArgs.includes('--auto-approve')` 读取（**不是** reader 式读取）。
  // 2026-10-06 实测发现它从未登记 ⇒ 第五十七轮的"未知旗标 fail-closed"把它**打死了**：
  // `serve --auto-approve` 直接报「未知旗标」退出，而 `--help` 与 README 都还写着它——文档说的功能其实已失效。
  // 门禁为什么没抓到：`knownFlags.test.ts` 的扫描正则只认 `.value(`/`.has(` 等 reader 式读取，漏了 `.includes(`。
  // 现已同时修两头（本行 + 判据①③的扫描面 + 判据⑥的实跑正对照）。
  '--auto-approve',
  // 同类（2026-10-06 拓宽判据扫描面后一次揪出）：这四个都由**绕过 `ArgParser.parseArgs`** 的子命令
  // 路径直接读取（`audit export` / `plugin install` / 进程入口的版本短路），故**今天仍能用**——
  // 但从未登记，一旦某天走进解析器就会像 `--auto-approve` 一样被打死。登记即上保险。
  '--version',
  '--compliance',
  '--allow-all',
  // 凭据 / 身份 / 授权码流
  '--client-id',
  '--client-secret',
  '--issuer',
  '--redirect-uri',
  '--private-key',
  '--runtime-id',
  '--payload',
  '--signature',
  '--scope',
  '--state',
  '--authorize-url',
  '--token-url',
  '--resource',
  '--code',
  '--submission',
  '--license',
  '--license-public-key',
  '--verify',
  '--sign-key',
  '--skill',
  '--pack',
  '--trust',
  // 工作区信任闸（2026-10-22）：显式信任当前工作区的项目级配置（mcpServers/approval/baseUrl 等）。
  // 未登记会让「未知旗标 fail-closed」直接打死 `serve --trust-workspace`。
  '--trust-workspace',
  // serve 只读实例：不竞争工作区写权，只放行查询 RPC；写操作由服务端统一拒绝。
  '--read-only',
  '--source',
  '--loose',
  '--declare',
  '--sandbox-level',
  '--allow-unsigned',
  '--yes',
  // 存储 / 保险库 / kv
  '--key',
  '--value',
  '--prefix',
  '--name',
  '--vault-backend',
  '--key-file',
  '--out-dir',
  '--out',
  // diagnostics 的显式 OTLP/HTTP 导出端点（DiagnosticsCommand.prepare 用 CliArgReader 直读；缺省不联网）。
  '--otlp-endpoint',
  // 审计 / 追溯 / sdk（`--audit-dir` / `--audit-file` / `--audit-hmac-key` **在 VALUE_FLAGS**：
  // 它们取值为路径/密钥，必须走取值型清单以免取值被当成 prompt；判据②会拒绝重复登记）
  '--actor',
  '--since',
  '--until',
  '--type',
  '--session',
  '--limit',
  '--format',
  // audit report（2026-11-02 审计出证）：报告标题与输入格式覆盖。两者都由
  // `AuditCommand` 用 `CliArgReader.value` 直读（子命令自行解析），不登记会被
  // 「未知旗标 fail-closed」打死。
  '--title',
  '--source-format',
  // audit report 的严格模式（2026-11-03 P0「未识别记录可见化」）：`AuditCommand` 用
  // `reader.has('--strict')` 读取；任一输入有未识别条目 ⇒ 退出码 1（报告仍生成）。
  // 语义见 docs/audit/EXIT_CODES.md §2。
  '--strict',
  // audit report 的脱敏模式（2026-11-04 P3）：取值型旗标（off|paths|secrets|all，缺省 off），
  // `AuditCommand` 用 `reader.value('--redact')` 直读；规则与边界见 docs/audit/README.md §4。
  '--redact',
  '--server',
  '--args',
  '--url',
  '--method',
  '--params',
  '--call-id',
  '--timeout',
  // goal / workflow / routines / tui
  '--goal',
  '--goal-max-iterations',
  '--file',
  // `workflow` 子命令的续跑入口（2026-10-08）：由 `cliAgentCmds.runWorkflow` 用 `flagValue` 直读，
  // 不经 FLAG_TABLE（语义与 `--file` 同类）。**不复用全局 `--resume`**——那个是「续跑会话」，
  // 与「续跑工作流运行」是两件事，共用一个名字必然导致其中之一被误解。
  '--resume-run',
  '--every',
  '--cron',
  '--iterations',
  // lsp / 代码导航 / 自省
  '--line',
  '--col',
  '--desc',
  '--plugin',
  '--query',
  '--kind',
  '--json',
  '--seq',
  '--out-md',
  '--out-py',
  '--out-ts',
  // gc 子命令（2026-10-26）：`gcCommand.run` 用 `args.includes('--dry-run')` 直读的布尔旗标
  // （审计面：只报告要清理什么、不动手）。未登记会被「未知旗标 fail-closed」口径的判据③点名。
  '--dry-run',
  // doctor 子命令（2026-11-06 登记）：`--probe-model` 由 `cliServerCmds.runDoctor` 用
  // `args.includes` 直读（显式开启模型连通性探测；缺省不发任何网络请求）。
  // `--config` 已在 VALUE_FLAGS，不在此重复。
  '--probe-model',
  // init 子命令（2026-11-06 登记）：`InitCommand` 自解析（不经 ArgParser），此处登记是
  // 全仓旗标清单的完整性——某天 init 改走全局解析时不会像 `--auto-approve` 那样被打死。
  // `-p` 不在此表：它是 init 内部 KNOWN 集合的私有小别名（本表只收 `--` 长旗标）。
  '--provider',
  '--api-key',
  '--model',
  '--workspace',
  '--force',
  '--print',
]);

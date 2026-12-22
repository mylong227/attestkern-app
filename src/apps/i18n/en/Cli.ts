// 应用层 en 词条分片（cli）：CLI 用法、输出与错误文案。
// 键 = 中文原文（与 AppText.t 的调用点逐字一致）；值 = English。
export const CLI: Readonly<Record<string, string>> = {
  '未开启（--probe-model 可探测模型连通性）': 'Not enabled (use --probe-model to test model connectivity)',
  '[attestkern] 模型路由条目 {model}（{adapter}）缺凭据：已用占位模型启动，配置好后即可使用（不会阻塞启动）。\n':
    '[attestkern] Route entry {model} ({adapter}) has no credentials: started with a placeholder model; it works once configured (startup is never blocked).\n',
  '未找到配置文件（先运行 attestkern init）': 'No config file found (run attestkern init first)',
  '文件不是合法 JSON 对象（数组或标量无效）':
    'File is not a valid JSON object (arrays and scalars are invalid)',
  '--model-router 参数不是合法 JSON 对象（数组或标量无效）':
    '--model-router must be a valid JSON object (arrays and scalars are invalid)',
  'mock 适配器（脚本化应答，无需联网）': 'mock adapter (scripted responses, no network needed)',
  '缺省': 'default',
  '；Windows 受限令牌只削减特权与资源（restricting-SID 计数为 0），**无**文件/网络拒绝语义':
    '; on Windows the restricted token only trims privileges and resources (restricting-SID count is 0) and provides **no** file/network denial semantics',
  '生效档 {profile}；执行包装={execution}；内核强制={kernel}；后端真机可达={real}{note}':
    'effective profile {profile}; execution wrapper={execution}; kernel enforcement={kernel}; backend reachable={real}{note}',
  '已接': 'wired',
  '未接': 'not wired',
  '是': 'yes',
  '否': 'no',
  '未检测到可用沙箱后端（bwrap / sandbox-exec / Windows RestrictedToken 均不可用）':
    'No usable sandbox backend detected (bwrap / sandbox-exec / Windows RestrictedToken are all unavailable)',
  'AttestKernel 诊断报告': 'AttestKernel diagnostics report',
  '  Node 版本         : {version}': '  Node version      : {version}',
  '  内核版本          : @attestkern/kernel {version}':
    '  Kernel version    : @attestkern/kernel {version}',
  '  配置文件          : {state} / {valid}{error}':
    '  Config file       : {state} / {valid}{error}',
  '存在': 'present',
  '缺失': 'missing',
  '合法': 'valid',
  '非法': 'invalid',
  '  沙箱后端          : bwrap={bwrap} sandbox-exec={se} restrictedToken={rt}':
    '  Sandbox backends  : bwrap={bwrap} sandbox-exec={se} restrictedToken={rt}',
  '  插件目录可读      : {value}': '  Plugins dir read  : {value}',
  '  权限清单可读      : {value}': '  Permissions read  : {value}',
  '  后端构建          : {value}': '  Backend build     : {value}',
  '未构建（源码直跑）': 'not built (running from source)',
  '  工作台构建        : {value}（{dir}）{hint}': '  Workbench build   : {value} ({dir}){hint}',
  ' —— serve 能起但浏览器白页；先跑 npm run build:web':
    ' — serve starts but the browser shows a blank page; run npm run build:web first',
  '  缺省 serve 端口   : {port}（回环口径）{state}':
    '  Default serve port: {port} (loopback){state}',
  ' 空闲': ' free',
  ' 被占用（可能已有 serve 在跑；--port N 换端口）':
    ' in use (another serve may be running; use --port N to change)',
  '  模型连通性        : {detail}': '  Model connectivity: {detail}',
  '未探测': 'not probed',
  '  Worker 指标       : {value}': '  Worker metrics    : {value}',
  '无活动 Worker': 'no active workers',
  '{count} 个': '{count}',
  '    {name}: 激活 {activations} / 调用 {calls} / 失败 {failures} / 崩溃 {crashes}':
    '    {name}: activations {activations} / calls {calls} / failures {failures} / crashes {crashes}',
  '  隔离强度          : {level}（{basis}）': '  Isolation         : {level} ({basis})',
  '  网络守卫覆盖      : {surfaces}；shell 出网被拦={guarded}':
    '  Network guard     : {surfaces}; shell egress blocked={guarded}',
  '、': ', ',
  '  注入护栏          : {mode}（弱证据阈值 {thresholds}）':
    '  Injection guard   : {mode} (weak-evidence thresholds {thresholds})',
  '  注入护栏自检      : 不可用（见问题清单）':
    '  Injection self-test: unavailable (see issue list)',
  '  注入护栏自检      : recall={recall}% / FP={fp}% / precision={precision}%（{cases} 例，{basis}）':
    '  Injection self-test: recall={recall}% / FP={fp}% / precision={precision}% ({cases} cases, {basis})',
  '[OK] 未发现健康问题': '[OK] No health issues found',
  '[WARN] 发现 {count} 项问题:': '[WARN] {count} issue(s) found:',
  'resume/fork 模式需要 --prompt': 'resume/fork mode requires --prompt',
  '就绪': 'Ready',
  '输入消息开始；exit/quit 退出': 'Type a message to start; exit/quit to leave',
  '已退出': 'Exited',
  'TuiAgentBridge 未绑定任务执行面（attach）即被 send':
    'TuiAgentBridge received send before a task surface was attached',
  '（未知工具）': '(unknown tool)',
  '（无输出）': '(no output)',
  '(首行无法解析)': '(unparseable first line)',
  '失败': 'failed',
  '  attestkern audit <FILE|DIR...>            # report 的简写\n':
    '  attestkern audit <FILE|DIR...>            # shorthand for report\n',
  '  --strict  任一输入存在未识别的来源条目时以退出码 1 失败（缺省只在报告里显示「未识别 N」）。\n':
    '  --strict  fail with exit code 1 if any input has unrecognized source entries (by default only "Unrecognized N" appears in the report).\n',
  '  --redact  脱敏模式（缺省 off，证据保真优先）：paths 遮绝对路径（保留末两段+哈希）、\n':
    '  --redact  redaction mode (default off, evidence fidelity first): paths masks absolute paths (keeps last two segments + hash),\n',
  '            secrets 遮密钥（前缀/赋值/高熵）、all 两者；报告顶部显示 mode，verify 对 hits 对账。\n':
    '            secrets masks secrets (prefix/assignment/high-entropy), all does both; the report header shows the mode and verify reconciles hits.\n',
  '用法: attestkern bundle grade <path.ohb> [--declare process,fs-write] [--sandbox-level LEVEL]\n':
    'Usage: attestkern bundle grade <path.ohb> [--declare process,fs-write] [--sandbox-level LEVEL]\n',
  '用法: attestkern bundle source list|sync --source DIR --trust <ssh-ed25519 …> [--trust …] [--loose]\n':
    'Usage: attestkern bundle source list|sync --source DIR --trust <ssh-ed25519 …> [--trust …] [--loose]\n',
  '用法: attestkern capability list [--json]\n': 'Usage: attestkern capability list [--json]\n',
  '用法: attestkern evolution status [--workspace DIR] [--dir REL] [--json]\n':
    'Usage: attestkern evolution status [--workspace DIR] [--dir REL] [--json]\n',
  '      attestkern evolution cycle --yes [其他 CLI 旗标…]\n':
    '      attestkern evolution cycle --yes [other CLI flags…]\n',
  '用法: attestkern gc [--dry-run]\n': 'Usage: attestkern gc [--dry-run]\n',
  '  手动触发一轮维护巡检：临时目录 / 陈旧 serve 实例记录 / 会话保留策略 / 半截临时文件。\n':
    '  Manually run one maintenance sweep: temp dirs / stale serve instance records / session retention / partial temp files.\n',
  '  --dry-run  只报告将要清理的内容，不实际删除。\n':
    '  --dry-run  only report what would be cleaned; delete nothing.\n',
  '用法: attestkern license status --license <file> --license-public-key <ssh-ed25519 …>\n':
    'Usage: attestkern license status --license <file> --license-public-key <ssh-ed25519 …>\n',
  '用法: attestkern profile list | profile create <name> [--desc D] [--plugin P ...] | profile delete <name> | profile use <name>\n':
    'Usage: attestkern profile list | profile create <name> [--desc D] [--plugin P ...] | profile delete <name> | profile use <name>\n',
  '用法: attestkern sdk call --url ws://HOST:PORT/ws --method NAME [--params JSON] [--timeout MS]\n':
    'Usage: attestkern sdk call --url ws://HOST:PORT/ws --method NAME [--params JSON] [--timeout MS]\n',
  '用法: attestkern trace read --session ID [--limit N] [--kind K] ':
    'Usage: attestkern trace read --session ID [--limit N] [--kind K] ',
  '应用已正常启动：请打开「设置 → 模型接入」填写 API Key 并保存，再重新发送即可（无需重启应用）。':
    'The app started normally: open Settings → Model access, enter an API key, save, and resend (no restart needed).',
  '  退出码契约见 docs/audit/EXIT_CODES.md。\n':
    '  Exit-code contract: see docs/audit/EXIT_CODES.md.\n',
  '完整': 'complete',
  '断裂': 'broken',
  '未启用': 'disabled',
  '用法: attestkern bundle pack <profileName> [--key-file K] [--out-dir D] [--dir P] | bundle unpack <path.ohb> [--key-file K] [--dir P] | bundle source list|sync --source DIR --trust KEY [--loose]\n':
    'Usage: attestkern bundle pack <profileName> [--key-file K] [--out-dir D] [--dir P] | bundle unpack <path.ohb> [--key-file K] [--dir P] | bundle source list|sync --source DIR --trust KEY [--loose]\n',
  '说明: 产出 A/B/C 评级（评级即门禁输出）；C ⇒ 退出码 1（不可安装）。\n':
    'Note: produces an A/B/C rating (the rating is the gate output); C ⇒ exit code 1 (not installable).\n',
  '说明: 缺省严格档——无 Ed25519 签名的包一律拒；--loose 才收无签名包（标注 community）。\n':
    'Note: strict by default—bundles without an Ed25519 signature are rejected; only --loose accepts unsigned bundles (marked community).\n',
  '未尝试任何档位': 'No tier was attempted',
  '说明: list / metadata 只读；install 会改动状态（入册 + 入账），必须显式 --yes。\n':
    'Note: list / metadata are read-only; install mutates state (registers and records) and requires explicit --yes.\n',
  '说明: status/history/lineage 只读；cycle / rollback 会改动状态，必须显式 --yes。\n':
    'Note: status/history/lineage are read-only; cycle / rollback mutate state and require explicit --yes.\n',
  '复核失败': 'verification failed',
  '终止信号': 'termination signal',
  '未捕获异常': 'uncaught exception',
  '晋升落在本进程内存技能表（会话级）；台账为持久产物。':
    'Promotion lands in this process’s in-memory skill table (session-scoped); the ledger is the durable artifact.',
  '将删除': 'will delete',
  '已删除': 'deleted',
  '  旋钮：ATTESTKERN_MAINTENANCE=off 停用；ATTESTKERN_GC_KEEP / ATTESTKERN_GC_MAX_AGE_DAYS / ATTESTKERN_GC_MAX_BYTES 调会话保留策略。\n':
    '  Knobs: ATTESTKERN_MAINTENANCE=off disables it; ATTESTKERN_GC_KEEP / ATTESTKERN_GC_MAX_AGE_DAYS / ATTESTKERN_GC_MAX_BYTES tune session retention.\n',
  '落盘自动经 Windows DPAPI 系统级加密': 'stored with Windows DPAPI system-level encryption',
  '落盘为明文（当前平台无系统级加密；请保证本机文件权限）':
    'stored in plaintext (this platform has no system-level encryption; secure local file permissions)',
  '说明: 校验本机 license 并打印生效档位；无 license / 已过期 ⇒ 退出码 1（核心功能照常可用，请续期）。\n':
    'Note: validates the local license and prints the effective tier; missing/expired ⇒ exit code 1 (core features still work; please renew).\n',
  '用法: attestkern plugin load --file PATH [--allow PERM ...] | plugin list | plugin search [QUERY] | plugin install <name> | plugin remove <name>\n':
    'Usage: attestkern plugin load --file PATH [--allow PERM ...] | plugin list | plugin search [QUERY] | plugin install <name> | plugin remove <name>\n',
  '  [危险权限]': '  [dangerous permission]',
  '\n注意: 该插件声明危险权限，加载时将被 PermissionGate 拦截，除非显式 --allow 放行。':
    '\nNote: this plugin declares dangerous permissions and will be blocked by PermissionGate unless explicitly allowed with --allow.',
  '（未启用鉴权；仅回环可访问）': '(authentication disabled; loopback only)',
  '（已启用 Bearer 鉴权）': '(Bearer authentication enabled)',
  '（已启用本机会话交换码；请用下面的带一次性码 URL 打开）':
    '(local one-time session exchange enabled; open the one-time URL below)',
  '/healthz 有响应但不是 JSON': '/healthz responded but not with JSON',
  '/healthz 有响应但不是本程序的健康体（缺 status=ok 或 pid）':
    '/healthz responded but not with this program’s health body (missing status=ok or pid)',
  '（以健康体为准；记录文件可能属于更早的实例）':
    '(the health body is authoritative; the record file may belong to an earlier instance)',
  '  该实例没有留下记录文件（旧版本启动，或记录已被清理）':
    '  This instance left no record file (started by an older version, or the record was cleaned up)',
  '三条出路：': 'Three options:',
  '  ② 找出占用者并让它让路（本程序不会终止非自己的进程）':
    '  ② Identify the holder and make it yield (this program never kills processes it does not own)',
  '来自 --workspace': 'from --workspace',
  '来自本机固定项目（~/.attestkern/attestkern.json 的 workspace；用 --workspace 可覆盖）':
    'from the pinned local project (workspace in ~/.attestkern/attestkern.json; override with --workspace)',
  '本机固定项目的路径已不存在 ⇒ 回落启动目录（请用 --workspace 指定，或在 UI 里切换项目）':
    'the pinned local project path no longer exists ⇒ falling back to the launch directory (specify --workspace or switch projects in the UI)',
  '来自启动目录': 'from the launch directory',
  '用法: attestkern kv get|set|del|list [--key K] [--value V] [--prefix P] [--kv-file PATH]\n':
    'Usage: attestkern kv get|set|del|list [--key K] [--value V] [--prefix P] [--kv-file PATH]\n',
  '用法: attestkern vault get|set|del|list [--name N] [--value V] [--vault-backend crypto|env] [--kv-adapter memory|json-file|sqlite] [--kv-file PATH] [--vault-key-file PATH]\n':
    'Usage: attestkern vault get|set|del|list [--name N] [--value V] [--vault-backend crypto|env] [--kv-adapter memory|json-file|sqlite] [--kv-file PATH] [--vault-key-file PATH]\n',
  '环境变量 ATTESTKERN_VAULT_KEY': 'environment variable ATTESTKERN_VAULT_KEY',
  '（用户级默认，首次使用时生成）': '(user-level default, generated on first use)',
  '[attestkern] --format 只支持 html / md / json\n':
    '[attestkern] --format only supports html / md / json\n',
  '[attestkern] --source-format 只支持 attestkern / claude-code / codex / acp\n':
    '[attestkern] --source-format only supports attestkern / claude-code / codex / acp\n',
  '[attestkern] --redact 只支持 off / paths / secrets / all\n':
    '[attestkern] --redact only supports off / paths / secrets / all\n',
  '未知原因': 'Unknown reason',
  '可安装': 'Installable',
  '不可安装': 'Not installable',
  '包内无 index.js 入口，无法在沙箱中执行（H1 要求可运行验证）':
    'The bundle has no index.js entry and cannot run in the sandbox (H1 requires runnable verification)',
  '说明: 该能力属 Team 档；未持授权时请改用本地目录直接安装（核心功能不受影响）。\n':
    'Note: this capability is Team-tier; without a license, install from a local directory instead (core features are unaffected).\n',
  '严格': 'Strict',
  '宽松': 'Lenient',
  '未说明': 'Unspecified',
  '用法: attestkern bundle pack <profileName> [--key-file K] [--out-dir D] [--dir P]\n':
    'Usage: attestkern bundle pack <profileName> [--key-file K] [--out-dir D] [--dir P]\n',
  '，已签名': ', signed',
  '用法: attestkern bundle unpack <path.ohb> [--key-file K] [--dir P]\n':
    'Usage: attestkern bundle unpack <path.ohb> [--key-file K] [--dir P]\n',
  'capability install 未接线（缺少安装器装配，或 capability 未启用）。\n':
    'capability install is not wired (installer is missing or capability is disabled).\n',
  '未给原因': 'No reason given',
  '  注意：本包未签名（--allow-unsigned），资产记 external 档。\n':
    '  Note: this bundle is unsigned (--allow-unsigned); assets are recorded as external tier.\n',
  'capability 未启用（配置 `capability.enabled` 未开或未生效）。\n':
    'Capability is not enabled (`capability.enabled` is off or not effective).\n',
  '用法: attestkern model probe [--model-adapter X] [--base-url U] [--api-key K] [--model M] [--json]\n':
    'Usage: attestkern model probe [--model-adapter X] [--base-url U] [--api-key K] [--model M] [--json]\n',
  '用法: attestkern goal "<目标描述>" [--model-adapter ...] [--goal-max-iterations N]\n':
    'Usage: attestkern goal "<goal>" [--model-adapter ...] [--goal-max-iterations N]\n',
  'goal 子命令没有交互审批通道：`--approval ask` 会退化为全放行，已拒绝。':
    'The goal subcommand has no interactive approval channel: `--approval ask` would degrade to allow-all, so it was rejected.',
  '请改用 --approval rules|guardian|plan|deny，或使用 attestkern serve 的 Web 审批。\n':
    'Use --approval rules|guardian|plan|deny, or the Web approval flow in attestkern serve.\n',
  '用法: attestkern workflow --file workflow.json [--resume-run <runId>] [--model-adapter ...]\n':
    'Usage: attestkern workflow --file workflow.json [--resume-run <runId>] [--model-adapter ...]\n',
  'workflow 子命令没有交互审批通道：`--approval ask` 会退化为全放行，已拒绝。':
    'The workflow subcommand has no interactive approval channel: `--approval ask` would degrade to allow-all, so it was rejected.',
  '（无定时任务）\n': '(no scheduled tasks)\n',
  '用法: routines remove <name>\n': 'Usage: routines remove <name>\n',
  '用法: routines add --name N --prompt P [--every Nm | --cron "*/5 * * * *"] [--model-adapter mock]\n':
    'Usage: routines add --name N --prompt P [--every Nm | --cron "*/5 * * * *"] [--model-adapter mock]\n',
  '--every 需为正整数分钟（如 30m）\n': '--every must be a positive integer number of minutes (e.g. 30m)\n',
  '需指定 --every Nm 或 --cron "expr"\n': 'Specify --every Nm or --cron "expr"\n',
  '无到期任务\n': 'No due tasks\n',
  '用法: routines <add|list|remove|run>\n': 'Usage: routines <add|list|remove|run>\n',
  '[attestkern] 未找到 attestkern.json，使用内置默认配置（mock 模型）。\n':
    '[attestkern] attestkern.json was not found; using built-in defaults (mock model).\n',
  '              可运行 attestkern init 一键生成（或复制 attestkern.json.example 手改）。\n':
    '              Run attestkern init to generate one (or copy attestkern.json.example and edit it).\n',
  'TUI 需要交互式终端（TTY）。非 TTY 环境下请用 attestkern goal / 直接 `attestkern 任务描述` 等方式。\n':
    'TUI requires an interactive terminal (TTY). In non-TTY environments use attestkern goal or `attestkern <task>` instead.\n',
  '提示：当前模型适配器为 mock（脚本化响应）。真实对话请用 --model-adapter / --api-key 或 attestkern.json。\n':
    'Note: the current model adapter is mock (scripted responses). For real conversations use --model-adapter / --api-key or attestkern.json.\n',
  '用法: attestkern auth login --issuer URL --client-id ID [--client-secret S] [--redirect-uri URI] [--scope S]\n':
    'Usage: attestkern auth login --issuer URL --client-id ID [--client-secret S] [--redirect-uri URI] [--scope S]\n',
  'auth login 需 --issuer 与 --client-id\n': 'auth login requires --issuer and --client-id\n',
  'auth callback 需 --code\n': 'auth callback requires --code\n',
  'auth callback 需 --state（auth login 输出里已给出；防 CSRF 必带）\n':
    'auth callback requires --state (printed by auth login; required for CSRF protection)\n',
  'state 不匹配，拒绝处理（防 CSRF）\n': 'State mismatch; request rejected (CSRF protection)\n',
  '已获取': 'obtained',
  '未返回': 'not returned',
  '⚠️ --native 已请求但原生内核不可用（原生内核随包预编译；本仓无 native:build 脚本），已回退 TS 路径\n':
    '⚠️ --native was requested but the native kernel is unavailable (it ships prebuilt; this repo has no native:build script); falling back to the TS path\n',
  'MCP 桥接需 RegistryToolPort 型工具端口，已跳过\n':
    'MCP bridging requires a RegistryToolPort-style tool port; skipped\n',
  '模型适配器注册表缺少 mock 适配器': 'The model adapter registry is missing the mock adapter',
  '命令不会真正进入 bwrap/landlock/seatbelt/unshare。请改用 policy/restricted，':
    'Commands will not actually enter bwrap/landlock/seatbelt/unshare. Use policy/restricted instead,',
  '或等待执行包装接线后再启用。': 'or wait until the execution wrapper is wired before enabling this.',
  '用法: attestkern compare --prompt "任务" --adapter-a mock --adapter-b openai [--base-url-b URL --api-key-b KEY --model-b M]\n':
    'Usage: attestkern compare --prompt "task" --adapter-a mock --adapter-b openai [--base-url-b URL --api-key-b KEY --model-b M]\n',
  '=== A/B 对比 ===\n': '=== A/B comparison ===\n',
  'ℹ️ 凭据保险库已按 ATTESTKERN_VAULT=0 关闭（Web 端会如实显示未接线，且不会创建密钥文件）\n':
    'ℹ️ The credential vault is disabled by ATTESTKERN_VAULT=0 (the Web UI will report it as not wired, and no key file will be created)\n',
  'ℹ️ --vault-hydrate 已按 ATTESTKERN_VAULT=0 跳过（该开关关闭了整个凭据保险库）\n':
    'ℹ️ --vault-hydrate was skipped because ATTESTKERN_VAULT=0 disables the entire credential vault\n',
  'defaults/cliHelp.json 的 quickStart 应为字符串数组':
    'defaults/cliHelp.json quickStart must be an array of strings',
  '用法: attestkern identity <generate|show|sign|verify> [--private-key PKCS8_B64] [--runtime-id ID] [--payload STR] [--signature B64]\n':
    'Usage: attestkern identity <generate|show|sign|verify> [--private-key PKCS8_B64] [--runtime-id ID] [--payload STR] [--signature B64]\n',
  'identity 未配置：用 --private-key PKCS8_B64 指定密钥，或在配置中声明 agentIdentity\n':
    'Identity is not configured: pass --private-key PKCS8_B64 or declare agentIdentity in the config\n',
  'daemon 已停止\n': 'daemon stopped\n',
  'daemon 未运行\n': 'daemon is not running\n',
  'daemon 已在运行 (pid {pid})。一次性 UI 地址只在它启动时输出；如已丢失，先 `attestkern daemon stop` 再 start。\n':
    'daemon is already running (pid {pid}). Its one-time UI URL was printed only at startup; if it was lost, run `attestkern daemon stop` and start again.\n',
  '（本次 URL 使用一次性会话交换码；重新打开需重新 start，旧交换码不会复用）\n':
    '(This URL uses a one-time session exchange code; restart to obtain a new URL. Old exchange codes cannot be reused.)\n',
  '用法: attestkern mcp serve [--mcp-http-port N] | mcp list --server NAME=CMD | mcp call --server NAME=CMD --tool NAME [--args JSON] | ':
    'Usage: attestkern mcp serve [--mcp-http-port N] | mcp list --server NAME=CMD | mcp call --server NAME=CMD --tool NAME [--args JSON] | ',
  '用法: attestkern mcp auth --authorize-url URL --token-url URL --client-id ID --resource RESOURCE [--scope a,b] [--port N]\n':
    'Usage: attestkern mcp auth --authorize-url URL --token-url URL --client-id ID --resource RESOURCE [--scope a,b] [--port N]\n',
  '--port 必须是 0..65535 的整数\n': '--port must be an integer in 0..65535\n',
  '--limit 必须是 1..100 的整数\n': '--limit must be an integer in 1..100\n',
  '（没有匹配的 MCP server）\n': '(no matching MCP server)\n',
  '--mcp-http-port 必须是 0..65535 的整数\n': '--mcp-http-port must be an integer in 0..65535\n',
  '--mcp-http-path 必须以 / 开头\n': '--mcp-http-path must start with /\n',
  '用法: attestkern mcp list --server NAME=COMMAND | NAME=URL\n':
    'Usage: attestkern mcp list --server NAME=COMMAND | NAME=URL\n',
  '用法: attestkern mcp call --server NAME=COMMAND | NAME=URL --tool NAME [--args JSON]\n':
    'Usage: attestkern mcp call --server NAME=COMMAND | NAME=URL --tool NAME [--args JSON]\n',
  'native approval 需要 --name NAME [--args JSON]': 'native approval requires --name NAME [--args JSON]',
  'JSON 参数必须是合法的对象（数组或标量无效）':
    'JSON arguments must be a valid object (arrays and scalars are invalid)',
  'native --submission 必须是合法 JSON': 'native --submission must be valid JSON',
  '工作流文件不是合法 JSON': 'Workflow file is not valid JSON',
  'native tool-call 需要 --name NAME [--args JSON] [--call-id ID]':
    'native tool-call requires --name NAME [--args JSON] [--call-id ID]',
  '用法: attestkern native info|ping|tools|approval --name N [--args JSON] | session-submit --submission JSON | context | tool-call --name N [--args JSON] [--call-id ID] | bench [--iterations N]\n':
    'Usage: attestkern native info|ping|tools|approval --name N [--args JSON] | session-submit --submission JSON | context | tool-call --name N [--args JSON] [--call-id ID] | bench [--iterations N]\n',
  '原生内核不可用，无法基准（原生内核随包预编译；本仓无 native:build 脚本）':
    'The native kernel is unavailable, so benchmarking is not possible (it ships prebuilt; this repo has no native:build script)',
  '对琐碎纯逻辑裁决，JS V8 快于 N-API 边界往返——FFI 价值在系统 API 能力与重操作，勿对微调用使用':
    'For trivial pure logic, JS V8 is faster than an N-API boundary round trip—FFI pays off for system APIs and heavy operations, not micro-calls',
  '用法: attestkern lsp <definition|references|hover|status> --file PATH --line N --col N [--lsp "server cmd"]\n':
    'Usage: attestkern lsp <definition|references|hover|status> --file PATH --line N --col N [--lsp "server cmd"]\n',
  'LSP 未配置：用 --lsp "server cmd" 指定语言服务器（如 --lsp "typescript-language-server --stdio"）\n':
    'LSP is not configured: use --lsp "server cmd" to specify a language server (e.g. --lsp "typescript-language-server --stdio")\n',
  '用法: attestkern lsp <definition|references|hover> --file PATH --line N --col N [--lsp "server cmd"]\n':
    'Usage: attestkern lsp <definition|references|hover> --file PATH --line N --col N [--lsp "server cmd"]\n',
  '未找到 attestkern-cli 二进制（target/release|debug/attestkern-cli.exe），无法做子进程基准':
    'attestkern-cli binary not found (target/release|debug/attestkern-cli.exe); cannot run the subprocess benchmark',
  '[auth] --auth-required 需同时提供 --oidc-issuer / --oidc-client-id / --oidc-jwks-uri（真实 IdP 的 jwks_uri 端点）\n':
    '[auth] --auth-required requires --oidc-issuer / --oidc-client-id / --oidc-jwks-uri (the real IdP jwks_uri endpoint)\n',
  '将只用用户级（~/.attestkern/attestkern.json）与内置默认。\n':
    'Only user-level (~/.attestkern/attestkern.json) and built-in defaults will be used.\n',
  '              需要项目级差异化配置时，复制 attestkern.json.example 到本目录改名即可。\n':
    '              For project-level overrides, copy attestkern.json.example into this directory and rename it.\n',
  '可信': 'Trusted',
  '**不可信**': '**Untrusted**',
  '未签名（哈希链部分仍可独立复核）': 'Unsigned (the hash-chain part can still be checked independently)',
  '证书文件不是合法 JSON': 'Certificate file is not valid JSON',
  '合格': 'Qualified',
  '**不合格**': '**Not qualified**',
  '已验签': 'Signature verified',
  '未检查（未给 --trust）': 'Not checked (no --trust)',
  '未签名': 'Unsigned',
  '通过': 'Passed',
  '未通过': 'Failed',
  '（无）': '(none)',
  'evolution cycle 会改动状态（台账写入 + 技能表晋升），必须显式加 --yes。\n':
    'evolution cycle mutates state (ledger write + skill promotion); --yes is required.\n',
  'evolution cycle 未接线（缺少运行时装配钩子）。\n':
    'evolution cycle is not wired (runtime assembly hook missing).\n',
  '台账链不完整（断链/被篡改）：fail-closed 拒绝回滚。\n':
    'The ledger chain is incomplete (broken or tampered): rollback rejected (fail-closed).\n',
  '  用 `attestkern --skills ': '  Reattach it to the next session with `attestkern --skills ',
  ' …` 把它接回下一次会话。\n': ' …`.\n',
  '单跑（exec）路径没有交互审批通道：`--approval ask` 在本路径上无对应实现，':
    'The one-shot (exec) path has no interactive approval channel: `--approval ask` has no implementation here,',
  '缺省分支会**静默降级为全放行**，故此处 fail-closed。':
    'and the default branch would **silently degrade to allow-all**, so this fails closed.',
  '请改用 `--approval rules|guardian|plan|deny`；需要"每次问人"请用 `attestkern serve`（由 Web UI 提供审批通道）。':
    'Use `--approval rules|guardian|plan|deny`; for "ask every time", use `attestkern serve` (the Web UI provides the approval channel).',
  '`--plugin-profile` 只在 `attestkern serve` 生效（插件集收敛点 applyPluginProfile 属 AppServer）；':
    '`--plugin-profile` only takes effect in `attestkern serve` (the applyPluginProfile convergence point belongs to AppServer);',
  '单跑路径上它零消费者，传了等于没传，故此处 fail-closed。':
    'it has no consumer on the one-shot path, so passing it is a no-op; this fails closed.',
  '会被接受但**不产生任何审计条目**（实测：带它跑一次再 `audit export` 得到空数组），故此处 fail-closed。':
    'it would be accepted but **produce no audit entries** (verified: one run with it then `audit export` returns an empty array), so this fails closed.',
  '需要审计链请用 `attestkern serve --audit-dir …`，再用 `audit export` 读取。':
    'For an audit chain, use `attestkern serve --audit-dir …` and read it with `audit export`.',
  '已自动提交变更（--auto-commit）\n': 'Changes auto-committed (--auto-commit)\n',
  'evolution 未启用（配置 evolutionRlvr.enabled / --evolution-rlvr 未开），无可跑的闭环。\n':
    'Evolution is not enabled (evolutionRlvr.enabled / --evolution-rlvr is off); there is no loop to run.\n',
  '（dry-run：未实际删除）': '(dry-run: nothing was actually deleted)',
  '未输入 Key，已放弃（配置未改动）\n': 'No key entered; aborted (configuration unchanged)\n',
  '\n下一步：\n  attestkern serve        起工作台\n  attestkern "任务描述"    跑一次任务\n':
    '\nNext steps:\n  attestkern serve        start the workbench\n  attestkern "task"       run one task\n',
  '选择模型厂商（输入编号或 ID，回车=1）：\n': 'Choose a model provider (enter a number or ID, Enter=1):\n',
  '提示：这是**降级**不是停摆——续期后即可恢复原档位。\n':
    'Note: this is a **downgrade**, not a shutdown—the original tier returns after renewal.\n',
  '用法: attestkern plugin load --file PATH [--allow PERM ...] [--allow-all]\n':
    'Usage: attestkern plugin load --file PATH [--allow PERM ...] [--allow-all]\n',
  '（无已安装插件；用 plugin search 发现，plugin install <name> 安装）\n':
    '(no installed plugins; discover with plugin search, install with plugin install <name>)\n',
  '（无匹配插件）\n': '(no matching plugins)\n',
  '用法: attestkern plugin install <name> [--dir DIR]\n':
    'Usage: attestkern plugin install <name> [--dir DIR]\n',
  '用法: attestkern plugin remove <name> [--dir DIR]\n':
    'Usage: attestkern plugin remove <name> [--dir DIR]\n',
  '（无插件集 profile；用 profile create <name> --plugin P1 --plugin P2 创建）\n':
    '(no plugin-set profiles; create one with profile create <name> --plugin P1 --plugin P2)\n',
  '用法: attestkern profile create <name> [--desc D] [--plugin P ...]\n':
    'Usage: attestkern profile create <name> [--desc D] [--plugin P ...]\n',
  '用法: attestkern profile delete <name>\n': 'Usage: attestkern profile delete <name>\n',
  '用法: attestkern profile use <name>\n': 'Usage: attestkern profile use <name>\n',
  'sdk call 需要 --method': 'sdk call requires --method',
  '--params 必须是 JSON 对象': '--params must be a JSON object',
  '用法:\n': 'Usage:\n',
  '（无会话文件）\n': '(no session files)\n',
  '用法: attestkern session export <sessionId> [--out FILE] [--format attestkern|claude-code]\n':
    'Usage: attestkern session export <sessionId> [--out FILE] [--format attestkern|claude-code]\n',
  '✗ 会话没有可导出的文本事件（空会话或全为工具事件）\n':
    '✗ The session has no text events to export (empty session or only tool events)\n',
  '用法: attestkern session import <FILE> [--storage-dir DIR]\n':
    'Usage: attestkern session import <FILE> [--storage-dir DIR]\n',
  '导入文件为空': 'The import file is empty',
  'attestkern 信封缺 events 数组（文件损坏或被截断）':
    'The attestkern envelope is missing its events array (file corrupted or truncated)',
  'attestkern 信封含无效会话事件（文件损坏或被截断）':
    'The attestkern envelope contains invalid session events (file corrupted or truncated)',
  '——支持：attestkern.session.v1 信封 / Claude Code 会话 JSONL':
    '——supports: attestkern.session.v1 envelope / Claude Code session JSONL',
  'kv get 需要 --key KEY': 'kv get requires --key KEY',
  'kv set 需要 --key KEY --value VALUE': 'kv set requires --key KEY --value VALUE',
  'kv del 需要 --key KEY': 'kv del requires --key KEY',
  '(空)\n': '(empty)\n',
  'vault get 需要 --name NAME': 'vault get requires --name NAME',
  'vault set 需要 --name NAME --value VALUE': 'vault set requires --name NAME --value VALUE',
  'vault del 需要 --name NAME': 'vault del requires --name NAME',
  '（已启用 Bearer 鉴权；令牌不回显，请经 Authorization 头或 TLS 反代登录获取）':
    'Bearer authentication is enabled; the token is not echoed here — use the Authorization header or sign in through the TLS reverse proxy.',
};

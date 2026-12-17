# 代码签名与 SmartScreen（RELEASE-SIGNING）

> 2026-11-29 定。回答一件事：**Windows 首次运行为什么弹 SmartScreen，以及怎么把它处理掉**——
> 哪些是代码能闭环的（本仓已闭环），哪些只能由证书采购/身份验证/信誉累积解决（只能发布者本人做）。

## 1. 结论先行

1. **没证书不等于「只能这样」**：本仓现在会在构建日志里明确写出「产物未签名」，并在你要求签名时
   **构建前阻断**，不再出现「打了包、装完才发现没签」。
2. **买了证书也不等于 SmartScreen 立刻消失**：SmartScreen 按**文件和证书的信誉**判，不是按
   「有没有签名」判。Microsoft 自己的文档已写明：OV/EV 首次下载同样先警告，信誉累积后消失；
   「EV 证书自带良好信誉」这个旧行为**已经不存在**（<https://learn.microsoft.com/zh-cn/windows/apps/package-and-deploy/smartscreen-reputation>）。
3. **新证书基本拿不到可下载的 `.pfx`**：CA/Browser Forum 从 2023-06-01 起要求代码签名私钥落在
   FIPS 140-2 L2 / CC EAL4+ 的硬件里（USB token 或云 HSM）。所以现实路线是「证书装进本机证书存储」
   或「云签名服务」，本文对应 `store` / `azure` 两种模式；`pfx` 模式只为历史证书与内部测试保留。
4. 因此「解决证书问题」= **采购/申领证书（人）+ 配置环境变量（一次）+ 攒信誉（时间）**。
   代码侧除了把证书接进流水线，**无法**替任何人消除 SmartScreen 警告——谁承诺能，都是在卖工具。
5. **本仓的发布形态（2026-11-29 定）**：没有（免费）公信证书就**按未签名打包**，构建日志明确写出
   后果，不为了「看起来签了」而拿自签名证书冒充；签名链路保留，证书到位后一行环境变量即可切换。
   免费的自签名证书只用于验证签名链路本身（§6.5）。

## 2. 现状（2026-11-29 实测）

`npm run desktop:dist:ci` 的构建日志里，electron-builder 对四个 PE 各打一行：

```text
• no code signing certificate configured, signing is skipped  path=…\resources\harness\node.exe
• no code signing certificate configured, signing is skipped  path=…\attestkern-cli.exe
• no code signing certificate configured, signing is skipped  path=…\AttestKernel.exe
• no code signing certificate configured, signing is skipped  path=release\AttestKernel Setup 0.6.0-alpha.2.exe
```

实测结论（`Get-AuthenticodeSignature` / `npm --prefix desktop run signing:check`）：

| 文件 | Status（2026-11-29 出包时） | 说明 |
| ---- | ------ | ---- |
| `AttestKernel.exe` | `NotSigned` | 用户双击的主程序 |
| `AttestKernel Setup <version>.exe` | `NotSigned` | 用户双击的安装包（SmartScreen 拦的就是它） |
| `resources/harness/attestkern-cli.exe` | `NotSigned` | 内核原生 CLI，随包分发 |
| `resources/harness/node.exe` | `Valid` | 上游 Node 发行版，OpenJS Foundation 已签（本仓只核验没被替换） |

> 同日用自签名测试证书（§6.5）给前三个文件签过一轮：Status 变成 `UnknownError`、
> 发布者 `CN=AttestKernel Development`、带 RFC3161 时间戳——即「已签名，但证书链不受信」。
> 这是自签名路线的天花板，也说明签名链路本身通了（详见 §8 实测记录）。

未签名的直接后果：Windows 首次运行弹「Windows 保护了你的电脑」，用户必须点
**更多信息 → 仍要运行**；且 `app-update.yml` 没有 `publisherName`，electron-updater 不校验新安装包
的发布者（更新通道可被同权限程序替换）。

## 3. SmartScreen 的真实判定规则

| 产物形态 | 首次下载时的行为 |
| -------- | ---------------- |
| 未签名 | **「无法识别的应用」+ 强硬警告**；必须走「更多信息 → 仍要运行」，部分策略（SmartScreen 强制/企业 WDAC）直接拦死 |
| 自签名证书 | **仍然警告**：证书链不在受信根里，发布者显示为未知/不可信。装根证书只对「受管机器」有意义，不是发布方案 |
| OV 证书（受信 CA） | 显示**已验证的发布者名**，但**仍可能先警告**——直到该文件/证书累积足够信誉 |
| EV 证书 | 旧行为是「即时信誉」，**该行为已被移除**；现在与 OV 同走信誉累积 |
| Microsoft Artifact Signing / 云签名 | 同上：签名受信，信誉仍需累积（<https://learn.microsoft.com/en-us/answers/questions/5861538/azure-trusted-signing-still-seeing-smartscreen-war>） |

信誉累积的速度取决于**下载量**（微软不公开阈值），常见是「几百到几千次下载、数周量级」。
所以现实预期是：**签名让警告从"未知发布者"降级为"已验证发布者"，并随时间消退**；alpha 期
（下载量极低）即使马上买证书，头几批用户仍会看到警告。

## 4. 三条现实路线

| 路线 | 成本 | 门槛 | 生产形态 | 本仓模式 |
| ---- | ---- | ---- | ---- | ---- |
| **OV 代码签名证书**（Certum / Sectigo / DigiCert / 国内 CA） | 约 US$200–600/年（以 CA 报价为准） | 企业或个人实名核验；私钥必须在 USB token 或云 HSM | 证书装在签名机证书存储，`signtool /n` 按主题名选证书 | `store` |
| **Microsoft Artifact Signing**（原名 Trusted Signing） | Basic 约 US$9.99/月（含 5,000 次签名） | 需要 Azure 订阅 + 身份验证；**Public Trust 证书的地区限制**：组织限美/加/欧盟/英，个人限美/加（<https://learn.microsoft.com/en-us/azure/trusted-signing/>） | 云服务签名，无需本地证书 | `azure` |
| **PFX 文件**（历史证书 / 内部测试） | 0（已有证书） | 2023-06 后新签发的基本不再提供 | `.pfx` + 口令，交给 electron-builder | `pfx` |
| 自签名证书 | 0 | 无 | **不能解决 SmartScreen**，只用于受管机器的内部部署/签名链路自测 | 不提供（用 `store` + 测试证书即可自测） |

> 中国大陆的个人/小团队通常走第一条：国内 CA（如沃通、天威诚信、上海 CA）或 Certum/Sectigo 的
> 代理，交付物是「USB token + 安装工具」或「云签名客户端（虚拟智能卡）」。两种都会让证书出现在
> **本机证书存储**里，因此都用 `store` 模式。

## 5. 本仓已就位的机制（代码侧闭环）

| 位置 | 作用 |
| ---- | ---- |
| [`desktop/scripts/lib/SigningConfig.mts`](../desktop/scripts/lib/SigningConfig.mts) | 签名配置**单一真源**：`ATTESTKERN_SIGNING_MODE=auto\|none\|pfx\|store\|azure`，启动即校验（缺字段点名变量、多套凭据要求显式模式），翻成 electron-builder 的 CLI 覆盖参数 |
| [`desktop/scripts/SignPlan.mts`](../desktop/scripts/SignPlan.mts) | `npm --prefix desktop run signing:plan`：不发包，只打印「这次会怎么签」；`ATTESTKERN_SIGNING_REQUIRED=1` 且无证书时报阻断 |
| [`desktop/scripts/PackArtifacts.mts`](../desktop/scripts/PackArtifacts.mts) | `pack` / `dist` / `dist:ci` 的统一入口：先裁决签名（要求签名而无证书 → **构建前失败**），再执行 electron-builder |
| [`desktop/scripts/VerifySignature.mts`](../desktop/scripts/VerifySignature.mts) | 签名核验门禁：应用 exe / 侧车 `node.exe` / `attestkern-cli.exe` / 安装包，逐项核 `Status=Valid`、RFC3161 时间戳、发布者一致；`npm --prefix desktop run signing:check` 是硬门禁（`--require`） |
| [`desktop/scripts/ReleaseManifest.mts`](../desktop/scripts/ReleaseManifest.mts) | `RELEASE_MANIFEST.json` 的 `installer.signed` / `installer.signature` 记**真实采样事实**（取不到写 `null`，不再硬编码 `false`） |
| `.github/workflows/verify.yml` | `desktop-package` 手动门把签名凭据从 repo secrets/vars 注入；`ATTESTKERN_SIGNING_REQUIRED=1` 时追加 `signing:check` |

签名生效后额外收益：`app-update.yml` 带 `publisherName`，electron-updater 校验新安装包发布者一致
（防更新通道被替换）。

> **实现备注（键位以 electron-builder 26.x 为准）**：发布者与证书主题在 `win.signtoolOptions.*`
> （顶层 `win.publisherName` 在 26.x 已移除，写了会 schema 校验失败——本仓踩过：配置看起来对、
> 打包时才报 `configuration.win should be one of these: null`）；Azure 走 `win.azureSignOptions.*`，
> 且不与 `signtoolOptions` 混用。`signing:plan` 打印的就是最终传给 electron-builder 的覆盖参数，
> 排障先看这一行。

## 6. 操作手册

### 6.5 免费证书：能拿到什么、拿不到什么

| 方式 | 费用 | 能消除 SmartScreen 吗 | 适合 |
| ---- | ---- | -------------------- | ---- |
| CA 的「免费公信证书」 | —— | **不存在这个产品** | 2016 年前 Certum 等做过试用，后来全部停发；现在没有任何 CA 提供免费的公信代码签名证书 |
| 自签名证书（本仓脚本） | 0 | **不能**：别人的机器上仍是「未知发布者」；本机若装了受信根，UAC 显示发布者、`Get-AuthenticodeSignature` 才变 Valid | 内部/团队分发、签名链路自测、演示门禁 |
| **SignPath Foundation**（给开源项目免费签名） | 0 | 能（用它受信的证书签，信誉随下载累积） | 满足条件并审核通过：OSI 许可证、无商业双授权、公开仓库、可从源码构建、签名者即维护者（<https://signpath.org/terms.html>） |
| **Microsoft Store 分发** | 0 | 能（商店签名） | 愿意上架商店，接受商店条款与审核 |

自签名证书（本仓已实测）：

```powershell
# 放在仓库外、用户目录下：不会被 .tmp 清理扫掉，也不会误进 git
$signDir = Join-Path $env:USERPROFILE '.attestkern-dev\signing'
pwsh -NoProfile -ExecutionPolicy Bypass `
  -File desktop/scripts/makeTestSigningCert.ps1 `
  -OutDir $signDir -Password '<口令>'
# 产物：
#   $signDir\attestkern-dev.pfx  证书 + 私钥（签名用）
#   $signDir\attestkern-dev.cer  公钥证书（受管机器可预装受信根）
```

> 脚本用 .NET `CertificateRequest` 在进程内生成密钥：本机 `New-SelfSignedCertificate` 走
> CertEnroll COM，在受限/非交互会话里报 `NTE_PERM`，不可用。
> 把 `.cer` 装进「受信任的根证书颁发机构」会弹 Windows 安全确认框（无人值守会话里会挂起），
> 需要人工点一次；装好后本机才判 `Valid`，否则 `signing:check` 报 `untrusted`（已签名、链不受信），
> 这正是别人机器上的状态。

用它签一次出包（`pfx` 模式，口令只走环境变量）：

```powershell
$env:ATTESTKERN_SIGNING_MODE = 'pfx'
$env:WIN_CSC_LINK = Join-Path $env:USERPROFILE '.attestkern-dev\signing\attestkern-dev.pfx'
$env:CSC_KEY_PASSWORD = '<口令>'
$env:ATTESTKERN_SIGNING_PUBLISHER = 'AttestKernel Development'
npm run desktop:dist          # electron-builder 会给应用 exe / node.exe / attestkern-cli.exe / 安装包签名
npm run desktop:signing:check # 本机未装受信根时输出 untrusted（≠ 未签名），装了则 Valid
```

**要「免费 + 真的不弹 SmartScreen」只有 SignPath Foundation 或上架 Microsoft Store**；
两者都需要人工申请/审核，代码侧要做的只是把出包放在 CI 上（本仓 `desktop-package` 手动门已经可跑）。

### 6.1 证书装在本机证书存储（USB token / 云 HSM，推荐）

```powershell
# 1) 插 token（或启动云签名客户端），确认证书在「个人 → 证书」里：
Get-ChildItem Cert:\CurrentUser\My | Format-Table Subject, NotAfter, Thumbprint

# 2) 配置（Issued to 就是证书主题里那一段；发布者是更新校验的比对目标，通常同值）
$env:ATTESTKERN_SIGNING_PUBLISHER = 'AttestKernel'
$env:ATTESTKERN_SIGNING_CERT_SUBJECT = 'AttestKernel'
$env:ATTESTKERN_SIGNING_REQUIRED = '1'      # 发布版：拿不到证书就不许出包

# 3) 先看计划，再出包，最后核验
npm --prefix desktop run signing:plan
npm run desktop:dist
npm --prefix desktop run signing:check
```

### 6.2 Azure Artifact Signing（云签名）

```powershell
$env:ATTESTKERN_SIGNING_AZURE_ENDPOINT = 'https://eus.codesigning.azure.net'
$env:ATTESTKERN_SIGNING_AZURE_ACCOUNT  = '<Code Signing Account 名>'
$env:ATTESTKERN_SIGNING_AZURE_PROFILE  = '<Certificate Profile 名>'
$env:ATTESTKERN_SIGNING_PUBLISHER      = 'AttestKernel'
$env:AZURE_TENANT_ID = '…'; $env:AZURE_CLIENT_ID = '…'; $env:AZURE_CLIENT_SECRET = '…'  # EnvironmentCredential
npm run desktop:dist
```

首次签名时 electron-builder 会安装 PowerShell 的 `TrustedSigning` 模块并联网调用服务；
CI 上要求凭据以服务主体（Service Principal）形式给出。

### 6.3 历史 PFX（仅已有证书）

```powershell
$env:WIN_CSC_LINK = 'C:\certs\attestkern.pfx'      # 或 base64（CI 用 secret）
$env:CSC_KEY_PASSWORD = '…'
$env:ATTESTKERN_SIGNING_PUBLISHER = 'AttestKernel'
```

### 6.4 CI（GitHub Actions）

在仓库 **Settings → Secrets and variables → Actions** 里按所选路线配置：

| 类型 | 名称 |
| ---- | ---- |
| Variables | `ATTESTKERN_SIGNING_MODE`、`ATTESTKERN_SIGNING_REQUIRED`、`ATTESTKERN_SIGNING_PUBLISHER`、`ATTESTKERN_SIGNING_CERT_SUBJECT`（或 `ATTESTKERN_SIGNING_AZURE_*` 三件） |
| Secrets | `WIN_CSC_LINK` + `CSC_KEY_PASSWORD`（pfx）或 `AZURE_TENANT_ID` + `AZURE_CLIENT_ID` + `AZURE_CLIENT_SECRET`（azure） |

未配置时这些变量为空串（= 关闭），CI 仍产出 alpha 期未签名包，但日志会明确写出后果。

## 7. 未签名阶段的用户话术（Alpha 期）

发布页/README 里应直接写明，别让用户自己猜：

1. 安装包未签名 → Windows 首次运行会弹「Windows 保护了你的电脑」；
2. 操作：点 **更多信息** → **仍要运行**（仅当 SHA-256 与发布页一致）；
3. 校验方式：`Get-FileHash 'AttestKernel Setup <version>.exe' -Algorithm SHA256`，与
   `RELEASE_MANIFEST.json` 的 `installer.sha256` 比对（安装包旁边还有 `.sha256` 清单）；
4. 不要关闭 SmartScreen、不要加白名单——签名上线后会自然消失。

## 8. 验证记录与未验证项（账实）

- ✅ **未签名判定链路已实测**：`signing:check` 对当前 `release/` 产物输出
  `应用主程序 NotSigned` / `内核原生 CLI NotSigned` / `安装包 NotSigned`，`node.exe Valid`（OpenJS），
  `--require` 下退出码 1；报告模式退出码 0 且打印 SmartScreen 说明。
- ✅ **配置解析与采样解析有判据**：`desktop:test` 覆盖 auto/pfx/store/azure、冲突与缺字段、
  `ATTESTKERN_SIGNING_REQUIRED` 阻断、Authenticode JSON 收窄、签名三态判定（54 条判据里的 10 条）。
- ✅ **自签名链路实测（2026-11-29）**：`makeTestSigningCert.ps1` 生成 PFX/CER（生成物放在
  `%USERPROFILE%\.attestkern-dev\signing\`，不进仓库、不被 `.tmp` 清理扫掉）；用该 PFX 给
  `AttestKernel.exe`、`attestkern-cli.exe`、重打后的安装包加签名并带 RFC3161 时间戳，`signing:check`
  判为 `untrusted`（已签名、链不受信）：报告模式退出码 0、`--require` 退出码 1。
  指纹 `A30C3ADB…`，有效期至 2029-11-29。
- ⏸ **本机受信根未安装**：`certutil -addstore Root` / `X509Store` 导入都会弹 Windows 安全确认框，
  无人值守会话里挂起，所以本机签名链仍是 `UnknownError`；手动装一次 `.cer` 即可在本机看到
  `Valid`。这不是代码问题，文档已写明操作。
- ✅ **最终发布产物按未签名打包（2026-11-29 决定）**：没有免费的公信证书，就不拿自签名证书充当
  正式签名——`release/` 里的应用 exe / `attestkern-cli.exe` / 安装包恢复为未签名（`verify:package`
  会打印三项 `NotSigned` 与 SmartScreen 提示），自签名只留在 §8 的链路验证记录里。
  证书或 SignPath 到位后，设好环境变量重跑 `npm run desktop:dist` 即整包签名。
- ⏸ **真签名未实跑**：本机没有证书（也拿不到），签名成功路径（Valid + 时间戳 + 发布者一致）
  等证书到位后按 §6 跑一次 `signing:check` 回填结论。在此之前不要在任何文档里声称「已签名验证通过」。
- ⏸ **SmartScreen 信誉**：无法在本地验证，只能靠真实下载量累积；EV/OV 的差别按 Microsoft 文档
  口径记录（EV 不再即时）。

## 9. 排障

| 症状 | 原因与处理 |
| ---- | ---------- |
| `签名配置无效：…还缺 …` | 配置只填了一半；按报错点名的变量补齐，或显式 `ATTESTKERN_SIGNING_MODE=none` |
| `签名配置无效：同时检测到多套签名凭据` | 机器上同时残留 PFX 与 token 证书；显式指定 `ATTESTKERN_SIGNING_MODE` |
| `No code signing certificate configured. Provide certificateFile, certificateSha1, or certificateSubjectName.` | `store` 模式下 `ATTESTKERN_SIGNING_CERT_SUBJECT` 与证书「Issued to」不一致；用 `Get-ChildItem Cert:\CurrentUser\My` 核对 |
| 签名成功但 `signing:check` 报「缺少 RFC3161 时间戳」 | 时间戳服务器不可达（企业网络常见）；检查 `--config.win.signtoolOptions.rfc3161TimeStampServer` 或网络出口 |
| 安装包已签，用户仍看到警告 | 信誉未累积（§3）；确认 Status=Valid 与发布者名正确后，只能等下载量 |
| 签名成功但没有时间戳（`时间戳=无`） | TSA 不可达或超时；本机实测 190 MB 安装包走 DigiCert TSA 失败、走 Sectigo 成功。换 `--config.win.signtoolOptions.rfc3161TimeStampServer` 或换网络出口重试 |
| CI 报 `signing:check` 红 | 服务主体密钥过期/证书 profile 名变更；先在 CI 日志看 `signing:plan` 的模式是否如预期 |

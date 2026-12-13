<#
  生成「免费测试用」代码签名证书（自签名），导出 PFX + CER，并可选装进当前用户受信根。

  ⚠️ 能力边界（别被"免费"误导）：
    · 这张证书**不能让 SmartScreen 消失**。它不在微软的受信根里，别人首次运行仍会看到
      「Windows 保护了你的电脑 → 更多信息 → 仍要运行」；签名只让 UAC/属性页显示发布者名，
      并让本机 `Get-AuthenticodeSignature` 变成 Valid（前提是用 -TrustLocal 装进受信根）。
    · 它适合：内部/团队分发、签名链路自测、演示签名门禁。
    · 正式发布要「免费的受信签名」只有两条路：SignPath Foundation（开源项目，需申请审核）
      或 Microsoft Store 分发（由商店签名）。CA 已不提供免费的公信代码签名证书。

  为什么不用 `New-SelfSignedCertificate`：本机该 cmdlet 走 CertEnroll COM，在受限/非交互
  会话里报 `NTE_PERM (0x80090010)`；这里改用 .NET 的 CertificateRequest 直接在进程内生成
  密钥并导出 PFX，不依赖证书注册 COM。

  用法（在仓库根）：
    pwsh -NoProfile -ExecutionPolicy Bypass `
      -File desktop/scripts/makeTestSigningCert.ps1 `
      -OutDir .tmp/signing -Password '<口令>' -TrustLocal

  产物（`.tmp/` 已在 .gitignore 内，切勿提交、切勿发布）：
    .tmp/signing/attestkern-dev.pfx   证书 + 私钥（签名用）
    .tmp/signing/attestkern-dev.cer   公钥证书（导入受信根用）
#>
param(
  [Parameter(Mandatory = $true)][string]$OutDir,
  [Parameter(Mandatory = $true)][string]$Password,
  [string]$Subject = 'CN=AttestKernel Development, O=AttestKernel',
  [int]$Years = 3,
  [switch]$InstallToStores
)

$ErrorActionPreference = 'Stop'

$outFull = [IO.Path]::GetFullPath((Join-Path (Get-Location) $OutDir))
New-Item -ItemType Directory -Force -Path $outFull | Out-Null
$pfxPath = Join-Path $outFull 'attestkern-dev.pfx'
$cerPath = Join-Path $outFull 'attestkern-dev.cer'

# 1) 进程内生成密钥与自签名证书（不落 CSP 容器、不走证书注册 COM）。
$rsa = [System.Security.Cryptography.RSA]::Create(3072)
try {
  $request = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
    $Subject,
    $rsa,
    [System.Security.Cryptography.HashAlgorithmName]::SHA256,
    [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
  )

  # 代码签名 EKU（1.3.6.1.5.5.7.3.3）：签名工具只认这个扩展。
  $ekuOids = [System.Security.Cryptography.OidCollection]::new()
  [void]$ekuOids.Add([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.3'))
  $request.CertificateExtensions.Add(
    [System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($ekuOids, $false)
  )
  $request.CertificateExtensions.Add(
    [System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new(
      [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature, $false
    )
  )
  $request.CertificateExtensions.Add(
    [System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false, $false, 0, $true)
  )

  $notBefore = [DateTimeOffset]::Now.AddDays(-1)
  $notAfter = [DateTimeOffset]::Now.AddYears($Years)
  $cert = $request.CreateSelfSigned($notBefore, $notAfter)
} finally {
  $rsa.Dispose()
}

# 2) 导出 PFX（含私钥）与 CER（公钥）。
[IO.File]::WriteAllBytes(
  $pfxPath,
  $cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, $Password)
)
[IO.File]::WriteAllBytes(
  $cerPath,
  $cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert)
)

# 3) 可选：装进证书存储（个人 + 受信根）。
#    用 certutil 而不是 X509Store.Import：后者会弹「密钥访问」安全对话框，在无人值守会话里挂死。
#    个人存储 → signtool `-n` / electron-builder `certificateSubjectName` 能找到证书；
#    受信根   → 本机签名链变 Valid（撤销：certutil -user -delstore Root <指纹>）。
if ($InstallToStores) {
  & certutil.exe -f -p $Password -user -importPFX My $pfxPath | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "certutil 导入个人存储失败（exit $LASTEXITCODE）" }
  & certutil.exe -user -addstore Root $cerPath | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "certutil 导入受信根失败（exit $LASTEXITCODE）" }
}

[pscustomobject]@{
  Subject         = $cert.Subject
  Thumbprint      = $cert.Thumbprint
  NotAfter        = $cert.NotAfter.ToString('yyyy-MM-dd')
  Pfx             = $pfxPath
  Cer             = $cerPath
  InstalledStores = [bool]$InstallToStores
} | Format-List

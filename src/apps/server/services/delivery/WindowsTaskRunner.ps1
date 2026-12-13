param([Parameter(Mandatory=$true)][string]$CommandBase64)
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'WindowsTaskJob.cs')
$taskCommand = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($CommandBase64))
exit [AttestDeliveryTaskJob]::Run($taskCommand)

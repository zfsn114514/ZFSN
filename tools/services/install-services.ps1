#Requires -RunAsAdministrator
<#
  把 ZFSN 依赖的本机后端注册成 Windows 服务（NSSM 包装）：
    ZFSN-AI-Gateway         本地 AI 网关 127.0.0.1:8787
    ZFSN-LiveKit            本机 LiveKit 127.0.0.1:7880
    ZFSN-LocalToken         LiveKit 本机回环令牌签发 127.0.0.1:7882
    ZFSN-Ollama             本机 Ollama 模型运行时 127.0.0.1:11434
    ZFSN-Cloudflared-AI     AI 网关的 Cloudflare 隧道
    ZFSN-Cloudflared-Voice  语音信令的 Cloudflare 隧道

  说明：
  - 服务以 LocalSystem 运行，开机自启；异常退出后由 NSSM 自动重启。
  - Ollama 以 LocalSystem 运行时，模型目录强制指向
    C:\Users\Administrator\.ollama\models，避免它去读 SYSTEM 的空模型库。
  - 重复执行会先删除同名服务再重建，配置以本脚本为准。
#>
param(
  [string]$Nssm = 'C:\Program Files\ZFSN\nssm\nssm.exe',
  [string]$Node = 'C:\Program Files\nodejs\node.exe',
  [string]$Root = 'D:\ZFSNwebsite',
  [string]$Ollama = 'C:\Users\Administrator\AppData\Local\Programs\Ollama\ollama.exe',
  [string]$OllamaModels = 'C:\Users\Administrator\.ollama\models'
)

$ErrorActionPreference = 'Stop'
$logDir = Join-Path $Root 'tools\services\logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

if (-not (Test-Path -LiteralPath $Nssm)) {
  throw "找不到 NSSM：$Nssm。先运行 tools\services\install-nssm.ps1，或手工把 nssm.exe 放到该路径。"
}
if (-not (Test-Path -LiteralPath $Node)) {
  throw "找不到 Node：$Node"
}

function Invoke-Nssm {
  param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Args)
  & $Nssm @Args
  if ($LASTEXITCODE -ne 0) {
    throw "nssm $($Args -join ' ') 失败（exit $LASTEXITCODE）"
  }
}

function Install-ZfService {
  param(
    [string]$Name,
    [string]$DisplayName,
    [string]$Description,
    [string]$Application,
    [string[]]$Arguments,
    [string]$WorkingDirectory,
    [string]$LogName,
    [string]$Environment = ''
  )

  $existing = Get-Service -Name $Name -ErrorAction SilentlyContinue
  if ($existing) {
    Write-Host "移除旧服务 $Name ..."
    & $Nssm stop $Name 2>$null | Out-Null
    Start-Sleep -Milliseconds 500
    & $Nssm remove $Name confirm 2>$null | Out-Null
    Start-Sleep -Milliseconds 800
  }

  Write-Host "安装 $Name ..."
  $installArgs = @('install', $Name, $Application) + $Arguments
  Invoke-Nssm @installArgs
  Invoke-Nssm set $Name DisplayName $DisplayName
  Invoke-Nssm set $Name Description $Description
  Invoke-Nssm set $Name AppDirectory $WorkingDirectory
  Invoke-Nssm set $Name Start SERVICE_AUTO_START
  Invoke-Nssm set $Name AppStdout (Join-Path $logDir "$LogName.out.log")
  Invoke-Nssm set $Name AppStderr (Join-Path $logDir "$LogName.err.log")
  Invoke-Nssm set $Name AppRotateFiles 1
  Invoke-Nssm set $Name AppRotateOnline 1
  Invoke-Nssm set $Name AppRotateBytes 10485760
  Invoke-Nssm set $Name AppExit Default Restart
  Invoke-Nssm set $Name AppRestartDelay 5000
  Invoke-Nssm set $Name AppThrottle 1500
  Invoke-Nssm set $Name AppStopMethodConsole 3000
  Invoke-Nssm set $Name AppStopMethodWindow 3000
  Invoke-Nssm set $Name AppStopMethodThreads 3000
  if ($Environment) { Invoke-Nssm set $Name AppEnvironmentExtra $Environment }
}

$cloudflaredAi = 'D:\ZFSN-server\cloudflared\cloudflared.exe'
$cloudflaredVoice = Join-Path $Root 'tools\livekit\cloudflared.exe'
$cloudflaredConfig = Join-Path $env:USERPROFILE '.cloudflared\config.yml'

# ZFSN-LocalToken 校验站点签发的 localSession，需要共享 VOICE_TRUST_SECRET。
# 从 .dev.vars 读取后注入服务环境，避免把密钥写进脚本或仓库。
$localTrustSecret = ''
$devVars = Join-Path $Root '.dev.vars'
if (Test-Path -LiteralPath $devVars) {
  foreach ($line in Get-Content -LiteralPath $devVars) {
    if ($line -match '^\s*VOICE_TRUST_SECRET\s*=\s*(.+?)\s*$') {
      $localTrustSecret = $Matches[1].Trim('"', "'")
      break
    }
  }
}
if (-not $localTrustSecret) {
  Write-Warning '未在 .dev.vars 找到 VOICE_TRUST_SECRET；ZFSN-LocalToken 将无法验签 localSession。'
}

Install-ZfService -Name 'ZFSN-AI-Gateway' `
  -DisplayName 'ZFSN AI Gateway' `
  -Description 'ZFSN 本地 AI 网关（127.0.0.1:8787）' `
  -Application $Node `
  -Arguments @('--no-warnings', (Join-Path $Root 'local-ai\server.mjs')) `
  -WorkingDirectory (Join-Path $Root 'local-ai') `
  -LogName 'ai-gateway'

Install-ZfService -Name 'ZFSN-LiveKit' `
  -DisplayName 'ZFSN LiveKit' `
  -Description 'ZFSN 本机 LiveKit 媒体服务器（127.0.0.1:7880）' `
  -Application (Join-Path $Root 'tools\livekit\livekit-server.exe') `
  -Arguments @('--config', (Join-Path $Root 'tools\livekit\livekit.yaml')) `
  -WorkingDirectory (Join-Path $Root 'tools\livekit') `
  -LogName 'livekit'

$localTokenArgs = @{
  Name = 'ZFSN-LocalToken'
  DisplayName = 'ZFSN LocalToken'
  Description = 'ZFVoice 本机回环 LiveKit 令牌签发（127.0.0.1:7882，不经过 Cloudflare）'
  Application = $Node
  Arguments = @('--no-warnings', (Join-Path $Root 'tools\livekit\local-token-server.mjs'))
  WorkingDirectory = (Join-Path $Root 'tools\livekit')
  LogName = 'local-token'
}
if ($localTrustSecret) { $localTokenArgs.Environment = "VOICE_TRUST_SECRET=$localTrustSecret" }
Install-ZfService @localTokenArgs

if (Test-Path -LiteralPath $Ollama) {
  Install-ZfService -Name 'ZFSN-Ollama' `
    -DisplayName 'ZFSN Ollama' `
    -Description 'ZFSN 本机 Ollama 模型运行时（127.0.0.1:11434）' `
    -Application $Ollama `
    -Arguments @('serve') `
    -WorkingDirectory (Split-Path $Ollama) `
    -LogName 'ollama' `
    -Environment "OLLAMA_MODELS=$OllamaModels"
} else {
  Write-Warning "未找到 Ollama：$Ollama，跳过 ZFSN-Ollama。"
}

Install-ZfService -Name 'ZFSN-Cloudflared-AI' `
  -DisplayName 'ZFSN Cloudflared AI' `
  -Description '把本机 AI 网关暴露为 ai.zfsnnb.dpdns.org 的 Cloudflare 隧道' `
  -Application $cloudflaredAi `
  -Arguments @('tunnel', '--no-autoupdate', '--config', $cloudflaredConfig, 'run') `
  -WorkingDirectory 'D:\ZFSN-server\cloudflared' `
  -LogName 'cloudflared-ai'

Install-ZfService -Name 'ZFSN-Cloudflared-Voice' `
  -DisplayName 'ZFSN Cloudflared Voice' `
  -Description '把本机 LiveKit 信令暴露为 voice.zfsnnb.dpdns.org 的 Cloudflare 隧道' `
  -Application $cloudflaredVoice `
  -Arguments @('tunnel', '--no-autoupdate', '--config', (Join-Path $Root 'tools\livekit\named-tunnel.yml'), 'run', 'zf-voice') `
  -WorkingDirectory (Join-Path $Root 'tools\livekit') `
  -LogName 'cloudflared-voice'

Write-Host ''
Write-Host '服务已安装。启动顺序：先 LiveKit / AI 网关，再两个隧道。'
# 开机时保证依赖顺序：Ollama → AI 网关 → AI 隧道；LiveKit → 语音隧道。
if (Get-Service -Name 'ZFSN-Ollama' -ErrorAction SilentlyContinue) {
  sc.exe config ZFSN-AI-Gateway depend= ZFSN-Ollama | Out-Null
}
sc.exe config ZFSN-Cloudflared-AI depend= ZFSN-AI-Gateway | Out-Null
sc.exe config ZFSN-Cloudflared-Voice depend= ZFSN-LiveKit | Out-Null
sc.exe config ZFSN-LocalToken depend= ZFSN-LiveKit | Out-Null
Get-Service ZFSN-* | Select-Object Name, Status, StartType | Format-Table -AutoSize

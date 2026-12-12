# =====================================================================
#  ZFSN 一键启动：本地 AI 网关 + Cloudflare 隧道 + 语音后端
#  由桌面「ZF语音-自建语音后端.bat」调用。
#
#  启动顺序：
#    1. 本地 AI 网关（127.0.0.1:8787）—— AI Hub 的执行端
#    2. Cloudflare 隧道（ai.zfsnnb.dpdns.org）—— 把 AI 网关暴露给线上站点
#    3. 语音固定域名（首次运行时配置一次，之后跳过）
#    4. 语音后端（LiveKit + 语音专用命名隧道）—— 前台运行，关窗即停
#
#  为什么第 3 步存在：语音的「加入频道」要经过信令隧道，临时
#  trycloudflare 域名每次重启都会变、而且要多绕一跳，加入要 3–6 秒。
#  配成固定域名的命名隧道后域名不再变，后台记录也不用每次手改
#  （start-selfhost.bat 里的 ZF_SYNC_D1 会自动写回 D1）。
#
#  AI 网关与 AI 隧道启动后会留在后台；语音后端保持前台，
#  这样关闭本窗口只会停止语音，不会把站点的 AI 一起停掉。
# =====================================================================
param([switch]$SkipVoice)
$ErrorActionPreference = "Continue"

# 保证 chcp / tasklist / find 等系统命令可用（某些精简 PATH 环境会缺 System32）
$env:PATH = "$env:SystemRoot\System32;$env:SystemRoot;" + $env:PATH

# Windows PowerShell 5.1 的 HttpWebRequest 默认可能还在用 TLS 1.0/1.1，
# 访问 Cloudflare（只收 TLS 1.2+）会一直超时。这里显式抬到 TLS 1.2。
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch { }

$SiteRoot  = "D:\ZFSNwebsite"
$AiDir     = Join-Path $SiteRoot "local-ai"
$AiHealth  = "http://127.0.0.1:8787/health"
$AiPublic  = "https://ai.zfsnnb.dpdns.org/health"
$AiLogDir  = Join-Path $AiDir "logs"

$CfExe     = "D:\ZFSN-server\cloudflared\cloudflared.exe"
$CfCfg     = "C:\Users\Administrator\.cloudflared\config.yml"
$CfDir     = Split-Path -Parent $CfExe
$CfErr     = Join-Path $CfDir "cf_err.log"

$VoiceBat  = Join-Path $SiteRoot "tools\livekit\start-selfhost.bat"
$VoiceMjs  = Join-Path $SiteRoot "tools\livekit\voice-media-server.mjs"
$TunnelEnv = Join-Path $SiteRoot "tools\livekit\tunnel.env"

function Write-Step([string]$n, [string]$text) {
    Write-Host ""
    Write-Host ("[" + $n + "] " + $text) -ForegroundColor Cyan
}
function Write-Ok([string]$text)   { Write-Host ("  [OK] " + $text) -ForegroundColor Green }
function Write-Warn([string]$text) { Write-Host ("  [!]  " + $text) -ForegroundColor Yellow }
function Write-Err([string]$text)  { Write-Host ("  [X]  " + $text) -ForegroundColor Red }
function Write-Info([string]$text) { Write-Host ("       " + $text) -ForegroundColor DarkGray }

# 用 HttpWebRequest 并显式清空代理：既避免系统代理把 127.0.0.1 /
# Cloudflare 请求带偏，也给每次探测设置硬超时，防止卡住整个启动流程。
function Test-Url([string]$url) {
    try {
        $req = [System.Net.HttpWebRequest]::Create($url)
        $req.Proxy = $null
        $req.Method = "GET"
        $req.Timeout = 3000
        $req.ReadWriteTimeout = 3000
        $req.AllowAutoRedirect = $true
        $req.Headers.Add("Cache-Control", "no-cache")
        $resp = $req.GetResponse()
        $code = [int]$resp.StatusCode
        $resp.Close()
        return ($code -ge 200 -and $code -lt 400)
    } catch {
        return $false
    }
}

function Wait-Url([string]$url, [int]$seconds) {
    $deadline = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $deadline) {
        if (Test-Url $url) { return $true }
        Start-Sleep -Milliseconds 800
    }
    return $false
}

# LiveKit 的 `/` 会返回 404（它只认 /rtc/*），Test-Url 要求 <400，
# 所以「语音是否已在跑」不能靠 HTTP 判断，直接探端口。
function Test-Port([string]$targetHost, [int]$port, [int]$timeoutMs = 1200) {
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $iar = $client.BeginConnect($targetHost, $port, $null, $null)
        $ok = $iar.AsyncWaitHandle.WaitOne($timeoutMs)
        if ($ok -and $client.Connected) { $client.Close(); return $true }
        $client.Close()
        return $false
    } catch {
        return $false
    }
}

function Get-NodeExe() {
    $exe = "C:\Program Files\nodejs\node.exe"
    if (Test-Path -LiteralPath $exe) { return $exe }
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

Write-Host ""
Write-Host "  ============================================" -ForegroundColor DarkCyan
Write-Host "     ZFSN 一键启动：AI 网关 + 隧道 + 语音" -ForegroundColor White
Write-Host "  ============================================" -ForegroundColor DarkCyan

# 已经装成 Windows 服务时，直接拉起服务即可；不要再手工 Start-Process，
# 否则会和 NSSM 抢 8787 / 7880 端口，甚至起出两份 cloudflared。
$ServiceNames = @('ZFSN-AI-Gateway', 'ZFSN-LiveKit', 'ZFSN-Cloudflared-AI', 'ZFSN-Cloudflared-Voice')
$Installed = @(Get-Service -Name $ServiceNames -ErrorAction SilentlyContinue)
if ($Installed.Count -eq $ServiceNames.Count) {
    Write-Step "服务模式" "检测到 ZFSN 系统服务，直接启动"
    $ollamaSvc = Get-Service -Name 'ZFSN-Ollama' -ErrorAction SilentlyContinue
    if ($ollamaSvc -and $ollamaSvc.Status -ne 'Running') { Start-Service -Name 'ZFSN-Ollama' -ErrorAction SilentlyContinue }
    foreach ($svc in $Installed) {
        if ($svc.Status -ne 'Running') {
            Write-Host ("       启动 " + $svc.Name + " ...") -ForegroundColor Gray
            Start-Service -Name $svc.Name -ErrorAction SilentlyContinue
        } else {
            Write-Ok ($svc.Name + " 已运行")
        }
    }
    if (Wait-Url $AiHealth 25) { Write-Ok "AI 网关已就绪" } else { Write-Warn "AI 网关尚未响应，请查看服务日志" }
    if (Wait-Url $AiPublic 25) { Write-Ok "AI 公网隧道已就绪" } else { Write-Warn "AI 公网隧道尚未就绪，稍等片刻" }
    if (Test-Port "127.0.0.1" 7880) { Write-Ok "LiveKit 已就绪" } else { Write-Warn "LiveKit 尚未监听 7880" }
    Write-Info "服务日志：D:\ZFSNwebsite\tools\services\logs"
    Write-Info "管理命令：Get-Service ZFSN-* / Restart-Service ZFSN-LiveKit"
    exit 0
}

# ── 1. 本地 AI 网关 ────────────────────────────────────────────────
Write-Step "1/4" "本地 AI 网关（127.0.0.1:8787）"

if (Test-Url $AiHealth) {
    Write-Ok "已经在运行，跳过启动"
} else {
    # 端口被占着但健康检查失败：多半是上次异常退出留下的僵进程
    $listener = Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($listener) {
        Write-Warn ("8787 被 PID " + $listener.OwningProcess + " 占用但健康检查失败，先结束该进程")
        Stop-Process -Id $listener.OwningProcess -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 1
    }

    $nodeExe = Get-NodeExe

    if (-not $nodeExe -or -not (Test-Path -LiteralPath $nodeExe)) {
        Write-Err "找不到 Node.js，无法启动 AI 网关"
        Write-Info "请先安装 Node.js 22+，或确认 C:\Program Files\nodejs\node.exe 存在"
    } else {
        New-Item -ItemType Directory -Force -Path $AiLogDir | Out-Null
        $outLog = Join-Path $AiLogDir "gateway.out.log"
        $errLog = Join-Path $AiLogDir "gateway.err.log"
        Write-Host ("       启动：" + $nodeExe + " server.mjs") -ForegroundColor Gray
        Start-Process -FilePath $nodeExe `
            -ArgumentList "server.mjs" `
            -WorkingDirectory $AiDir `
            -WindowStyle Hidden `
            -RedirectStandardOutput $outLog `
            -RedirectStandardError $errLog | Out-Null

        if (Wait-Url $AiHealth 20) {
            Write-Ok "AI 网关已就绪"
        } else {
            Write-Err "AI 网关 20 秒内没有响应"
            Write-Info ("请查看日志：" + $errLog)
        }
    }
}

# ── 2. Cloudflare 隧道（AI 域名） ──────────────────────────────────
Write-Step "2/4" "Cloudflare 隧道（ai.zfsnnb.dpdns.org）"

if (Test-Url $AiPublic) {
    Write-Ok "公网已经可达，跳过启动"
} elseif (-not (Test-Path -LiteralPath $CfExe)) {
    Write-Err ("找不到 cloudflared：" + $CfExe)
} elseif (-not (Test-Path -LiteralPath $CfCfg)) {
    Write-Err ("找不到隧道配置：" + $CfCfg)
} else {
    # 只关注使用全局 config.yml 的 AI 隧道进程；语音专用隧道用的是
    # tools\livekit\quick-tunnel.yml，不能误杀。
    $stale = @(Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -match 'config\.yml' })

    $probe = $AiPublic + "?t=" + [DateTimeOffset]::Now.ToUnixTimeSeconds()
    $needStart = $true

    if ($stale.Count -gt 0) {
        # 有进程但公网探测失败：可能只是边缘抖动，先等 8 秒复检，
        # 避免每次运行都把刚连上的健康隧道重启一遍。
        Write-Warn ("检测到 AI 隧道进程 PID " + ($stale.ProcessId -join ",") + "，但公网探测失败；等待 8 秒复检…")
        if (Wait-Url $probe 8) {
            Write-Ok "隧道其实已经恢复，保留现有进程"
            $needStart = $false
        } else {
            foreach ($p in $stale) {
                Write-Warn ("隧道确认未连通，结束旧进程 PID " + $p.ProcessId)
                Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
            }
            Start-Sleep -Milliseconds 800
        }
    }

    if ($needStart) {
        $cfOut = Join-Path $CfDir "cf_out.log"
        Write-Host "       启动：cloudflared tunnel --config config.yml run" -ForegroundColor Gray
        Start-Process -FilePath $CfExe `
            -ArgumentList @("tunnel", "--config", $CfCfg, "run") `
            -WorkingDirectory $CfDir `
            -WindowStyle Hidden `
            -RedirectStandardOutput $cfOut `
            -RedirectStandardError $CfErr | Out-Null

        Write-Host "       等待 Cloudflare 边缘就绪（最多 20 秒）…" -ForegroundColor Gray
        if (Wait-Url $probe 20) {
            Write-Ok "隧道已通，AI Hub 可以连接"
        } else {
            Write-Warn "隧道还没在边缘生效，AI 隧道会在后台继续连接"
            Write-Info ("稍等十几秒刷新 AI Hub 即可；日志：" + $CfErr)
        }
    }
}

# ── 3. 语音固定域名（首次配置一次） ───────────────────────────────
Write-Step "3/4" "语音固定域名（命名隧道）"

if ($SkipVoice) {
    Write-Info "已指定 -SkipVoice：跳过语音链路配置。"
} elseif (Test-Path -LiteralPath $TunnelEnv) {
    $fixedHost = ""
    foreach ($line in (Get-Content -LiteralPath $TunnelEnv -ErrorAction SilentlyContinue)) {
        if ($line -match '^\s*ZF_TUNNEL_HOST\s*=\s*(.+?)\s*$') { $fixedHost = $Matches[1] }
    }
    if ($fixedHost) { Write-Ok ("已配置：https://" + $fixedHost + "（重启不变，后台记录会自动同步）") }
    else { Write-Ok "已配置命名隧道（tunnel.env 存在）" }
} elseif (-not (Test-Path -LiteralPath $VoiceMjs)) {
    Write-Warn ("找不到 " + $VoiceMjs + "，跳过固定域名配置")
} else {
    $nodeExe = Get-NodeExe
    if (-not $nodeExe) {
        Write-Err "找不到 Node.js，无法配置固定域名（语音仍会用临时隧道启动）"
    } else {
        Write-Info "还没有固定域名。现在配一次，以后重启不用再动："
        Write-Info "  · 浏览器会打开一次 Cloudflare 授权（已授权过则跳过）"
        Write-Info "  · 然后输入要用的域名，例如 voice.zfsnnb.dpdns.org"
        Write-Info "想先用临时域名跑：按 Ctrl+C 退出，然后单独运行 tools\livekit\start.bat。"
        Write-Host ""
        & $nodeExe --no-warnings $VoiceMjs tunnel
        Write-Host ""
        if (Test-Path -LiteralPath $TunnelEnv) { Write-Ok "固定域名配置完成" }
        else { Write-Warn "没有生成 tunnel.env，本次仍按临时隧道启动（不影响使用）" }
    }
}

# ── 4. 语音后端（前台运行） ────────────────────────────────────────
Write-Step "4/4" "语音后端（LiveKit + 语音隧道）"

if ($SkipVoice) {
    Write-Info "已指定 -SkipVoice：本次只启动 AI 网关与隧道，不启动语音。"
} elseif (-not (Test-Path -LiteralPath $VoiceBat)) {
    Write-Err ("找不到语音启动脚本：" + $VoiceBat)
} elseif (Test-Port "127.0.0.1" 7880) {
    Write-Ok "语音后端已经在运行（7880），跳过启动"
    Write-Info "要重启语音：先关掉原来的语音窗口，再运行本脚本。"
} else {
    Write-Info "语音保持前台运行；关闭窗口或 Ctrl+C 只会停止语音。"
    Write-Info "AI 网关和 AI 隧道会继续留在后台，不影响站点 AI。"
    Write-Host ""

    & $VoiceBat

    Write-Host ""
    Write-Host "  语音后端已退出。" -ForegroundColor Yellow
    Write-Host "  AI 网关与 Cloudflare 隧道仍在后台运行。" -ForegroundColor DarkGray
    Write-Host ("  AI 日志：" + (Join-Path $AiLogDir "gateway.*.log")) -ForegroundColor DarkGray
    Write-Host ("  隧道日志：" + $cfErr) -ForegroundColor DarkGray
}

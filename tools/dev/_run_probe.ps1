param([string]$Script = "tools/dev/check_mc_full.cjs")
$ErrorActionPreference = "Continue"
taskkill /F /IM msedge.exe 2>$null | Out-Null
Start-Sleep 1
$node = (Get-Command node).Source
$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"

# 静态服务
$serve = Start-Process -FilePath $node -ArgumentList "D:/ZFSNwebsite/tools/dev/serve.cjs","8900","D:/ZFSNwebsite" -PassThru -WindowStyle Hidden -RedirectStandardOutput "D:\ZFSNwebsite\.tmp-mc\serve.log" -RedirectStandardError "D:\ZFSNwebsite\.tmp-mc\serve.err.log"
Start-Sleep 2
try { $null = Invoke-WebRequest "http://127.0.0.1:8900/minecraft/" -UseBasicParsing -TimeoutSec 5 } catch { "serve failed: $($_.Exception.Message)"; }

# 浏览器
$b = Start-Process -FilePath $edge -ArgumentList "--headless=new","--remote-debugging-port=9401","--remote-allow-origins=*","--user-data-dir=D:\ZFSNwebsite\.tmp-mc\profile-run","--no-first-run","--hide-scrollbars","--mute-audio","--window-size=1440,900","about:blank" -PassThru -WindowStyle Hidden
for ($i = 0; $i -lt 40; $i++) { try { $null = Invoke-WebRequest "http://127.0.0.1:9401/json/version" -UseBasicParsing -TimeoutSec 2; break } catch { Start-Sleep -Milliseconds 500 } }
Start-Sleep 1

cd D:\ZFSNwebsite
$env:CDP_PORT = "9401"
$env:MC_URL = "http://127.0.0.1:8900/minecraft/"
& $node $Script 2>&1
$code = $LASTEXITCODE
taskkill /F /IM msedge.exe 2>$null | Out-Null
Stop-Process -Id $serve.Id -Force 2>$null
"--- exit $code ---"

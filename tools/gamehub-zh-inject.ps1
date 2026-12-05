# 重新给 gamehub 里 142 个游戏页插入汉化脚本标签
# 用途：重新 git clone 上游 sausi-7/games 覆盖 D:\ZFSNwebsite\gamehub 之后，
#       上游的 games/**/index.html 里没有 <script src="/site/games-zh.js">，
#       游戏内文案会退回英文。跑这个脚本一次性补回。
#
# 用法（PowerShell）：  pwsh -File D:\ZFSNwebsite\tools\gamehub-zh-inject.ps1
# 说明：标签插在 <head> 之后的第一行，必须排在 Phaser / 游戏脚本之前，
#       否则 Phaser 已经初始化，setText 补丁挂不上。

$root = Join-Path $PSScriptRoot '..\gamehub\games'
if (-not (Test-Path $root)) { Write-Error "找不到目录：$root"; exit 1 }

$tag = '<script src="/site/games-zh.js"></script>'
$patched = 0; $skipped = 0

Get-ChildItem -Path $root -Recurse -Filter index.html | ForEach-Object {
    $p = $_.FullName
    $t = [System.IO.File]::ReadAllText($p)

    if ($t -match 'games-zh\.js') { $skipped++; return }

    if ($t -match '<head>') {
        $t = [regex]::Replace($t, '<head>', "<head>`n$tag", 1)
    } elseif ($t -match '<head[^>]*>') {
        $t = [regex]::Replace($t, '(<head[^>]*>)', "`$1`n$tag", 1)
    } else {
        $skipped++; return
    }

    [System.IO.File]::WriteAllText($p, $t, (New-Object System.Text.UTF8Encoding($false)))
    $patched++
}

Write-Output "已插入：$patched 个；跳过（已存在或无 head）：$skipped 个"
Write-Output '别忘了重新部署：cd D:\ZFSNwebsite; npx wrangler deploy -c wrangler.games.toml'

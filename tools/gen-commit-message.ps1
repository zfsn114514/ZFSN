param(
  [string]$Output = "",
  [string]$Git = "git"
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

if ([string]::IsNullOrWhiteSpace($Output)) {
  $Output = Join-Path $env:TEMP "zfsn-commitmsg.txt"
}
if ([string]::IsNullOrWhiteSpace($Git)) {
  throw "Git path was not provided."
}

$stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
$changes = @(& $Git -c core.quotepath=false diff --cached --name-status)
$lines = @(
  "chore: auto commit $stamp",
  "",
  "Staged files:"
)
if ($changes.Count -eq 0) {
  $lines += "  (no file list)"
} else {
  $max = [Math]::Min($changes.Count, 40)
  for ($i = 0; $i -lt $max; $i++) {
    $lines += "  " + $changes[$i]
  }
  if ($changes.Count -gt $max) {
    $lines += "  ... and $($changes.Count - $max) more"
  }
}
$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllLines($Output, $lines, $utf8)

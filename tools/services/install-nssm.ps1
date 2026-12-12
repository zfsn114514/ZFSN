#Requires -RunAsAdministrator
<#
  安装 NSSM 到 C:\Program Files\ZFSN\nssm\nssm.exe。
  winget 的便携版会尝试在 Links 目录创建符号链接，在部分 Windows
  环境会报 "create_symlink: The handle is invalid"，所以这里直接下载
  官方 zip 并复制 win64 版本，不依赖 winget。
#>
param(
  [string]$Destination = 'C:\Program Files\ZFSN\nssm\nssm.exe'
)

$ErrorActionPreference = 'Stop'
$dir = Split-Path $Destination
New-Item -ItemType Directory -Force -Path $dir | Out-Null

if (Test-Path -LiteralPath $Destination) {
  Write-Host "NSSM 已存在：$Destination"
  exit 0
}

$zip = Join-Path $env:TEMP 'nssm-2.24.zip'
$extract = Join-Path $env:TEMP ('nssm-2.24-' + [Guid]::NewGuid().ToString('N'))
Write-Host '下载 NSSM 2.24 ...'
curl.exe -L --fail --silent --show-error 'https://nssm.cc/release/nssm-2.24.zip' -o $zip
Expand-Archive -LiteralPath $zip -DestinationPath $extract -Force
$src = Join-Path $extract 'nssm-2.24\win64\nssm.exe'
if (-not (Test-Path -LiteralPath $src)) { throw "压缩包内找不到 $src" }
Copy-Item -LiteralPath $src -Destination $Destination -Force
Remove-Item -LiteralPath $extract -Recurse -Force -ErrorAction SilentlyContinue
Write-Host "已安装：$Destination"

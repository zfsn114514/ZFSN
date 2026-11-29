$ErrorActionPreference = 'Stop'
$secret = Read-Host 'Paste the same random AI_BRIDGE_SECRET configured in the Cloudflare Worker'
if ($secret.Length -lt 32) { throw 'Secret must be at least 32 characters.' }
$siteOrigin = Read-Host 'Website origin (default https://www.zfsnnb.dpdns.org)'
if ([string]::IsNullOrWhiteSpace($siteOrigin)) { $siteOrigin = 'https://www.zfsnnb.dpdns.org' }
$model = Read-Host 'Ollama model name (default llama3.2)'
if ([string]::IsNullOrWhiteSpace($model)) { $model = 'llama3.2' }
$systemPrompt = Read-Host 'Default persona system prompt (default You are a helpful assistant.)'
if ([string]::IsNullOrWhiteSpace($systemPrompt)) { $systemPrompt = 'You are a helpful assistant.' }
$imageDirsRaw = Read-Host 'Optional approved image directories, separated by semicolons (example D:\AI\Generated;D:\ComfyUI\output)'
$imageDirs = @(); if (-not [string]::IsNullOrWhiteSpace($imageDirsRaw)) { $imageDirs = @($imageDirsRaw -split ';' | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }
$config = [ordered]@{
  host = '127.0.0.1'
  port = 8787
  dataDir = 'D:/ZFSN-AI-data'
  ollamaUrl = 'http://127.0.0.1:11434'
  bridgeSecret = $secret
  siteOrigin = $siteOrigin.TrimEnd('/')
  imageDirs = $imageDirs
  personas = @(@{ id = 'default'; name = 'ZFSN 助手'; description = '本地 AI 助手'; model = $model; systemPrompt = $systemPrompt; public = $true; enabled = $true; toolPermissions = @('search_local_images','send_image_to_user','search_local_files','get_file_info','get_system_status') })
}
$config | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'config.json') -Encoding utf8
Write-Host 'Local AI config written. Keep this secret out of Git and backups shared with others.'
Write-Host 'Configure the matching Worker secret with: npx wrangler secret put AI_BRIDGE_SECRET'

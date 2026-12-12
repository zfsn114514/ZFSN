# ZF语音聊天附件 · 本机后端（可选）

默认情况下附件落在 Cloudflare Worker 已有的 `MEDIA` KV（开箱即用，单文件上限 8 MB）。
如果你要求文件真正保存在自己的电脑上，启用本目录的轻量 HTTP 服务，并用现有的
Cloudflare Named Tunnel 暴露 `/voice-files/*`。

## 1. 启动本机服务

```powershell
cd D:\ZFSNwebsite
$env:VOICE_FILE_SECRET = "换成一串随机长密码"
node tools/voice-files/server.mjs
```

- 监听 `127.0.0.1:8791`，文件写到 `tools/voice-files/data/`（已在 `.gitignore`）。
- `VOICE_FILE_PORT` 可改端口，`VOICE_FILE_DIR` 可改存储目录。
- 单文件硬上限 8 MB，与 Worker 校验一致；请求必须带 `X-Voice-Secret`。

## 2. Cloudflare Tunnel ingress

`tools/livekit/voice-media-server.mjs tunnel` 生成的 `named-tunnel.yml` 已自动包含
`/voice-files/*` → `127.0.0.1:8791` 这条规则（排在 LiveKit 根 hostname 之前）。
已有旧配置的话，重新执行一次隧道生成命令，或手工合并成：

```yaml
ingress:
  - hostname: voice.zfsnnb.dpdns.org
    path: /voice-files/*
    service: http://127.0.0.1:8791
  - hostname: voice.zfsnnb.dpdns.org
    service: http://127.0.0.1:7880
  - service: http_status:404
```

> 临时 `trycloudflare.com` 隧道只能映射一个服务，无法同时暴露 LiveKit 与附件；
> 要本机存储请使用 Named Tunnel。只使用 KV 时不需要改隧道，`/voice-files/*`
> 即使没人监听也只影响附件，不影响语音信令。

## 3. Worker secrets

```bash
npx wrangler secret put VOICE_FILE_BASE
# 填 https://voice.zfsnnb.dpdns.org/voice-files
npx wrangler secret put VOICE_FILE_SECRET
# 与本机 VOICE_FILE_SECRET 完全一致
```

设置后 Worker 的上传/下载会转发到本机；删除 `VOICE_FILE_BASE` 即自动回落到 KV。
若本机服务没开或隧道没配好，上传会返回 500、下载会返回 502，不会静默写到别处。

## 4. 链路

```text
浏览器 ──POST /api/voice/files（Cookie + FormData）──> Worker
  Worker：登录态 → 频道可见性 → 8MB → MIME + 魔数
  Worker ──POST /voice-files/upload（X-Voice-Secret + 原始字节）──> 本机 8791
  本机：写 tools/voice-files/data/<id>.bin
  Worker：在 MEDIA KV 只写元数据（channelId/name/type/size/storage=local）
浏览器 ──GET /api/voice/files/<id>（Cookie）──> Worker
  Worker：会话 + 频道权限校验 ──GET /voice-files/file/<id>──> 本机
  本机：返回文件流（支持 Range）
```

聊天消息只携带 `{id,name,size,type,url}`，`url` 由服务端按 id 生成，不接受客户端外链。

@echo off
rem ZFVoice local loopback LiveKit token issuer (127.0.0.1:7882)
rem Runs alongside ZFSN-LiveKit; no Cloudflare involved for joining channels.
cd /d "D://ZFSNwebsite//tools//livekit"
"C://Program Files//nodejs//node.exe" --no-warnings local-token-server.mjs

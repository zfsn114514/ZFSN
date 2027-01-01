@echo off
rem ZFVoice local loopback LiveKit token issuer (127.0.0.1:7882)
rem Runs alongside ZFSN-LiveKit; no Cloudflare involved for joining channels.
rem Trust secret is read from env VOICE_TRUST_SECRET, server.json, or ..\..\.dev.vars.
rem POST /token requires a signed localSession from the site (no self-claimed identity).
cd /d "D://ZFSNwebsite//tools//livekit"
"C://Program Files//nodejs//node.exe" --no-warnings local-token-server.mjs

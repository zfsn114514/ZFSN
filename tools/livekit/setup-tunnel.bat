@echo off
REM =====================================================================
REM  ZF Voice - one-time setup: turn the random trycloudflare domain into a
REM  named tunnel with a FIXED domain (voice.example.com).
REM
REM  Why: signaling (join / token / LiveKit handshake) goes through this
REM  tunnel. A quick tunnel costs ~250 ms RTT + ~450 ms TLS per connection,
REM  so joining used to take 3-6 s. With a fixed named tunnel it drops to
REM  roughly 1.5 s, and the domain never changes on restart.
REM
REM  This script is interactive: it opens the browser once for Cloudflare
REM  authorization, then asks for the tunnel name and the fixed hostname.
REM  Media (audio) still goes direct over UDP - it never passes the tunnel.
REM
REM  Keep this file ASCII-only (batch files use the OEM codepage).
REM =====================================================================
chcp 65001 >nul
cd /d "%~dp0..\.."
echo.
echo   ZF Voice - named tunnel setup (fixed domain)
echo   Step 1 will open your browser: pick the zone that hosts your domain.
echo.
node --no-warnings tools/livekit/voice-media-server.mjs tunnel
echo.
pause

# ZFSN 本机后端系统服务

这些服务由 NSSM 包装，开机自动启动，异常退出自动重启。

| 服务名 | 作用 | 本机端口 |
| --- | --- | --- |
| `ZFSN-AI-Gateway` | 本地 AI 网关 | `127.0.0.1:8787` |
| `ZFSN-LiveKit` | 语音媒体服务器 | `127.0.0.1:7880`，TCP `7881`，UDP `50000-50001` |
| `ZFSN-Ollama` | 本地模型运行时 | `127.0.0.1:11434` |
| `ZFSN-Cloudflared-AI` | `ai.zfsnnb.dpdns.org` 隧道 | — |
| `ZFSN-Cloudflared-Voice` | `voice.zfsnnb.dpdns.org` 隧道 | — |

## 常用命令

```powershell
Get-Service ZFSN-*
Restart-Service ZFSN-LiveKit
Start-Service ZFSN-AI-Gateway, ZFSN-Ollama
Stop-Service ZFSN-Cloudflared-Voice
```

日志目录：`D:\ZFSNwebsite\tools\services\logs`

## 重新安装

```powershell
# 只第一次需要：把 NSSM 放到 C:\Program Files\ZFSN\nssm\nssm.exe
powershell -ExecutionPolicy Bypass -File D:\ZFSNwebsite\tools\services\install-nssm.ps1

# 注册 / 重建全部服务（会短暂停止现有服务）
powershell -ExecutionPolicy Bypass -File D:\ZFSNwebsite\tools\services\install-services.ps1
```

`install-services.ps1` 会把 Ollama 的模型目录固定到：

```text
C:\Users\Administrator\.ollama\models
```

因为服务以 `LocalSystem` 运行，不指定的话会去读
`C:\Windows\system32\config\systemprofile\.ollama` 的空模型库。

## 说明

- `ZFSN-Ollama` 接管了原来登录时启动的 `Ollama.lnk`；原快捷方式已改名为
  `Ollama.lnk.disabled`，避免用户登录后再起一份 `ollama serve` 抢占 11434。
- Cloudflare Tunnel 只承载 HTTP/WebSocket 信令，不承载 WebRTC 的 UDP 媒体。
  远程用户要听到声音，路由器仍需把 LiveKit 的 TCP `7881` 和 UDP `50000-50001`
  映射到本机；本机用户访问公网域名时还会经过 Cloudflare 边缘。
- 旧的手工脚本 `tools\start-all-services.ps1` 已改为：检测到这些服务时只负责
  `Start-Service`，不会再手工拉起第二份进程。

# ZFSN Local AI gateway

绑定 `127.0.0.1`，数据落在站外的 SQLite（默认 `D:/ZFSN-AI-data`）。它是 AI Hub 的本地执行端，只通过 Cloudflare Tunnel 给同站点前端使用。

## 模型从哪里来

站长在网站后台 **/admin →「AI 设置」** 里选择：

- 后端类型：`OpenAI 兼容接口` 或 `本机 Ollama`（也可以关闭）
- 接口地址、API Key
- **LLM 模型**（普通文字对话）
- **VLM 模型**（用户发图片时的看图理解，可留空关闭）

配置保存在 Cloudflare D1（`config` 表，`k = ai_api`）。本服务用 `bridgeSecret` 请求站点的 `GET /api/ai/settings` 读取同一份配置，缓存 60 秒；后台改完最多一分钟自动生效，不用重启。

站点暂时不可达、或本地没配 `siteOrigin` / `bridgeSecret` 时，回落到 `config.json` 的 `ollamaUrl` + `model`，老部署照旧能用。

## 两种上游协议

| 模式 | 对话 | 模型列表 |
| --- | --- | --- |
| `openai` | `POST {baseUrl}/chat/completions`（SSE 流式，带 `Authorization: Bearer`） | `GET {baseUrl}/models` |
| `ollama` | `POST {baseUrl}/api/chat`（NDJSON 流式） | `GET {baseUrl}/api/tags` |

`baseUrl` 填到 `/v1` 或根路径即可，后台保存时会自动去掉多余的 `/chat/completions`、`/api/chat` 后缀。

## 看图流程

1. 用户在 AI Hub 粘贴/拖入图片 → 上传到 `/api/files`。
2. 消息里带 `attachments`，服务先用 **VLM** 生成图片描述（OpenAI 走 `image_url` data URL，Ollama 走 `images` base64）。
3. 描述以 `[附图理解]` 的形式注入 LLM 上下文，并存进该条消息的 `meta`，后续多轮仍能引用。
4. 没配 VLM 时直接报「管理员尚未配置 VLM 模型」，不会悄悄丢掉图片。

## Setup

1. Node.js 22 或更新（用到内置 `node:sqlite`）。
2. PowerShell 运行 `./local-ai/setup.ps1`，输入与 Cloudflare 同一个随机密钥。
3. `npx wrangler secret put AI_BRIDGE_SECRET`（≥32 位，必须和本地 `bridgeSecret` 完全一致）。没配时后台会提示「网关密钥尚未配置」。
4. `siteOrigin` 填线上站点源（如 `https://www.zfsnnb.dpdns.org`），Tunnel 的 AI 主机名指向 `http://127.0.0.1:8787`。
5. 用 Ollama 模式时先启动 Ollama（端口不要加进 Tunnel ingress）。
6. `npm run ai:local` 或 `local-ai/start.bat` 启动。

AI 主机名需要 HTTPS，浏览器 cookie 才是 Secure 的；CORS 只放行 `siteOrigin`。Worker 签发的身份断言 60 秒过期、只能用一次。

## 浏览器登录链路

1. AI Hub 先检查本地网关 `/health`。
2. 浏览器读取线上 Worker 的 `GET /api/voice/me`；未登录、游客或禁用用户不能继续。
3. 已登录用户请求 `POST /api/voice/ai-assertion`，Worker 用 `AI_BRIDGE_SECRET` 签发 60 秒、一次性使用的短时断言。
4. 前端把断言提交到网关 `POST /auth/exchange`，网关校验后下发 HttpOnly `zfsn_ai_sid` Cookie；浏览器不保存 AI 凭据。
5. 后续会话、人格、消息、附件和停止生成都走该 Cookie；写操作的 Origin 必须等于 `siteOrigin`。

## 验证

```powershell
npm run ai:test:all
npm run voice:test:all
```

覆盖：Worker 断言签发、网关兑换、断言一次性使用、会话、人格、会话归属、会话改名/删除、Origin 校验、SSE 心跳、OpenAI 流式对话、VLM 看图、D1 配置读写与桥接密钥。

## 人格管理（/admin → AI 设置 → 人格管理）

人格存在本地网关的 SQLite 里，站长在网站后台就能增删改：

- 新增 / 编辑：名称、简介、System Prompt、公开 / 启用、工具权限（勾选的工具才会下发给模型）。
- **每人格单独指定模型**：人格表里的 `model` 字段生效；留空或 `auto` 才用后台全局 LLM。填的名字要能被当前后端提供（Ollama 模型列表或 OpenAI 兼容 `/models`）。
- 删除人格会同时清掉绑定它的会话与消息（这些会话删掉后本来也永远不可用），返回 `removedConversations`。
- 人格 ID 不再要求纯十六进制，`config.json` 里种下的 `zfsn-assistant` 这类 ID 也能改名 / 删除。

链路：浏览器只调 Worker 的 `/api/admin/ai-personas`（管理员 Token）→ Worker 用 `AI_BRIDGE_SECRET` 转发到网关 `/api/admin/personas`。网关对带正确桥接密钥的请求等同管理员（再叠加 Origin 校验），浏览器始终拿不到网关密钥。网关地址是本机回环地址时 Cloudflare 打不到，面板会直接提示换成 Tunnel 域名。

## 当前边界

已实现：健康检查、身份兑换、SQLite 持久化（每日备份保留 7 份）、人格读取与后台管理（增删改 + 每人格模型 + 工具权限）、会话与消息、会话改名/删除、双协议流式对话、VLM 看图、上传/下载、图片索引与检索、停止生成、写操作 Origin 校验、SSE 15 秒心跳。

对话附件只接受 PNG / JPEG / WebP 图片；后端图片附件限制 8 MB，前端队列最多暂存 8 张。

还没做：工具审批、限流细化、上传文件安全扫描、Tunnel 自动化。在这些项评审完成前，不要把本服务直接暴露到公网。

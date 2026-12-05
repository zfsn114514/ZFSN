# ZFSN 个人主页

基于 **Cloudflare Worker + D1 + KV** 的个人站点，包含作品展示、留言、ZF 语音、AI Hub 与后台管理。Worker 同时负责静态资源和 `/api/*` 接口；本地 Node 网关为 AI Hub 提供模型对话、图片理解、人格和工具调用。

## 功能概览

- **站点内容**：作品列表与详情、留言板、点赞、评论、相册分类/文件夹/照片上传、后台头像库与正方形裁剪、媒体上传与访问统计。
- **后台管理**：管理员登录、作品/留言维护、站点外观、AI 配置、人格管理、AI 会话浏览。
- **ZF 语音**：注册/登录、验证码、邀请码、访客/普通用户/管理员角色、房间信令与实时媒体降级链路。
- **AI Hub**：语音身份兑换网关会话、人格固定对话、SSE 流式回复、图片附件、VLM 看图、表情包/图片检索、停止生成。
- **AI 站点工具**：管理员可授权 AI 浏览作品；明确要求后，AI 可按模糊描述挑选作品，并以当前人格名点赞或评论。
- **本地 AI 网关**：SQLite 持久化人格、会话、消息和附件；支持 OpenAI 兼容接口与本机 Ollama 两种上游。

## 目录结构

```text
├── src/                     # Cloudflare Worker 后端
│   ├── index.js             # Worker 入口、静态资源、API 路由
│   ├── lib.js               # 会话、密码、限流、时间、归属地等公共工具
│   ├── media.js             # 媒体校验、KV 分片读写与 Range 访问
│   ├── gallery.js           # 相册分类、文件夹、照片与私密访问控制
│   ├── site-avatars.js      # 后台头像库：历史头像留存、选择与删除
│   ├── ai-settings.js       # AI 配置、人格代理、AI 站点写操作桥接
│   ├── voice-auth.js        # ZF 语音认证、邀请码、验证码与断言签发
│   ├── voice-core.js        # 语音房间、会话与设置核心逻辑
│   ├── voice-room.js        # WebSocket / Durable Object 房间信令
│   └── voice-realtime.js    # 实时媒体、SFU/TURN/LiveKit 适配
├── admin/                   # 后台管理页面
├── voice/                   # ZF 语音前端页面与客户端脚本
├── ai/                      # AI Hub 前端页面、样式与脚本
├── local-ai/                # 本地 AI 网关（Node 22 + SQLite）
├── schema/                  # D1 建表与迁移 SQL
├── tests/                   # 后端、认证、AI 与链路回归测试
├── tools/                   # 部署迁移、开发预览、自检与维护脚本
├── wrangler.toml            # Worker、D1、KV、DO 与公开变量配置
├── index.html               # 主站页面
└── DEPLOY.md                # Cloudflare 迁移与部署详细说明
```

## 环境要求

- Node.js 22 或更新版本（本地 AI 网关使用内置 `node:sqlite`）。
- npm，仅用于安装 Wrangler 和运行测试/脚本。
- Cloudflare 账号：Worker、D1、KV；语音多人通话还需要对应的 Realtime/SFU 配置。
- 本机 AI 可选：Ollama 与所需 LLM/VLM 模型；也可以在后台配置 OpenAI 兼容接口。

## 本地开发

```powershell
# 安装 Wrangler 等开发依赖
npm install

# Worker 本地预览
npm run dev

# 语音完整本地预览（含本地 Worker 模拟环境）
npm run voice:dev

# 启动本地 AI 网关
npm run ai:local
```

本地 AI 网关配置见 `local-ai/config.example.json`；真实 `local-ai/config.json` 不进入 Git。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 启动 Wrangler 本地 Worker。 |
| `npm run deploy` | 部署 Worker 到 Cloudflare。 |
| `npm run ai:local` | 启动本地 AI 网关。 |
| `npm run ai:test` | 本地 AI 网关基础 API 测试。 |
| `npm run ai:test:openai` | OpenAI/Ollama 兼容后端、VLM 与附件历史测试。 |
| `npm run ai:test:settings` | AI 设置鉴权、掩码、桥接密钥、人格代理测试。 |
| `npm run ai:test:all` | AI 网关、OpenAI/VLM、设置、相册与断言链路全量测试。 |
| `npm run gallery:test` | 相册分类、文件夹、上传与私密隔离测试。 |
| `npm run avatar:test` | 后台头像库上传、列表、选择与删除测试。 |
| `npm run voice:test` | ZF 语音认证基础回归。 |
| `npm run voice:test:all` | 语音入口、会话、自测、E2E、UI 与 AI 断言链路测试。 |
| `npm run d1:init` | 在远程 D1 执行初始建表 SQL。 |
| `npm run voice:d1` | 在远程 D1 执行语音表迁移。 |
| `npm run password -- "你的密码"` | 生成后台管理员密码哈希 SQL。 |

## 数据与存储

- **D1 (`DB`)**：作品、留言、点赞、评论、相册分类/文件夹/照片、后台头像库、管理员会话、语音用户/房间/设置、AI 配置等结构化数据。
- **KV (`MEDIA`)**：上传图片、视频和下载文件；大文件由 `src/media.js` 自动分片。
- **本地 AI SQLite**：人格、AI 会话、消息、用户附件、表情包和本地图片索引；默认数据目录见 `local-ai/config.json`。
- **静态资源**：根目录及 `assets/` 下的页面、脚本、样式和图片由 Worker 静态层直接返回；排除规则见 `.assetsignore`。

## 部署前准备

首次部署可参考 `DEPLOY.md`。主要步骤：

1. `npx wrangler login` 完成 Cloudflare 授权。
2. 创建 D1 数据库并把 `database_id` 填入 `wrangler.toml`。
3. 执行 `npm run d1:init`、语音迁移 `npm run voice:d1`、相册迁移 `npm run gallery:d1` 和头像库迁移 `npm run avatar:d1`（相关表必须建好，否则对应接口会报 `no such table`）。
4. 创建 KV 命名空间并把 `id` 填入 `wrangler.toml`。
5. 用 Wrangler Secret 写入保密值，不要提交到 Git。
6. 绑定自定义域名后验证主站、后台、语音页和 AI Hub。

## 必需与可选密钥

以下保密值使用 `npx wrangler secret put <名称>` 配置，不写进 `wrangler.toml`：

| 密钥 | 用途 |
| --- | --- |
| `AI_BRIDGE_SECRET` | Worker 与本地 AI 网关互信；至少 32 位，两侧必须一致。 |
| `TURNSTILE_SECRET_KEY` | 留言/语音 Turnstile 人机验证 Secret。 |
| `VOICE_CAPTCHA_SECRET` | 语音验证码哈希站点盐。 |
| `VOICE_ROOM_SECRET` | 语音房间 WebSocket 票据 HMAC 密钥。 |
| `REALTIME_SFU_APP_ID` / `REALTIME_SFU_APP_SECRET` | Cloudflare Realtime SFU 接入。 |
| `TURN_KEY_ID` / `TURN_KEY_API_TOKEN` | TURN 中继凭据（可选）。 |
| `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | 自建 LiveKit 高级模式凭据（可选）。 |

AI 接口地址、API Key、LLM/VLM 模型和 AI 网关地址保存在 D1 的 AI 配置中；后台读取时会对 Key 做掩码处理，浏览器不获取明文 Key。

## AI Hub 链路

1. AI Hub 读取 Worker 公开配置，确认网关地址和后端状态。
2. 前端检查语音登录态；已登录用户向 Worker 请求 60 秒、一次性使用的身份断言。
3. 断言提交给本地网关兑换 HttpOnly AI 会话 Cookie。
4. 人格、会话、消息、附件、停止生成都通过该 Cookie 访问网关。
5. 网关从 Worker 桥接配置读取模型参数，或回退到本地 `config.json`。

### 人格与工具

- 人格存在本地网关 SQLite，由后台统一增删改。
- 每个人格可配置名称、简介、System Prompt、模型、公开/启用状态、头像和工具权限。
- 工具按人格单独授权；未勾选的工具不会下发给模型。
- `site_like_work` 和 `site_comment_work` 仅管理员会话可调用；评论公开署名使用当前人格名称。
- 模糊描述先由作品检索工具匹配标题、简介和标签，AI 再选择一个或多个匹配作品操作；不能编造作品 ID。

## 安全约定

- 浏览器只持有前端会话或 HttpOnly Cookie，不保存 AI 桥接密钥。
- Worker 与网关之间用 `AI_BRIDGE_SECRET` 服务端校验；写操作再检查 Origin。
- AI 站点写接口只接受桥接密钥请求，公开浏览器不能直接调用。
- 上传文件有类型、大小和魔数校验；媒体读取走授权路径。
- 迁移产物、SQL 种子、本地密钥、日志和临时截图已在 `.gitignore` 中排除。
- 不要把 `local-ai/config.json`、KV/DO 凭据、密码哈希 SQL、LiveKit 配置或诊断截图提交到公开仓库。

## 测试与检查

```powershell
# AI 全量回归
npm run ai:test:all

# 语音认证回归
npm run voice:test

# 完整语音测试套件（部分 UI/E2E 依赖本机浏览器与环境）
npm run voice:test:all
```

修改后端后，至少运行 `npm run ai:test:all` 和 `npm run voice:test`。涉及前端页面时，再在本地 Worker 预览中检查主站、后台、语音页和 AI Hub。

## 相关文档

- `DEPLOY.md`：Cloudflare 迁移、D1/KV 初始化、密码哈希、媒体迁移与回退方案。
- `local-ai/README.md`：AI 网关模型协议、看图流程、身份兑换、人格管理与边界。
- `docs/voice-deploy.md`：语音服务部署、SFU/TURN 与降级模式说明。
- `docs/`：站点优化、语音实现计划、分析统计和功能交接记录。

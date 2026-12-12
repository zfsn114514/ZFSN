# ZF 语音第三方登录配置

已接入 **Google / Microsoft / Steam**，登录入口在 `/voice/login`。第三方账号只用于 ZF 语音普通用户，不影响 `/admin/` 管理员登录。

## 1. 回调地址

在对应平台创建 OAuth 应用时，回调/重定向地址必须一字不差地填：

| 平台 | 回调地址 |
| --- | --- |
| Google | `https://www.zfsnnb.dpdns.org/api/voice/social/google/callback` |
| Microsoft | `https://www.zfsnnb.dpdns.org/api/voice/social/microsoft/callback` |
| Steam | `https://www.zfsnnb.dpdns.org/api/voice/social/steam/callback` |

如果主站使用 apex 域名，就把 `www.` 换成实际访问域名；Cloudflare Worker 会按请求域名生成回调地址。

## 2. Cloudflare 环境变量 / Secrets

在 Cloudflare Dashboard → Workers & Pages → 主站 Worker → Settings → Variables and Secrets 添加：

### Google
- `VOICE_GOOGLE_CLIENT_ID`：Google OAuth 2.0 Client ID
- `VOICE_GOOGLE_CLIENT_SECRET`：Client Secret（建议用 Secret）

Google Cloud Console → APIs & Services → Credentials → OAuth client ID → Web application。授权重定向 URI 填上表地址。

### Microsoft
- `VOICE_MICROSOFT_CLIENT_ID`：Entra ID 应用 Client ID
- `VOICE_MICROSOFT_CLIENT_SECRET`：Client Secret（建议用 Secret）
- `VOICE_MICROSOFT_TENANT`：可选，默认 `common`；只允许单租户时填租户 ID

Microsoft Entra 应用需要 Web 平台重定向 URI，并授予 `openid`、`profile`、`email`、`User.Read` 权限。

### Steam
Steam OpenID 不需要 Client ID / Secret，默认开启。要关闭可设置：
- `VOICE_STEAM_LOGIN=0`

可选：`STEAM_API_KEY` 用来读取 Steam 昵称；不配也能登录，显示名会是「Steam 用户」。

## 3. 执行 D1 迁移

```bash
npm run voice:social:d1
# 本地
npm run voice:social:d1:local
```

对应文件：`schema/0012_voice_social.sql`。新增三张表，不改现有 `voice_users` / `voice_sessions`。

## 4. 首次登录规则

- **已有绑定**：直接登录。
- **首次 + 填了邀请码**：自动创建 ZF 语音账号并绑定。
- **首次 + 没填邀请码**：回到登录页，提示用已有账号密码登录/注册；成功后自动绑定该第三方身份，不会覆盖别人的绑定。
- 站点关闭邀请码时，首次登录可直接建号；关闭注册时只允许已绑定账号登录。
- 第三方建号不会设置可用的密码，避免出现一个无人知道的密码入口；账号仍可由管理员在后台管理。

## 5. 本地测试

```bash
npm run voice:social:test
```

测试用真实 SQLite 执行迁移，并 stub 平台网络响应，覆盖：Google 建号、邀请码消耗、pending 绑定、Microsoft 授权地址、Steam OpenID 校验、state 不匹配拒绝。

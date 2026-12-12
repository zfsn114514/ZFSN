# ZF 语音第三方登录配置

已接入 **Google / GitHub / Steam**，登录入口在 `/voice/login`。第三方账号只用于 ZF 语音普通用户，不影响 `/admin/` 管理员登录。

## 1. 回调地址

在对应平台创建 OAuth 应用时，回调/重定向地址必须一字不差地填：

| 平台 | 回调地址 |
| --- | --- |
| Google | `https://www.zfsnnb.dpdns.org/api/voice/social/google/callback` |
| GitHub | `https://www.zfsnnb.dpdns.org/api/voice/social/github/callback` |
| Steam | `https://www.zfsnnb.dpdns.org/api/voice/social/steam/callback` |

如果主站使用 apex 域名，就把 `www.` 换成实际访问域名；Cloudflare Worker 会按请求域名生成回调地址。

## 2. Cloudflare 环境变量 / Secrets

在 Cloudflare Dashboard → Workers & Pages → 主站 Worker → Settings → Variables and Secrets 添加：

### Google
- `VOICE_GOOGLE_CLIENT_ID`：Google OAuth 2.0 Client ID
- `VOICE_GOOGLE_CLIENT_SECRET`：Client Secret（建议用 Secret）

Google Cloud Console → APIs & Services → Credentials → OAuth client ID → Web application。授权重定向 URI 填上表地址。

### GitHub
GitHub → Settings → Developer settings → OAuth Apps → New OAuth App：

- Homepage URL：`https://www.zfsnnb.dpdns.org/voice/`
- Authorization callback URL：`https://www.zfsnnb.dpdns.org/api/voice/social/github/callback`

创建后把 Client ID 和 Client Secret 配到 Worker：

```bash
npx wrangler secret put VOICE_GITHUB_CLIENT_ID
npx wrangler secret put VOICE_GITHUB_CLIENT_SECRET
```

未配置时 GitHub 按钮自动隐藏，不影响 Google/Steam。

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
- **首次登录**：自动创建 ZF 语音账号并绑定，不再要求先回登录页用已有账号密码绑定。
- **邀请码**：可选。带邀请码会消耗并记录来源；不带邀请码也直接建号。
- 站点关闭注册时，首次登录仍会被拒绝；已绑定账号可以继续登录。
- 第三方建号不会设置可用的密码，避免出现一个无人知道的密码入口；账号仍可由管理员在后台管理。

## 5. 本地测试

```bash
npm run voice:social:test
```

测试用真实 SQLite 执行迁移，并 stub 平台网络响应，覆盖：Google 首次登录自动建号、邀请码可选消耗、GitHub OAuth 自动建号与邮箱读取、Steam 首次登录自动建号、已有绑定复用、state 不匹配拒绝。

## 6. 8443 本地 IIS 镜像

如果通过 `https://zfsnnb.dpdns.org:8443` 访问本地 IIS 镜像，IIS ARR 默认会把 Worker 返回的外部 302 `Location` 改写成当前 8443 域名，导致 Google/GitHub/Steam 跳到：

```text
https://zfsnnb.dpdns.org:8443/o/oauth2/v2/auth...
https://zfsnnb.dpdns.org:8443/login/oauth/authorize...
https://zfsnnb.dpdns.org:8443/openid/login...
```

这些路径在 IIS 上不存在，会返回 404。关闭 ARR 的响应头主机重写即可：

```powershell
& "$env:windir\System32\inetsrv\appcmd.exe" set config /section:system.webServer/proxy /reverseRewriteHostInResponseHeaders:false
```

该设置是服务器级的，重装 IIS 或重建 ARR 后需要重新执行。关闭后 8443 会正常跳转到 `accounts.google.com`、`github.com` 和 `steamcommunity.com`，OAuth 回调仍走规范的 443 地址。


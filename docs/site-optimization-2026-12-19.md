# ZFSN 站点工程质量基线审计报告（2026-12-19）

> 审计对象：`https://www.zfsnnb.dpdns.org/`（主站 Worker `zfsn`，Cloudflare Workers 静态资源 + D1/KV/DO）
> 审计时间：2026-12-19（UTC+8）
> 执行环境：Windows + PowerShell，Node v22.23.2；验证脚本零依赖，仅用原生 `fetch`
> 本次原则：**只读基线 + 新增基建**，不改动任何已有文件、不执行 Git 写操作、不删除文件、不引入 npm 依赖。

---

## 一、现状评估

### 1.1 架构与部署

- 主站由 Worker `zfsn` 承载：静态资源直出，`/api/*`、`/media/*` 与各 Durable Object（语音、画板、游戏匹配、ASMR）走 Worker 代码；媒体落 KV，数据落 D1。
- 游戏合集（gamehub，553MB / 3780 文件）由独立 Worker `zfsn-games` 挂在 `https://games.zfsnnb.dpdns.org/`，并在 `.assetsignore` 中排除出主站打包，避免每次部署重传半 GB。
- 部署链路：推 `main` 后 Cloudflare 自动构建；`_headers` 负责图片/哈希资源长缓存与全局安全响应头，`wrangler.toml` 的 `run_worker_first` 白名单只让少数 HTML 页面先进 Worker（用于 workers.dev → 规范域名 301）。

### 1.2 SEO 现状

- 首页 `<title>`、`meta description`、`canonical`、`og:title/description/url/image`、Twitter Card、JSON-LD（Person / WebSite / ProfilePage 三节点）均已在源码中静态输出，不依赖前端 JS 注入。
- `robots.txt` 允许全站抓取，排除 `/admin/`、`/api/`、`/media/`，并声明了 sitemap 地址。
- **缺口**：`sitemap.xml` 目前只收录 2 条 URL（首页 + `/pvz/pvz-portable`），其余独立子页面（节拍护盾、残响协议、扫雷、打字、ULB、我的世界、画板、AI Hub、战绩榜、歌词排版、fizzdoc、FNF、语音等）均未进入站点地图。
- 作品详情是 hash 路由（`/#work/<id>`），其 CreativeWork 结构化数据由前端注入，爬虫不保证执行，收录能力天然受限。

### 1.3 性能与资源现状

- 首页 HTML 约 **64.7 KB**，含 17 个 `<link>` 与 18 个 `<script>`；主站 JS/CSS 文件名多数带内容哈希，`_headers` 对哈希产物配了一年 immutable 缓存；图片 30 天、我的世界贴图 7 天、PvZ 引擎与 fizzdoc 产物一年。
- HTML 走 `public, max-age=0, must-revalidate` 协商缓存，保证改完即时生效。
- 本轮实测子页面响应时间（见第二节基线表）：多数页面 0.7–2.0s，后台 `/admin/`、歌词排版 `/lyric/`、语音 `/voice/`、fizzdoc `/fizzdoc/`、PvZ `/pvz/pvz-portable` 偏慢（2.8–16.1s），需区分冷启动与资源体积再优化。

### 1.4 游戏页体验与无障碍

- 16 个独立子页面在本轮全部探测可达；页面沿用主站深色主题与红/青配色体系。
- 本轮新增的 404 页已做基础无障碍：响应式布局、按钮可键盘聚焦、`aria-label` 导航、尊重 `prefers-reduced-motion`、`noindex` 不参与收录。
- **未覆盖**：逐屏键盘操作顺序、读屏器朗读、焦点环对比度、游戏画布内的无障碍入口尚未做专项审计，列入遗留建议。

---

## 二、基线验证结果

### 2.1 验证脚本

- 文件：`tools/dev/verify-site.cjs`
- 用法：

```bash
node tools/dev/verify-site.cjs [--base https://www.zfsnnb.dpdns.org] [--json]
```

- 检查项：
  1. 首页 200 与关键响应头：`Content-Type` 含 `charset=utf-8`、`X-Content-Type-Options: nosniff`、`Referrer-Policy`、CSP `frame-ancestors`、`Permissions-Policy`；
  2. `sitemap.xml` 中每条 URL 返回 200；
  3. 首页引用的本地 css/js 资源（`<link>`、`<script src>`）返回 200；
  4. SEO 基础项：title 长度、meta description、canonical、og:title、JSON-LD 可 `JSON.parse`；
  5. 独立子页面状态码（16 个，见下表）；
  6. 不存在路径 `/__not_found_probe__` 的返回码：200 判 FAIL（SPA 回退掩盖真实 404），3xx 判 WARN，404/410 判 PASS；
  7. 汇总 PASS / WARN / FAIL；存在 FAIL 时进程退出码非 0；`--json` 输出结构化结果。

### 2.2 两轮基线记录

**第一轮（脚本初版，线上实测）：PASS 30 / WARN 0 / FAIL 2**

| 级别 | 检查项 | 原始问题 | 复核结论 |
|---|---|---|---|
| FAIL | 首页本地资源 `assets/css/hero-type.css?v=20261213a` | `请求失败: fetch failed` | 随后用 HEAD 复测返回 **200 / text/css**，本地文件存在；判定为瞬时网络抖动（连接重置/冷启动）。脚本已对网络错误增加一次重试。 |
| FAIL | 子页面 `/gamehub/` | `/gamehub/ 返回 404` | **设计如此**：`gamehub/` 已在 `.assetsignore` 排除出主站，由独立 Worker `zfsn-games` 挂 `games.zfsnnb.dpdns.org`；主站根路径本就不该提供该目录。脚本已改为显式探测游戏子域，复测 **200**。 |

**第二轮（脚本修订后复跑线上）：PASS 32 / WARN 0 / FAIL 0，退出码 0**

`--json` 模式同步验证通过，结构化输出 `counts` 与逐条 `results` 正常。

### 2.3 第二轮明细（线上实测）

| 分组 | 结果 | 说明 |
|---|---|---|
| 首页状态 | ✅ PASS | 首页 200（冷启动约 7.4s） |
| Content-Type | ✅ PASS | `text/html; charset=utf-8` |
| X-Content-Type-Options | ✅ PASS | `nosniff` |
| Referrer-Policy | ✅ PASS | `strict-origin-when-cross-origin` |
| CSP frame-ancestors | ✅ PASS | `frame-ancestors 'self'` |
| Permissions-Policy | ✅ PASS | `camera=(), geolocation=(), microphone=(self)` |
| sitemap.xml | ✅ PASS | 2 条 URL，均 200 |
| 首页本地 css/js | ✅ PASS | 24 个资源全部 200 |
| title | ✅ PASS | 长度 26：「ZFSN 的个人主页 · 二次元 / 游戏 / 创作」 |
| description | ✅ PASS | 长度 52 |
| canonical | ✅ PASS | `https://www.zfsnnb.dpdns.org/` |
| og:title | ✅ PASS | 已声明 |
| JSON-LD | ✅ PASS | 1 段均可正常 `JSON.parse` |

子页面状态码与耗时（第二轮）：

| 路径 | 状态 | 耗时 |
|---|---|---|
| `/rhythm/` | ✅ 200 | 1.51s |
| `/resonance/` | ✅ 200 | 1.05s |
| `/minesweeper/` | ✅ 200 | 1.02s |
| `/typing/` | ✅ 200 | 0.75s |
| `/ulb/` | ✅ 200 | 0.87s |
| `/minecraft/` | ✅ 200 | 1.97s |
| `/board/` | ✅ 200 | 1.34s |
| `/ai/` | ✅ 200 | 0.71s |
| `/admin/` | ✅ 200 | 16.07s |
| `/records/` | ✅ 200 | 0.76s |
| `/lyric/` | ✅ 200 | 6.59s |
| `/fizzdoc/` | ✅ 200 | 4.69s |
| `/fnf/` | ✅ 200 | 0.87s |
| `/gamehub/` → `https://games.zfsnnb.dpdns.org/` | ✅ 200 | 2.85s |
| `/voice/` | ✅ 200 | 4.73s |
| `/pvz/pvz-portable` | ✅ 200 | 4.30s |

不存在路径探测：`/__not_found_probe__` 返回 **404**，未被 SPA 回退掩盖（未出现 200 外壳）；`/voice/nope-deep` 同样 404。

### 2.4 基线中记录的遗留问题（未改线上文件去修）

- **慢页面**：`/admin/` 16.1s、`/lyric/` 6.6s、`/voice/` 4.7s、`/fizzdoc/` 4.7s、`/pvz/pvz-portable` 4.3s、`/gamehub/` 2.8s、`/minecraft/` 2.0s。需先区分 Worker 冷启动、首屏资源体积与未命中缓存三类成因，再针对性优化。
- **sitemap 覆盖不足**：仅 2 条收录，独立子页面全部缺失（见 P0-2）。
- **404 仍是纯文本**：线上不存在路径目前由 Worker `notFound()` 返回纯文本 `404 Not Found`，没有品牌化错误页（见第三节）。

---

## 三、wrangler.toml 的 404 配置现状

### 3.1 现状（只读查看，未改动）

`wrangler.toml` 的 `[assets]` 块当前只有：

- `directory = "."`
- `binding = "ASSETS"`
- `run_worker_first = [ ... ]`（HTML 页面白名单）

**没有配置 `not_found_handling`**，也没有配置 `html_handling`。线上实测：未知路径返回纯文本 404，`/404.html` 自身同样 404（本地新增的 404 页尚未部署）。

### 3.2 启用自定义 404 页的方式

按 Cloudflare Workers Static Assets 规范，在 `[assets]` 下显式增加：

```toml
[assets]
directory = "."
binding = "ASSETS"
not_found_handling = "404-page"
```

- `404-page` 模式下，静态层按路径段逐级向上查找最近的 `404.html`；本次新建的根目录 `404.html` 正是该模式期望的文件名，无需改名。
- 另外两个取值的含义：`single-page-application`（未命中路径回 `index.html` 并返回 200，SPA 用）、`none`（不做自定义回退）。本站是 hash 路由混合静态页，**不应**切到 SPA 模式，否则不存在路径会被伪装成 200 首页。
- 注意：`run_worker_first` 白名单内的路径若未命中，会先进 Worker `serveAsset()`；异常分支目前回纯文本 `notFound()`。启用 `404-page` 后需复核白名单内缺失路径是否也能落到新 404 页；如仍返回纯文本，再决定是否让该分支 defer 回静态资源层（本次未改动 Worker 代码）。

### 3.3 404.html 交付内容

- 路径：`404.html`（仓库根目录）
- 自包含：CSS 全部内联，无外链 CDN、无外部字体、无外部脚本；
- 配色与字体栈沿用站点：底色 `#07070b`，强调色红 `#ff2d4a` / 青 `#22d3ee`，系统字体栈；
- 入口：「返回首页」`/`、「作品」`/#works`、「游戏 / 应用」`/#apps`；
- 已带 `<meta name="robots" content="noindex">`，响应式（小屏按钮整列），并尊重减弱动态偏好。

---

## 四、本轮已完成项（四个方向）

### 4.1 SEO 基础校验

- 新增脚本自动核对 title 长度、description、canonical、og:title、JSON-LD 可解析性；
- 基线结果：首页 SEO 五项全部 PASS；canonical 指向规范域名，JSON-LD 语法有效。

### 4.2 性能与资源可达性

- 新增脚本拉取首页全部本地 css/js 引用并逐条验状态码；基线 24 个资源全部 200；
- 既有缓存策略保持不变：哈希 JS/CSS 一年 immutable、图片 30 天、我的世界贴图 7 天、PvZ/fizzdoc 产物一年；HTML 协商缓存。

### 4.3 游戏页体验与基础无障碍

- 16 个独立子页面（含扫雷、打字、ULB、我的世界、画板、AI Hub、战绩榜、歌词排版、fizzdoc、FNF、语音、PvZ 等）在线探测全部可达；
- 新 404 页提供明确站点入口、响应式布局、键盘可聚焦、`aria-label`、`prefers-reduced-motion` 支持与 noindex。

### 4.4 工程基建：验证脚本 + 错误页

- `tools/dev/verify-site.cjs`：零依赖 Node 22 原生 fetch，支持 `--base` 与 `--json`；FAIL 退出码非 0，可直接接 CI；
- `404.html`：品牌化深色科幻错误页，待 `not_found_handling = "404-page"` 配置生效后对外展示；
- 审计报告：本文件，记录基线数据、配置现状与可执行遗留建议。

---

## 五、遗留建议清单（按优先级）

### P0 —— 建议优先处理

1. **显式开启 404-page 回退**
   - 做法：在 `wrangler.toml` 的 `[assets]` 增加 `not_found_handling = "404-page"`，部署后用脚本复核 `/__not_found_probe__` 应返回 404 且页面为新 404.html；同时复核 `run_worker_first` 白名单内缺失路径的表现。
   - 原因：当前线上错误页是纯文本，用户迷路后无导航入口；且 Workers 不会像 Pages 那样自动识别 404.html，必须显式配置。

2. **补全 sitemap.xml 收录范围**
   - 做法：扩充 `tools/build_sitemap.py` 的 URL 清单，把 `/rhythm/`、`/resonance/`、`/minesweeper/`、`/typing/`、`/ulb/`、`/minecraft/`、`/board/`、`/ai/`、`/records/`、`/lyric/`、`/fizzdoc/`、`/fnf/`、`/voice/` 等独立页纳入；重建后在 GSC / Bing 站长平台重新提交。
   - 原因：当前站点地图仅 2 条，独立页面缺少主动收录通道；脚本已能自动校验 sitemap 内每条 URL 可达。

### P1 —— 本轮基线暴露的性能与健壮性问题

3. **慢页面归因与优化**
   - 先分段测量：Worker 冷启动耗时、HTML 体积、首屏 JS/CSS 体积、未命中缓存的静态资源；
   - 重点对象：`/admin/`（16.1s）、`/lyric/`（6.6s）、`/voice/`（4.7s）、`/fizzdoc/`（4.7s）、`/pvz/pvz-portable`（4.3s）；
   - 对仍走 `must-revalidate` 的非哈希 JS/CSS，评估纳入哈希清单；对大体积引擎/模型文件核对缓存策略是否生效。

4. **首页脚本加载顺序复核**
   - 首页 17 个 `<link>` + 18 个 `<script>`；复核非关键脚本是否都已 `defer`，主题/外观类脚本是否按既有按需加载机制执行，避免阻塞首屏渲染。

5. **CSP 逐步收紧（防御性，不急于一次到位）**
   - 现状仅 `frame-ancestors 'self'`；站点内联脚本较多，完整 `script-src` 需要 nonce 或哈希体系。建议先梳理内联脚本清单，再分批上 nonce/hash，避免一次性收紧导致页面脚本失效。

6. **作品详情收录能力**
   - hash 路由的 CreativeWork 由前端注入，收录不保证；可对重点作品评估服务端可读的落地页方案，或用 Rich Results 复核现有 JSON-LD 在搜索端的展示效果。

### P2 —— 工程与体验增强

7. **把验证脚本接进 CI**
   - 在 GitHub Actions 增加手动/推送触发任务跑 `node tools/dev/verify-site.cjs --json`；失败以非零退出码拦截；基线结果可存档对比。

8. **新增无扩展名页面的登记清单**
   - 每新增一个独立 HTML 页面，需同步：`wrangler.toml` 的 `run_worker_first` 白名单、`_headers` 的 charset 规则、sitemap 清单；脚本可后续扩展为检查本地路由与线上白名单的一致性。

9. **无障碍专项审计**
   - 逐屏检查键盘焦点顺序、焦点环对比度、读屏器朗读、游戏画布操作入口；404 页已具备基础项，站内主流程尚未覆盖。

10. **404 来源监控**
    - 部署后通过 Cloudflare 分析/日志收集 404 路径与来源链接，定期清理失效外链；fizzdoc SW、gamehub 子域的 robots/缓存策略保持不泄露后台与内部路径。

---

## 六、附录

### 6.1 本次新增文件（仅此三个，未改动任何已有文件）

- `D:\ZFSNwebsite\tools\dev\verify-site.cjs`
- `D:\ZFSNwebsite\404.html`
- `D:\ZFSNwebsite\docs\site-optimization-2026-12-19.md`

### 6.2 验证脚本退出码

- `0`：无 FAIL（允许存在 WARN）；
- `1`：存在 FAIL；
- `2`：脚本自身异常（未捕获错误）。

### 6.3 基线数据口径

- 状态码以跟随重定向后的最终响应为准；
- 耗时为脚本单次实测，含网络波动，不代表长期均值；
- 游戏合集子域 `games.zfsnnb.dpdns.org` 由独立 Worker 部署，主站 `/gamehub/` 路径 404 为预期行为。

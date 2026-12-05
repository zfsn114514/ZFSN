# fizzdoc → /fizzdoc/

线上地址：`https://www.zfsnnb.dpdns.org/fizzdoc/`（首页「文件工具箱」卡片进入）

上游：<https://github.com/kingrishabdugar/fizzdoc>，Apache-2.0（许可证见 `fizzdoc/LICENSE.txt`、`fizzdoc/NOTICE.txt`）。
这里是它的**静态构建产物**，不是源码：96 个纯浏览器工具（PDF / 图片 / 音视频 / Office / 二维码 / OCR / Whisper 转写），
所有处理都在访问者本机完成，站点这边只负责发文件。

## 为什么是子路径

上游按「根目录部署」（fizzdoc.com）写的：绝对链接、`/theme.js`、`/sw.js`、模型路径全是 `/`。
挂到 `/fizzdoc/` 时做了这些改动，重建时**必须**一起带上：

1. `vite build --base=/fizzdoc/` —— 产物 js/css 走 `/fizzdoc/assets/...`。
2. 源码补丁（对应上游 `src/engine/transcribe-worker.ts`、`src/engine/background-worker.ts`、`src/app.ts`）：
   把 `/whisper/`、`/bg/`、`sw.js` 的路径改成 `import.meta.env.BASE_URL` 前缀。
3. `vite.config.ts` 的 `serviceWorker()` 插件与 `src/sw.js`：预缓存清单、离线页链接、`/assets/` 判断都加 base 前缀。
4. `index.html`：favicon、apple-touch-icon、manifest、theme.js、页脚三条链接改 `%BASE_URL%`；
   正文顶部插入 `.zfsn-bar`（返回 ZFSN 的条），`public/manifest.webmanifest` 的 scope/start_url/图标写死 `/fizzdoc/`。
5. `public/theme.js`：没有存过选择时默认 `dark`，跟站点整体深色一致。
6. 构建后跑一遍链接重写：把每个 HTML 里的 `href="/x"`、`src="/x"`、`poster="/x"`、`action="/x"` 改成 `/fizzdoc/x`
   （已带前缀的跳过），**语言下拉的 `<option value="/x">` 也要改**——它不走 href，漏改的话切语言会跳到站点根目录；
   `sw.js` 里离线提示的 `"link":"/"` 同样加前缀。

## 中文版（本站在上游之外自己加的）

上游只有 17 种语言、没有中文，中文语言包是在本机补的：

- `src/i18n/zh.json`：`{ui, home, tools}` 三段，714 条 UI 文案 + 首页 6 条 + 96 个工具各自的
  `name/summary/action/title/description/h1/lede/steps/faq/keywords`，全部中文；缺失字段会自动回退英文。
- `src/i18n.ts` 的 `LANGS` 加 `zh: '中文'`，`src/seo.ts` 的 `OG_LOCALE` 加 `zh: 'zh_CN'`——两处都要加，
  只加语言包会 tsc 报错。`SITE_LANGS` 按「翻译文件是否存在」自动把 `/zh/` 的 97 个页面和所有页面的语言选项带上。
- `public/lang-zh.js`（挂在该页 head）：浏览器语言是 `zh*` 且没在语言菜单里选过时，首页自动跳 `/zh/`；
  只要在菜单里选过一次（写 `localStorage.fizzdoc-lang-picked`）就不再自动跳。只处理首页，工具页由站内链接带语言前缀。
- 以后加别的语言：照 `zh.json` 的结构写一份，`LANGS`/`OG_LOCALE` 各加一行，重新构建即可。

## 重建步骤（本机）

```powershell
git clone --depth 1 https://github.com/kingrishabdugar/fizzdoc.git D:\_build\fizzdoc
cd D:\_build\fizzdoc
npm ci                                   # 约 13 分钟，620 MB
npx tsc --noEmit
npx vite build --base=/fizzdoc/          # 约 3 分钟 → dist/ 约 519 MB
# 打好上面第 2~5 条补丁后重新构建，再重写链接、复制进站点
robocopy dist D:\ZFSNwebsite\fizzdoc /E
```

## 体积与部署

`fizzdoc/` 约 **528 MB / 2000 个文件**，大头是「去背景」和「语音转文字」的模型：

| 目录 | 体积 | 说明 |
|---|---|---|
| `fizzdoc/bg/` | 257 MB | birefnet 两套模型 + ONNX WebGPU 运行时（20 MB 分片） |
| `fizzdoc/whisper/` | 55 MB | whisper-tiny + ONNX CPU 运行时 |
| `fizzdoc/assets/` | 25 MB | 各工具的 js/css |
| 18 种语言的预渲染页面 | 180 MB | 每页都带完整导航与 SEO 结构（含 97 个中文页） |

- 单文件都 ≤ 20 MB，没碰到 Workers 的 25 MiB 上限；但**每次改到这里的内容都要重传这批资源**，
  如果以后觉得部署变慢，可以像 `gamehub/` 那样拆成独立 Worker（`wrangler.games.toml` 是同样思路）。
- 这些文件是**内容寻址**的：文件名里带哈希的（`assets/*`）缓存一年，模型目录缓存一天。
- 想省体积：删掉 `bg/birefnet-lite-1024/`（129 MB，超大图用的高清模型）会让「去背景」只保留轻量模型；
  删语言目录会让语言切换 404，不建议。

## 已知现象

- 页面自带的 CSP 是 `script-src 'self'`（这是它「不上传文件」的技术保证）。Cloudflare 在边缘自动注入的
  Web Analytics beacon 和邮箱混淆脚本会被这条 CSP 拦掉，控制台因此有两条告警，功能不受影响；
  这两个脚本本来也不该出现在一个隐私工具页里。
- 页面 `<link rel="canonical">` 指向上游 fizzdoc.com —— 这是有意保留的镜像署名，避免本站和上游抢同一批关键词。
- Service Worker 作用域是 `/fizzdoc/`，不会影响站点其它页面。

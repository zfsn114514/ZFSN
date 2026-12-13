# 方块世界主题（blockcraft）开发说明

> 非官方粉丝风格设计，与 Mojang 和 Microsoft 无关。
> 本目录下所有纹理、图标、音效均由代码程序化生成，不含任何官方素材。

## 1. 它是什么

站点第 6 个可选主题，主题 id：`blockcraft`。默认不启用，后台「站点设置 → 界面主题」或访客「切换风格」面板里可以选中；切回其它主题时页面完全恢复原样（所有样式都挂在 `html[data-block-theme=on]` 下，JS 也会移除注入的节点）。

- 主站 / 打字练习：由 `assets/js/appearance.js` 按需加载 CSS，并设置 `data-theme`
- 语音 / 管理 / AI / 小游戏等独立页：由 `assets/js/block/theme.js` 读访客偏好与站点默认值后自行决定
- 字体：缝合像素字体 12px（SIL OFL 1.1）子集，`assets/fonts/zf-pixel-12px.woff2`，授权原文同目录

## 2. 文件结构

```
assets/css/block/
  tokens.css        设计令牌：调色板、4px 网格、斜面阴影、昼夜两套值、字体
  components.css    基础组件：按钮 / 输入 / 复选 / 滑条 / 面板 / 滚动条 / 弹窗 / 经验条 / HUD
assets/js/block/
  textures.js       程序化纹理生成（16×16 噪点 → dataURL → CSS 变量）
  sfx.js            WebAudio 音效合成 + 全局点击/悬停委托
  theme.js          主题加载器：启用/回滚、昼夜、HUD、页脚声明
assets/fonts/
  zf-pixel-12px.woff2   子集化像素字体
  OFL-fusion-pixel.txt  主字体授权
  OFL-ark-pixel.txt / OFL-cubic-11.txt / LICENSE-galmuri.txt  组成字体的上游授权
```

后续批次会新增：`layout.css`（标题界面 / 快捷栏）、`pages-gallery.css`、`pages-voice.css`、`pages-admin.css`、`pages-games.css`、`effects.css`，以及 `hotbar.js`、`title3d.js`、`particles.js`、`gallery-skin.js`、`admin-skin.js`、`extras.js`。

## 3. 设计令牌

全部定义在 `tokens.css` 的 `html[data-block-theme=on]` 作用域内，命名前缀 `--mc-`。

| 类别 | 变量 | 说明 |
|---|---|---|
| 底色 | `--mc-bg` `--mc-bg-2` | 页面底 / 次级底（顶栏、页脚） |
| 面板 | `--mc-panel` `--mc-panel-2` `--mc-panel-3` | 物品栏面板三层灰 |
| 槽位 | `--mc-slot` `--mc-slot-2` | 输入框、物品格的内凹底 |
| 文字 | `--mc-ink` `--mc-ink-dim` `--mc-ink-mute` `--mc-ink-invert` | 正文 / 次要 / 弱化 / 深色底上的反白 |
| 材质色 | `--mc-stone` `--mc-dirt` `--mc-grass` `--mc-slate` `--mc-redstone` `--mc-lapis` `--mc-gold` | 对应名字的方块材质 |
| 斜面 | `--mc-bevel-out` `--mc-bevel-in` `--mc-bevel-slot` | 凸起 / 凹陷 / 槽位三种双色内阴影 |
| 阴影 | `--mc-shadow-hard` `--mc-shadow-soft` | 4px 硬阴影 / 柔和投影 |
| 尺寸 | `--mc-unit` `--mc-1…--mc-6` | 4px 网格与常用间距 |
| 动效 | `--mc-t-fast/base/slow` `--mc-ease` | 90/160/240ms，`steps(4,end)` |
| 纹理 | `--mc-tex-bg/panel/button/slot/dirt/grass/deepslate/planks` | 运行时由 textures.js 写入 |

昼夜两套值通过 `html[data-block-mode=day]` 覆盖；JS 未执行时用 `prefers-color-scheme` 媒体查询兜底。

## 4. 新增一个组件

1. 在 `components.css` 末尾追加规则，选择器必须以 `html[data-block-theme=on]` 开头，避免影响其它主题：

```css
html[data-block-theme=on] .my-widget{
  background-color:var(--mc-panel);
  background-image:var(--mc-tex-panel);
  background-size:64px 64px;
  box-shadow:var(--mc-bevel-out), var(--mc-shadow-hard);
  color:var(--mc-ink);
  border-radius:0;
}
```

2. 需要凹槽就用 `var(--mc-bevel-slot)`，需要凸起用 `var(--mc-bevel-out)`，按下态换成 `var(--mc-bevel-in)` + `translateY(2px)`。
3. 尺寸一律用 `var(--mc-1…6)`（4px 倍数），字体用 `var(--mc-fs-*)`。
4. 不能只在 hover 给出反馈：必须有 `:focus-visible`（全局已有金色焦点环，通常不用另写）。

## 5. 纹理生成器

```js
window.ZFSNSkin.initTextures();      // 幂等；只在 data-block-theme=on 时生效
window.ZFSNSkin.textureDataURL('stone');
window.ZFSNSkin.palette('grass');    // 碎屑粒子取色用
```

- 16×16、确定性种子（同 seed 每次生成一样）
- `mode:'alpha'` 的贴图只有半透明噪点，让 CSS 底色透出来，昼夜切换不用重新生成
- 新贴图：在 `textures.js` 的 `DEFS` 里加一项，键名即 `--mc-tex-<键名>`

## 6. 音效

```js
window.ZFSNSfx.play('click' | 'hover' | 'success' | 'error' | 'open');
window.ZFSNSfx.setMuted(true);       // 写入 localStorage: zfsn_block_sound=off
window.ZFSNSfx.attach();             // 全局委托（theme.js 已调用，勿重复）
```

默认音量 0.10；`AudioContext` 在第一次用户手势后才创建。音效不是唯一反馈，按钮本身有位移/变色。

## 7. 主题加载器行为（theme.js）

| 场景 | 行为 |
|---|---|
| 主站 / typing | 监听 `zfsn:appearance` 事件，由 appearance.js 决定主题；本文件只负责纹理、音效、HUD、页脚声明 |
| 独立页面 | 读 `zfsn_visitor_theme_v1` → `zfsn_site_appearance_v1` 缓存 → `/api/appearance`，决定是否启用 |
| 切走主题 | 移除 `data-block-theme`、HUD、页脚声明、注入的 `<link>` |
| 昼夜 | `zfsn_block_mode=day|night`，无记录时**默认白天**；切换时播放太阳/月亮滑过动画 |
| 减少动态 | `prefers-reduced-motion: reduce` 时动画归零，天空滑过动画直接跳过 |

## 8. 构建与部署

```powershell
# 改完 CSS/JS 后（appearance.js 等走哈希管线的文件必须跑）
python tools\hash_assets.py

# 只提交本次相关文件，不要 git add -A（工作区常有其它改动）
git add -- <本次文件列表>
git commit -m "feat(theme): ..."
git -c http.proxy=http://127.0.0.1:7890 -c https.proxy=http://127.0.0.1:7890 push origin main
```

推送后由 Cloudflare 自动构建。本地预览：仓库根目录起静态服务器（`python -m http.server 8899`），在控制台执行 `ZFSNAppearance.chooseTheme('blockcraft')`；独立页面可先 `localStorage.setItem('zfsn_visitor_theme_v1','blockcraft')` 再刷新。

> `assets/css/block/*.css` 与 `assets/js/block/*.js` 目前**不接哈希管线**，靠 `?v=版本号` 手动失效；改这些文件时记得同步 `theme.js` / `appearance.js` / 各页 `<script>` 里的版本号。

## 8.1 世界层（world.css，2026-12-13）

样张 v3 定稿后新增的第三份样式，加载在 tokens / components 之后，只覆盖视觉：

- **壁纸**：`assets/backgrounds/block-world.jpg`（1920×1080，站长提供），由 `theme.js` 在 `body` 首位插入 `.mc-world` 固定层；上暗角 + 下暗角，夜间整层 `brightness(.44)` 并叠冷色。原站的 `#bg` 粒子、glow、grain、vignette 在方块主题下隐藏。
- **顶栏**：深橡木三色横向板缝 + 竖向拼板，纯 CSS 渐变，不依赖 16px 木纹瓦片。
- **卡片**：`.card / .vcard / .hs-card / .sgame / .panel` 统一半透明深石板 + 外亮内暗斜面，悬停金边；白天也不切成浅灰。
- **关于我**：米色羊皮纸面板（#f3ead4）+ 深褐字。
- **站名**：`theme.js` 用 canvas 按 5×7 像素字逐格画石纹积木 `ZFSN`（2 倍分辨率、苔藓/垂藤/裂纹），画完才给 `.name` 加 `mc-logo-on`；脚本失败时仍显示原来的文字，不会空白。
- **HUD**：仅首页、在数据卡上方注入心 / 饥饿 / `39` 级 / 经验条；切走主题时连同 Logo canvas、`.mc-world` 一起移除。
- **首页顶部留白**：`#page-home.active` 增加 `padding-top`，避免内容高于一屏时 flex 居中把头像顶到固定顶栏下面。
- **强调色**：方块主题下把站点 `--red` 覆盖为金 `#d8a63c`，红色信号条不会跳戏。

**壁纸版权**：图片由站长提供，公开站点使用前需自行确认授权来源；页脚声明已改为"壁纸由站长提供"。

## 8.2 樱花甜心皮肤（sakura，2026-12-13）

站点第 8 个可选主题，主题 id：`sakura`。它**不是**一套独立布局，而是方块骨架上的第二套皮肤 —— 参考样张与方块世界首页是同一套 DOM（壁纸层 / HUD 四按钮 / 翻转身份舱 / 三列节点卡 / 心与经验条 / 右下坐标），只是材质从像素石头换成奶油粉彩。

**皮肤机制**（`assets/js/block/theme.js`）

- `SKINS` 声明每个皮肤要加载的 CSS；`skinOf(theme)` 把主题 id 映射到皮肤；`state.skin` 写在 `html[data-block-skin]` 上。
- `sakura` 分支跳过 `drawBlockLogo()`（金块 canvas）、`ensureLegal()`（Minecraft 版权行）、`ZFSNSkin.initTextures()`，并调用 `clearTextures()` 清掉 `--mc-tex-*` **内联**变量 —— textures.js 用 `root.style.setProperty` 写入，内联优先级高于样式表，不清会在奶油卡上浮出石头颗粒。
- 两个皮肤互切时先 `deactivate()` 再 `activate()`，避免残留。

**样式分层**

- `assets/css/sakura.css` 必须**最后加载**（顺序由 `appearance.js` 的 `themeStylesheets.sakura` 决定：tokens → components → world → sakura）。
- 作用域统一是 `html[data-block-skin=sakura]`，先重定义 `--mc-*` 令牌（浅粉面板、14px 圆角、柔和投影替代硬斜面、圆润字体栈），再逐块覆盖。
- world.css 里「作品墙 / 相册 / 详情页 / 灯箱统一成方块材质」那一段已改为 scoped 在 `html[data-block-skin=blockcraft]`，否则 sakura 子页面会继承云杉木牌与深橡木箱子。
- 少数 world.css 规则带 `!important`（如 `.hs-ic` 的快捷栏贴图），sakura 侧必须同级 `!important` 才盖得住。
- 站名是「奶油白字心 + 粉色描边」：`-webkit-text-stroke` + `paint-order:stroke fill`，不是渐变填充。

**注册点**（新增主题时这几处都要改）

`assets/js/appearance.js`、`src/appearance.js`、`src/site-settings.js`、`assets/js/site-settings-browser.js`、`src/index.js`、`admin/index.html`（radio + `THEME_BG_LABELS`）、`assets/css/appearance-admin.css`、`assets/css/visitor-theme.css`、`assets/js/visitor-theme.js`、`assets/css/guestbook-themes.css`、`tools/hash_assets.py`（`ASSETS` + `theme_rels`）。

**壁纸**：`assets/backgrounds/sakura-world.webp`（1920×1080，AI 生成，webp q86）。

**验收**：`npm run sakura:test`（9 项，真实浏览器）。覆盖面板选中、CSS 链顺序、壁纸/字体/圆角、无金块 Logo 与版权行、1366×768 首屏装得下、sakura ↔ blockcraft 互切无残留、切银河后引擎停用、作品页不继承木牌材质。

## 9. 后续批次

1. ✅ 令牌、纹理、基础组件、主题切换、音效与昼夜
2. 首页标题界面、快捷栏导航、3D 低分辨率全景、闪烁小黄字、切页过渡
3. 相册箱子界面、管理页创造模式、破坏式删除、上传经验条
4. 语音页皮肤、小游戏"选择世界"
5. 成就通知、加载/404、F3 调试层、自定义指针、附魔光效、碎屑粒子

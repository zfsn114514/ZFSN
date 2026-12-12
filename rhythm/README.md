# 节拍护盾 / ZFSN RHYTHM LAB

P1 可玩版本：选曲 → 游戏 → 结算。绿色心形、四方向护盾、普通矛、HP、无敌帧、粒子、合成音效和原创合成曲均已接通。

## 本地预览

在仓库根目录运行：

```powershell
node tools/dev/serve.cjs 8801 D:/ZFSNwebsite
```

打开：

- `http://127.0.0.1:8801/rhythm/` 选曲
- `http://127.0.0.1:8801/rhythm/play.html?chart=first-beat` 直接进入示例曲

不要直接双击 `rhythm/index.html`：ES module 和 `fetch` 在 `file://` 下会被浏览器拦住。

## 测试

```powershell
node --test tests/rhythm-schema.test.mjs tests/rhythm-replay.test.mjs
```

回放测试只驱动纯逻辑引擎，不依赖浏览器、音频或渲染。

## 目录

```text
rhythm/
  index.html                 选曲页
  play.html                  游戏页
  style.css                  黑底白框像素风
  js/core/schema.js          谱面校验与默认值
  js/core/keyframes.js       关键帧/缓动（编辑器复用）
  js/core/engine.js          固定 120Hz 逻辑、护盾/矛/HP/结算
  js/core/renderer.js        Canvas 绘制，游戏与编辑器预览共用
  js/core/audio.js           原创合成曲、MusicPlayer、合成音效
  js/game/select.js          选曲交互、试听
  js/game/play.js            输入、音频时钟、暂停、HUD、结算
  charts/index.json          曲目索引
  charts/first-beat.json     41 根普通矛的示例谱
  DATA.md                    谱面格式说明
tools/dev/generate_rhythm_demo.mjs  示例谱生成器
tests/rhythm-schema.test.mjs
tests/rhythm-replay.test.mjs
```

## 音频和版权

示例曲 `first-beat` 不使用任何外部音乐/音效文件。它由 `audio.js` 中的振荡器逐样本合成为 `AudioBuffer`，鼓点、铺底、琶音都是代码生成的原创芯片曲。心形、护盾、矛、战斗框全部由 Canvas 绘制。

`MCBitmap` 只通过 CSS `@font-face` 引用站点现有文件，不复制进 `rhythm/`。如果要把“完全无现有游戏字体”作为硬性要求，请在 P2 前替换成明确开放授权的像素字体。

## 部署到 Cloudflare

P1 全部是静态资源，不需要新增 D1/KV 绑定：

```powershell
npx wrangler deploy
```

需要在 `_headers` 里保留 `/rhythm` 和 `/rhythm/` 的 charset 规则（已加入）。如果以后加管理员编辑器、谱面保存或排行榜，再增加 `/api/rhythm/*`、D1 迁移和上传接口；音频二进制不要放 D1。

## 下一批

P2：黄色反转矛、战斗框/背景关键帧、特效、文字、合成音效库、评分校准。
P3：光束炮。
P4：管理员谱面编辑器（舞台、波形、时间轴、关键帧、自动保存、导入导出）。

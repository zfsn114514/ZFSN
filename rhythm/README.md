# 节拍护盾 / ZFSN RHYTHM LAB

P1 可玩版本：选曲 → 游戏 → 结算。绿色心形、四方向护盾、普通矛、HP、无敌帧、粒子、合成音效和原创合成曲均已接通。每次格挡会按盾心对准程度给出 `PERFECT / GREAT / GOOD / BAD`，带独立颜色、火花、扩散环、浮动文字和变调音效。

P2 已加入黄色反转矛：它先飞近，在 `triggerDistance` 处停住，沿半圆绕到心的对侧，再只冲锋一次。四条路线都可在谱面里配置停顿、旋转时长和旋转方向；渲染器会用黄色虚线弧提示它的回身路线。

P2 同时加入了文字组件（逐字显示、标点停顿、每字合成音、T 跳过）和七种全局事件（震动、闪白、背景切换、缩放、色相、粒子、暗角），事件可附带合成音效。P3 加入了原创龙骨光束炮：入场、预警线、蓄力、发射、消散五段，光束用旋转矩形与心判定，盾朝炮口可截断吸收。

## 格挡判定

判定只看向量与盾弧中心的夹角，不另设时间窗。`ratio = |矛来向 - 盾心角| / (盾弧宽度 / 2)`：

| 判定 | ratio | 基础分 | 表现 |
| --- | --- | --- | --- |
| PERFECT | ≤ 0.22 | 150 | 亮青色，双扩散环，最多火花，清脆三连音 |
| GREAT | ≤ 0.55 | 120 | 冷蓝色，单扩散环，双音 |
| GOOD | ≤ 0.90 | 95 | 黄色，较小文字，标准叮声 |
| BAD | ≤ 1.20 | 60 | 橙红色，文字更小，低沉双音 |

最终分数为 `基础分 + 当前连击 × 5`；结算页会统计四种判定的次数。判定参数在 `js/core/engine.js` 的 `JUDGEMENTS` 中集中定义，后续做难度选项时只改这一处。

## 本地预览

在仓库根目录运行：

```powershell
node tools/dev/serve.cjs 8801 D:/ZFSNwebsite
```

打开：

- `http://127.0.0.1:8801/rhythm/` 选曲
- `http://127.0.0.1:8801/rhythm/play.html?chart=first-beat` 直接进入普通矛示例曲
- `http://127.0.0.1:8801/rhythm/play.html?chart=reversal-demo` 直接进入黄矛示例曲
- `http://127.0.0.1:8801/rhythm/play.html?chart=beam-demo` 直接进入龙骨炮示例曲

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
  js/core/text.js            逐字显示、字体映射（游戏与编辑器复用）
  js/core/sfx-library.js     合成音效 ID 表
  js/core/engine.js          固定 120Hz 逻辑、护盾/矛/光束/HP/结算
  js/core/renderer.js        Canvas 绘制，游戏与编辑器预览共用
  js/core/audio.js           原创合成曲、MusicPlayer、合成音效
  js/game/select.js          选曲交互、试听
  js/game/play.js            输入、音频时钟、暂停、HUD、结算
  charts/index.json          曲目索引
  charts/first-beat.json     41 根普通矛的示例谱
  charts/reversal-demo.json  普通矛 + 4 根黄色反转矛的示例谱
  charts/beam-demo.json      三座龙骨炮 + 文字 + 全局事件的示例谱
  DATA.md                    谱面格式说明
tools/dev/generate_rhythm_demo.mjs  示例谱生成器
tests/rhythm-schema.test.mjs
tests/rhythm-replay.test.mjs
```

## 音频和版权

示例曲 `first-beat` 不使用任何外部音乐/音效文件。它由 `audio.js` 中的振荡器逐样本合成为 `AudioBuffer`，鼓点、铺底、琶音都是代码生成的原创芯片曲。心形、护盾、矛、战斗框全部由 Canvas 绘制。

`MCBitmap` 只通过 CSS `@font-face` 引用站点现有文件，不复制进 `rhythm/`。如果要把“完全无现有游戏字体”作为硬性要求，请在 P2 前替换成明确开放授权的像素字体。

## 部署到 Cloudflare

当前游戏全部是静态资源，不需要新增 D1/KV 绑定：

```powershell
npx wrangler deploy
```

需要在 `_headers` 里保留 `/rhythm` 和 `/rhythm/` 的 charset 规则（已加入）。如果以后加管理员编辑器、谱面保存或排行榜，再增加 `/api/rhythm/*`、D1 迁移和上传接口；音频二进制不要放 D1。

## 下一批

P4：管理员谱面编辑器（舞台、波形、时间轴、关键帧、自动保存、导入导出）、谱面/音频上传、排行榜。

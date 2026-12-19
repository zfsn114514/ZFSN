# 节拍护盾 / ZFSN RHYTHM LAB

P1 可玩版本：选曲 → 游戏 → 结算。绿色心形、四方向护盾、普通矛、HP、无敌帧、粒子、合成音效和原创合成曲均已接通。每次格挡会按盾心对准程度给出 `PERFECT / GREAT / GOOD / BAD`，带独立颜色、火花、扩散环、浮动文字和变调音效。

P2 已加入黄色反转矛：它先飞近，在 `triggerDistance` 处停住，沿半圆绕到心的对侧，再只冲锋一次。四条路线都可在谱面里配置停顿、旋转时长和旋转方向；渲染器会用黄色虚线弧提示它的回身路线。

P2 同时加入了文字组件（逐字显示、标点停顿、每字合成音、T 跳过）和七种全局事件（震动、闪白、背景切换、缩放、色相、粒子、暗角），事件可附带合成音效。P3 加入了原创龙骨光束炮：入场、预警线、蓄力、发射、消散五段，光束用旋转矩形与心判定，盾朝炮口可截断吸收。

P4 加入了可视化谱面编辑器：组件库、同引擎舞台预览、可缩放波形、BPM 网格与节拍吸附、关键帧时间轴、撤销/重做、复制粘贴、IndexedDB 自动保存、导入导出 JSON、从头/当前时间预览和游戏内试玩。编辑器页面是 `/rhythm/editor.html`。

P5 给编辑器补齐了贴图、背景图片/双色渐变、矩形/椭圆/多边形线框、自定义字体上传和时间轴音效；选曲页可以直接试听谱面引用的上传音频，并显示 D1 排行榜。管理员可以把谱面保存到云端 D1、跨设备载入；结算页可以手动上传成绩。云端表结构见 `schema/0013_rhythm.sql`。排行榜只做基础范围校验和每 IP 每分钟 8 次限频，纯客户端游戏无法完全防作弊。

P6 补了编辑器的高频操作：Shift/Ctrl 点击多选、Ctrl+A 全选、整组拖动、组件图层上移/下移、拖动时对舞台中心与其它组件边缘的吸附辅助线，以及选中关键帧时的缓动曲线预览。整组拖动会统一限制在舞台边界内，避免拖出线框后谱面校验失败。删除组件不再弹浏览器确认框，删除后立即刷新舞台和时间轴，并可用 Ctrl+Z 撤销。

P7 又补了一批键盘编辑：`N` / `Shift+N` 在播放头放普通矛 / 黄色反转矛，`B` 放光束炮，`K` 给选中组件加关键帧；`[` / `]` 前后微调一个吸附步长（按住 Shift 移动一拍），`Tab` / `Shift+Tab` 循环选中组件，`Home` / `End` 跳到开头 / 结尾，`Shift+←/→` 前后 5 秒，`Ctrl+↑/↓` 调整组件图层，`G` 开关节拍吸附。界面底部的快捷键提示也同步更新。

P8 让编辑器布局可拖动：左右侧栏之间有竖向分隔条，拖动可调整组件库/属性栏宽度，中间舞台预览会跟着放大或缩小；舞台底部、波形下方和时间轴上方各有一条横向分隔条，分别调整预览窗口高度、波形高度和时间轴高度。尺寸保存在浏览器 localStorage，刷新后保留；双击任意分隔条恢复默认布局，窄屏（≤900px）自动隐藏分隔条并保持单列布局。预览画布始终按 960:600 等比缩放显示，窗口比例与画布比例不一致时四周留黑边，不会拉扁灵魂或护盾。

P9 补了多选编辑效率：Ctrl+C / Ctrl+V / Ctrl+D 支持一次复制粘贴多个选中组件（灵魂和线框不会重复）；多选属性栏提供左/中/右、顶/中/底对齐和水平/垂直均匀分布；`Alt+方向键` 像素级移动选中组件（按住 Shift 为 10px）；时间轴新增 ID / 类型筛选，按 `/` 可聚焦筛选框，多选列表中的组件标签也可以点击单独选中。对齐和分布只作用于可移动组件，不会移动灵魂或线框。

P10 把“精准格挡”接进判定：默认开启时，单纯举着盾最高只能拿 GREAT；命中前 160ms 内再按一次同方向键，判定升一级，PERFECT 需要这次精准输入。连击加成改为封顶 2.0x，新增 ACC，评级改为“零受击且 ACC ≥ 90% 才是 S”。排行榜只接受标准模式（90° 盾、非自由旋转、精准格挡开启），自定义模式仍可本地游玩和保存战绩卡。选曲页显示本地最佳分数，结算页可导出 PNG 战绩卡；画外方向预警、随 BPM 呼吸的战斗框、连击里程碑、低血量暗角和“减少闪烁/震动”开关也一起加入。新增 64 秒三段教学谱 `tutorial`。

P11 加入练习模式：暂停面板可以切 0.75x / 0.5x 变速、用 A–B 滑块做段落循环，或把 A 设为当前时间后从 A 开始练（适合直接跳到 Lv.10 的中后段）。从指定时间开始/循环时引擎会用护盾无敌快进到 A 点，矛、黄矛和光束的位置与整曲从头播放一致。只要本轮用过变速、循环或中段开始，HUD 会显示“练习模式”标记，成绩不计入排行榜，也不覆盖本地最佳。变速用 `BufferSource.playbackRate` 实现，音高会一起变低。排行榜同时新增 `accuracy`（ACC）和 `parries`（精准格挡数）两列，选曲页榜单会显示 ACC，旧成绩没有 ACC 时显示“—”。迁移文件是 `schema/0014_rhythm_scores_acc.sql`；未执行迁移时 Worker 会自动退回旧列读写，不影响旧成绩保存。

P12 补了三首 1–2 分钟的 Lv.5–7 原创完整曲，填平入门示例（Lv.1–4）与 Lv.10 之间的空档：`neon-pulse` 霓虹脉冲（Lv.5，128 BPM，82.5 秒，154 矛含 10 黄矛 + 6 光束）、`headwind-run` 逆风疾行（Lv.6，144 BPM，100 秒，201 矛含 16 黄矛 + 10 光束）、`dragonbone-storm` 龙骨风暴（Lv.7，160 BPM，108 秒，256 矛含 28 黄矛 + 13 光束）。三首都不是套用默认芯片曲，而是在 `js/core/audio.js` 新增 `audio.style` 合成风格：`neon`（F–G–Am–Em）、`drive`（Em–C–G–D）、`storm`（Dm–Bb–Gm–A），各有独立前奏 / 律动 / 间奏 / 高潮 / 尾奏编排，播放、试听、编辑器和波形预览共用同一套风格缓存；不写 `style` 的旧谱面音色不变。谱面由 `tools/dev/generate_rhythm_tracks.mjs` 生成，内置同拍冲突检查，`tests/rhythm-tracks.test.mjs` 用自动护盾机器人验证三首均可零受击 100% ACC 通关并拿到 S。

P13 是一次全模块体验与稳定性审计：核心层修复长曲快进步数上限、热身段落残留状态/默认盾误格挡、一次精准输入被连续同方向矛复用、结算失败同帧重复扣血，以及合成曲异常参数与噪声缓冲复用；渲染器把静态背景/网格烘焙到离屏缓存、去掉逐帧临时对象并补全 `reducedMotion` 降级；选曲/游戏页补齐对话框语义与焦点陷阱、暂停时停帧、HUD 差异更新、触控守卫、指针捕获、试听竞态与键盘控件冲突；编辑器补上时间轴静态层缓存、波形高分屏清晰度、触控拖拽与分隔条键盘调节。新增 `tests/rhythm-audit-{core,renderer,ui,editor}.test.mjs` 覆盖以上回归。

## 格挡判定

判定只看向量与盾弧中心的夹角，不另设时间窗。`ratio = |矛来向 - 盾心角| / (盾弧宽度 / 2)`：

| 判定 | ratio | 基础分 | 表现 |
| --- | --- | --- | --- |
| PERFECT | ≤ 0.22 | 150 | 亮青色，双扩散环，最多火花，清脆三连音 |
| GREAT | ≤ 0.55 | 120 | 冷蓝色，单扩散环，双音 |
| GOOD | ≤ 0.90 | 95 | 黄色，较小文字，标准叮声 |
| BAD | ≤ 1.20 | 60 | 橙红色，文字更小，低沉双音 |

最终分数改为 `round(基础分 × (1 + min(当前连击, 100) × 0.01)) + 精准格挡 40`，连击倍率最高 2.0x，避免 350 连击时 PERFECT 与 GOOD 的差距被完全淹没。

| 评级 | 条件 |
| --- | --- |
| S | 零受击且 ACC ≥ 90% |
| A | ACC ≥ 75% 且受击 ≤ 2 |
| B | ACC ≥ 55% 且受击 ≤ 5 |
| C | 存活但未达到 A/B |
| F | HP 归零 |

开启精准格挡时，角度判定最高 GREAT；命中前 160ms 内再按一次同方向键，判定升一级（BAD → GOOD → GREAT → PERFECT）。关掉后恢复纯角度判定，方便休闲玩家。ACC 按 PERFECT 1.0 / GREAT 0.75 / GOOD 0.5 / BAD 0.25 加权，光束吸收按 1.0 计，受击按 0 计。判定参数仍在 `js/core/engine.js` 的 `JUDGEMENTS` 与顶部常量中集中定义。

## 本地预览

在仓库根目录运行：

```powershell
node tools/dev/serve.cjs 8801 D:/ZFSNwebsite
```

打开：

- `http://127.0.0.1:8801/rhythm/` 选曲
- `http://127.0.0.1:8801/rhythm/play.html?chart=battle-true-hero` 直接进入 Lv.10 曲目（需要 `rhythm/audio/battle-against-a-true-hero.mp3`）
- `http://127.0.0.1:8801/rhythm/play.html?chart=tutorial` 直接进入三段教学
- `http://127.0.0.1:8801/rhythm/play.html?chart=first-beat` 直接进入普通矛示例曲
- `http://127.0.0.1:8801/rhythm/play.html?chart=reversal-demo` 直接进入黄矛示例曲
- `http://127.0.0.1:8801/rhythm/play.html?chart=beam-demo` 直接进入龙骨炮示例曲
- `http://127.0.0.1:8801/rhythm/play.html?chart=neon-pulse` 直接进入 Lv.5 原创完整曲「霓虹脉冲」
- `http://127.0.0.1:8801/rhythm/play.html?chart=headwind-run` 直接进入 Lv.6 原创完整曲「逆风疾行」
- `http://127.0.0.1:8801/rhythm/play.html?chart=dragonbone-storm` 直接进入 Lv.7 原创完整曲「龙骨风暴」
- `http://127.0.0.1:8801/rhythm/editor.html` 打开谱面编辑器；加 `?demo=beam-demo` 可直接载入示例谱

编辑器的自动保存只写浏览器 IndexedDB，不会写服务器。导入的本地音乐可在登录管理员后点“上传音频到站点”，通过 `/api/admin/rhythm/audio` 写入现有 MEDIA KV（8MiB 分片），导出 JSON 会自动带上在线 URL；没有上传时游戏页会用合成曲占位。

P5 的云端谱面/排行榜依赖 D1。首次部署前执行：

```powershell
npx wrangler d1 execute zfsn-db --remote --file=./schema/0013_rhythm.sql
npx wrangler d1 execute zfsn-db --remote --file=./schema/0014_rhythm_scores_acc.sql
```

未执行时游戏本身仍可玩，选曲页排行榜会显示“离线”。排行榜的 ACC / 精准格挡列依赖 0014 迁移：没跑 0014 时成绩仍可正常读写，只是榜单里 ACC 一列显示“—”，旧成绩也显示“—”。`0014` 里的 `ALTER TABLE ADD COLUMN` 不支持重复执行，跑过一次即可。编辑器里“保存到云端 D1 / 载入云端谱面”需要管理员令牌（先登录管理员后台）。

不要直接双击 `rhythm/index.html`：ES module 和 `fetch` 在 `file://` 下会被浏览器拦住。

## 测试

```powershell
node --test tests/rhythm-tracks.test.mjs tests/rhythm-practice.test.mjs tests/rhythm-parry.test.mjs tests/rhythm-schema.test.mjs tests/rhythm-replay.test.mjs tests/rhythm-docs.test.mjs tests/rhythm-editor-store.test.mjs tests/rhythm-audit-core.test.mjs tests/rhythm-audit-renderer.test.mjs tests/rhythm-audit-ui.test.mjs tests/rhythm-audit-editor.test.mjs
```

回放测试只驱动纯逻辑引擎，不依赖浏览器、音频或渲染；`rhythm-practice.test.mjs` 覆盖中段热身、反转矛状态一致性和 MusicPlayer 变速时钟；`rhythm-tracks.test.mjs` 覆盖 Lv.5–7 新曲索引、三套风格化合成曲和自动护盾零受击通关。新曲听感/难度若需调整，先改 `tools/dev/generate_rhythm_tracks.mjs`（谱面）或 `audio.js` 的 `STYLED_SYNTHS`（编曲），再运行 `node tools/dev/generate_rhythm_tracks.mjs` 重新生成三份 JSON。

## 目录

```text
rhythm/
  index.html                 选曲页
  play.html                  游戏页
  editor.html                管理员谱面编辑器
  style.css                  黑底白框像素风
  editor.css                 编辑器布局与时间轴样式
  js/core/schema.js          谱面校验与默认值
  js/core/keyframes.js       关键帧/缓动（编辑器复用）
  js/core/text.js            逐字显示、字体映射（游戏与编辑器复用）
  js/core/sfx-library.js     合成音效 ID 表
  js/core/engine.js          固定 120Hz 逻辑、护盾/矛/光束/HP/结算
  js/core/renderer.js        Canvas 绘制，游戏与编辑器预览共用
  js/core/audio.js           原创合成曲、MusicPlayer、合成音效
  js/game/select.js          选曲交互、试听
  js/game/play.js            输入、音频时钟、暂停、HUD、结算
  js/game/ui-helpers.js      交互控件判定、焦点陷阱、HUD 差异缓存
  js/editor/editor.js        编辑器主控、舞台/时间轴/属性面板
  js/editor/store.js         撤销重做、IndexedDB 自动保存、下载 JSON
  js/editor/waveform.js      解码音频、波形、BPM 网格、音频时钟
  charts/index.json          曲目索引
  charts/tutorial.json       64 秒三段教学（普通矛 / 黄矛 / 龙骨炮）
  charts/battle-true-hero.json  Lv.10 高难度曲（353 次攻击 / 8 黄矛 / 8 光束）
  charts/first-beat.json     41 根普通矛的示例谱
  charts/reversal-demo.json  普通矛 + 4 根黄色反转矛的示例谱
  charts/beam-demo.json      三座龙骨炮 + 文字 + 全局事件的示例谱
  charts/neon-pulse.json     Lv.5 原创完整曲（128 BPM / 82.5s / neon 风格合成曲）
  charts/headwind-run.json   Lv.6 原创完整曲（144 BPM / 100s / drive 风格合成曲）
  charts/dragonbone-storm.json  Lv.7 原创完整曲（160 BPM / 108s / storm 风格合成曲）
  audio/battle-against-a-true-hero.mp3  用户提供的曲目音频
  DATA.md                    谱面格式说明和三个完整示例
tools/dev/generate_rhythm_demo.mjs  示例谱生成器
tools/dev/generate_rhythm_tutorial.mjs  教学谱生成器
tools/dev/generate_rhythm_tracks.mjs  Lv.5–7 原创完整曲谱面生成器
tests/rhythm-tracks.test.mjs
tests/rhythm-practice.test.mjs
tests/rhythm-parry.test.mjs
tests/rhythm-schema.test.mjs
tests/rhythm-replay.test.mjs
tests/rhythm-docs.test.mjs
tests/rhythm-editor-store.test.mjs
tests/rhythm-audit-core.test.mjs
tests/rhythm-audit-renderer.test.mjs
tests/rhythm-audit-ui.test.mjs
tests/rhythm-audit-editor.test.mjs
```

## 音频和版权

示例曲 `first-beat` 不使用任何外部音乐/音效文件。它由 `audio.js` 中的振荡器逐样本合成为 `AudioBuffer`，鼓点、铺底、琶音都是代码生成的原创芯片曲。心形、护盾、矛、战斗框全部由 Canvas 绘制。

`battle-true-hero` 使用用户提供的《Battle Against a True Hero》MP3，版权归 Toby Fox / UNDERTALE；当前仅用于个人站点非商业展示。若站点转为商业用途或公开分发，请替换为有明确授权的音频。

`MCBitmap` 只通过 CSS `@font-face` 引用站点现有文件，不复制进 `rhythm/`。如果要把“完全无现有游戏字体”作为硬性要求，请在 P2 前替换成明确开放授权的像素字体。

## 部署到 Cloudflare

游戏和编辑器本身仍是静态资源；云端谱面和排行榜需要 Worker 的 `/api/rhythm/*` 与 D1 表：

```powershell
npx wrangler d1 execute zfsn-db --remote --file=./schema/0013_rhythm.sql
npx wrangler d1 execute zfsn-db --remote --file=./schema/0014_rhythm_scores_acc.sql
npx wrangler deploy
```

需要在 `_headers` 里保留 `/rhythm` 和 `/rhythm/` 的 charset 规则（已加入）。游戏页用 `force-cache` 读取原曲；如果要在 CDN 侧再加长缓存，可给 `/rhythm/audio/*` 配 `Cache-Control: public, max-age=604800`。音频二进制不要放 D1；上传音频继续走现有 MEDIA KV 分片接口，谱面 JSON 只保存 URL。

## 边界与下一批

编辑器页面自身是静态文件，页面可以打开，但云端保存、素材上传等写接口由 `X-Admin-Token` 保护；不要把管理员令牌写进谱面或前端代码。矛仍使用程序化弹道，不支持逐帧关键帧；光束炮的尺寸/时长等专属参数也不能逐帧控制，只有位置、旋转、缩放、透明度、颜色支持关键帧。组件分组和真正的跨类型图层排序尚未实现；当前“上移/下移一层”主要调整同类组件的绘制先后。

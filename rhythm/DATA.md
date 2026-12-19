# 节拍护盾 · 谱面格式 DATA.md

当前版本：`zfsn.rhythm.chart` v1（P1 完成；P2 加入黄色反转矛、文字和全局特效；P3 加入光束炮；P5 加入贴图、背景图/渐变、线框形状、自定义字体与自定义音效，均为向后兼容的可选字段）。

## 1. 基本约定

- 时间单位统一为 **秒**，允许小数。BPM 只用于编辑器网格和生成器，运行时不再把拍换算成秒。
- 坐标系：左上角为 `(0, 0)`，右下角为 `(stage.width, stage.height)`，单位为逻辑像素。默认舞台为 `960 × 600`。
- 角度单位统一为 **弧度**。`0` 向右，`Math.PI / 2` 向下（Canvas 的 y 轴向下）。
- 谱面是静态 JSON，不把音频、图片、字体转成 Base64。资源用 URL 或 `asset id` 引用。
- 每首谱面必须只有一个 `soul`；最多一个 `frame`；组件 `id` 在谱面内唯一。
- `meta.offset`：进入游戏时从音频的第几秒开始播放。`chartTime = musicTime - offset - 校准值`。
- 普通矛的 `start` 是**出现时间**，不是命中时间；命中时间由距离和 `speed` 决定。示例生成器按“命中落在节拍上”反推 `start`。

## 2. 顶层结构

```json
{
  "schema": "zfsn.rhythm.chart",
  "version": 1,
  "meta": {},
  "stage": {},
  "components": [],
  "events": [],
  "settings": {}
}
```

### meta

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 1~64 位小写字母、数字、`-`、`_` |
| `title` | string | 曲名 |
| `artist` | string | 作者 / 来源 |
| `bpm` | number | 20~400 |
| `offset` | number | 音频起始偏移，-30~30 秒 |
| `duration` | number | 谱面总时长，1~900 秒 |
| `difficulty` | integer | 1~10 |
| `description` | string | 选曲页介绍 |
| `previewStart` | number | 试听起点，0~duration |
| `audio` | object | `{kind:"synth", id, style?}` 或 `{kind:"url", src, license}` |

`audio.kind:"synth"` 表示由 `rhythm/js/core/audio.js` 现场合成原创曲；可选的 `audio.style` 取 `"neon"` / `"drive"` / `"storm"`，分别使用三套不同和弦进行、鼓组和音色编排，不填时用默认芯片曲风格。`kind:"url"` 预留给以后上传的音乐，`license` 建议填写 `CC0` / `本人原创` / 其他授权说明。

### stage

```json
{ "width": 960, "height": 600, "background": "#07070b" }
```

`width` 320~1920，`height` 240~1080。

可选背景字段（P5）：

```json
{
  "background": "#07070b",
  "backgroundImage": "/assets/backgrounds/example.jpg",
  "backgroundGradient": { "from": "#07070b", "to": "#173a35", "angle": 90 }
}
```

- `backgroundImage`：站内 `/` 路径或 `https://` URL；渲染时按 cover 铺满舞台，并压一层暗色遮罩保证 UI 可读。
- `backgroundGradient`：双色线性渐变，`angle` 为角度（0~360，0 表示从左到右）。
- 优先级：`backgroundImage` > `backgroundGradient` > `background`。事件可以逐段覆盖这三项。

### settings

```json
{
  "shield": { "radius": 58, "widthDeg": 90, "transition": 0.09 },
  "invincible": 1
}
```

- `shield.radius`：护盾判定半径（像素），10~240。
- `shield.widthDeg`：护盾弧宽，10~360°。默认 90°。
- `shield.transition`：方向切换过渡时间，0.01~1 秒。
- `invincible`：受伤后的无敌时间，0~10 秒。

## 3. 组件

### soul

```json
{
  "id": "soul",
  "type": "soul",
  "x": 480,
  "y": 300,
  "color": "#5cff8a",
  "hp": 60,
  "maxHp": 60,
  "hitRadius": 17
}
```

- 心形由 Canvas 代码绘制，不是图片/字体角色。
- 玩家不能移动心；心的位置由谱面决定。
- `keyframes` 可记录 `x/y/color/scale/opacity/rotation`；心的位置移动会带动护盾。
- 其他颜色只影响显示；数据结构没有绑定绿色玩法。

### frame

```json
{
  "id": "battle-frame",
  "type": "frame",
  "shape": "rect",
  "x": 160, "y": 100, "w": 640, "h": 400,
  "color": "#f5f5f5", "lineWidth": 3
}
```

战斗框。引擎读取 `x/y/w/h/color/lineWidth`；可选 `keyframes`。

`shape` 可为 `rect` / `ellipse` / `polygon`（P5）。`polygon` 需要 `points` 数组，每个点是相对线框的归一化坐标 `{x:0~1,y:0~1}`，至少 3 个点，例如：

```json
{
  "type": "frame", "shape": "polygon",
  "x": 160, "y": 100, "w": 640, "h": 400,
  "points": [{ "x": 0.5, "y": 0 }, { "x": 1, "y": 1 }, { "x": 0, "y": 1 }]
}
```

椭圆使用 `w/h` 作为外接框。线框仍然使用 `w/h` 关键帧变形，形状本身不逐帧插值。

### spear（普通矛 / 黄色反转矛）

```json
{
  "id": "spear-01",
  "type": "spear",
  "kind": "normal",
  "start": 2.703,
  "from": { "x": 506, "y": 40 },
  "speed": 280,
  "length": 34,
  "damage": 5,
  "blockable": true,
  "color": "#f5f5f5",
  "aim": "soul"
}
```

| 字段 | 说明 |
| --- | --- |
| `kind` | `normal` 普通矛 / `reversal` 黄色反转矛（P2 已实现） |
| `start` | 出现时间，0~duration |
| `from` | 出现坐标，可略微超出舞台 |
| `speed` | 像素/秒，10~4000；黄矛转完后也用这个速度冲锋 |
| `length` | 绘制和判定的矛长，4~400 |
| `damage` | 命中扣血，0~99 |
| `blockable` | 是否能被盾牌格挡 |
| `aim` | `"soul"` 自动朝心，或一个弧度值 |
| `color` | `#RRGGBB`；黄矛缺省为 `#ffd447` |
| `triggerDistance` | 仅 `reversal`：距离心多近时停下，20~600，默认 150 |
| `pause` | 仅 `reversal`：停顿时长，0~3 秒，默认 0.45 |
| `turnDuration` | 仅 `reversal`：绕心旋转 180° 的时长，0.1~3 秒，默认 0.55 |
| `turnDirection` | 仅 `reversal`：`1` 顺时针 / `-1` 逆时针，默认 `1` |

**黄色反转矛行为**：出现后先沿普通矛的路线飞向心；当矛头与心的距离小于等于 `triggerDistance` 时停住，等待 `pause` 秒；随后以心为圆心、以 `triggerDistance` 为半径，旋转 180° 到心的对侧；旋转结束后只冲锋一次。旋转期间不判定格挡，冲锋阶段才检查护盾来向。`turnDirection` 只决定它绕哪一侧转，不改变最终来向。

**判定**：矛头第一次进入 `shield.radius` 时，用“心 → 矛头”的来向与护盾中心角比较；差值在 `widthDeg/2 + 6.3°` 内则格挡。未格挡的矛继续飞到 `soul.hitRadius` 内才扣血。普通矛和黄矛的冲锋阶段使用同一套判定。

**格挡等级**：成功格挡后，用 `|差值| / (widthDeg / 2)` 给出 `PERFECT`（≤0.22）、`GREAT`（≤0.55）、`GOOD`（≤0.90）、`BAD`（≤1.20）。等级影响基础分（150/120/95/60）、火花数量、扩散环、浮动文字颜色和格挡音高；连击加成固定为 `当前连击 × 5`。等级不需要写进谱面，由引擎按盾弧宽度和来向实时计算。

### text

```json
{
  "id": "intro",
  "type": "text",
  "text": "第一行\n第二行",
  "x": 480, "y": 180,
  "size": 28,
  "color": "#f5f5f5",
  "align": "center",
  "font": "mc",
  "start": 0.5,
  "end": 4.5,
  "opacity": 0.9,
  "typewriter": {
    "enabled": true,
    "charsPerSecond": 10,
    "punctuationPause": 0.2,
    "sound": true
  },
  "keyframes": [
    { "t": 0.5, "y": 200, "opacity": 0, "ease": "easeOut" },
    { "t": 1.0, "y": 180, "opacity": 0.9 }
  ]
}
```

| 字段 | 说明 |
| --- | --- |
| `text` | 1~1000 个字符，支持 `\n` 换行 |
| `x/y` | 文字锚点，允许略微超出舞台 |
| `size` | 8~160 px，默认 28 |
| `align` | `left / center / right` |
| `font` | `mc`（站点 MCBitmap）/ `mono` / `sans` |
| `start/end` | 出现和消失时间；`end` 必须大于 `start` |
| `opacity` | 0~1，关键帧可以继续覆盖 |
| `typewriter` | 逐字显示：`charsPerSecond` 1~80，`punctuationPause` 0~2 秒，`sound` 控制每字提示音 |
| `keyframes` | `x/y/scale/opacity/rotation/color` |

逐字显示时按 `AudioContext` 的谱面时间计算已显示字符，不按帧数。游戏内按 **T** 可以跳过当前文字。

`font` 也可以设为 `custom`，并同时提供 `fontUrl`（P5）：

```json
{ "font": "custom", "fontUrl": "/media/works/file/example.woff2" }
```

字体文件通过编辑器上传到 `/api/upload?kind=file`（支持 `.woff/.woff2/.ttf/.otf`），上传者需要自行确认字体授权。`fontUrl` 为空时回退到站点像素字体。

### image（贴图，P5）

```json
{
  "id": "decoration-1",
  "type": "image",
  "src": "/assets/backgrounds/example.jpg",
  "x": 480, "y": 300,
  "w": 320, "h": 180,
  "rotation": 0,
  "scale": 1,
  "opacity": 1,
  "start": 0,
  "end": 16
}
```

| 字段 | 说明 |
| --- | --- |
| `src` | 站内 `/` 路径或 `https://` URL；不要用 `data:`，二进制请先上传 |
| `x/y` | 图片中心坐标，允许超出舞台 |
| `w/h` | 绘制尺寸，1~舞台两倍 |
| `rotation` | 弧度，-2π~2π |
| `scale` | 0.01~8 |
| `opacity` | 0~1 |
| `start/end` | 出现和消失时间 |
| `keyframes` | `x/y/w/h/rotation/scale/opacity/color` |

图片在战斗框之后、护盾和矛之前绘制，因此适合做场景装饰、对话框贴图或舞台道具；`src` 为空时编辑器显示虚线占位框。图片加载失败不会中断游戏。

### beam（原创龙骨炮）

```json
{
  "id": "cannon-left",
  "type": "beam",
  "x": 150, "y": 300,
  "rotation": 0,
  "scale": 1,
  "start": 3,
  "enterDuration": 0.45,
  "warningDuration": 0.45,
  "chargeDuration": 0.65,
  "fireDuration": 0.5,
  "fadeDuration": 0.35,
  "beamWidth": 36,
  "beamLength": 900,
  "color": "#8fffe1",
  "damage": 8,
  "blockable": true,
  "aim": "soul",
  "keyframes": []
}
```

| 字段 | 说明 |
| --- | --- |
| `x/y` | 炮口坐标 |
| `rotation` | 炮口朝向，弧度；`aim:"soul"` 时在入场帧自动朝向心 |
| `scale` | 炮身缩放，0.1~4 |
| `start` | 开始入场的时间 |
| `enterDuration` | 入场旋转/缩放时长，0~2 秒 |
| `warningDuration` | 预警线时长，0~2 秒 |
| `chargeDuration` | 蓄力时长，0~3 秒 |
| `fireDuration` | 发射时长，0.05~5 秒 |
| `fadeDuration` | 消散时长，0~2 秒 |
| `beamWidth` | 光束宽度，4~200 |
| `beamLength` | 光束最大长度，20~2000 |
| `color` | 光束和炮口颜色 |
| `damage` | 命中扣血，0~99 |
| `blockable` | 为 `true` 时，盾朝向炮口来向即可吸收光束 |
| `keyframes` | `x/y/rotation/scale/opacity/color` |

判定使用旋转矩形与心的判定圆：光束方向上的投影在炮口到 `beamLength` 之间，垂距小于 `beamWidth/2 + hitRadius` 即命中。吸收时光束在盾弧半径处截断，不扣血；未吸收则只结算一次伤害。炮头、骨刺、肋骨环和光束全部由 Canvas 代码绘制，没有使用现成游戏贴图。

### 全局事件

```json
{ "t": 4.5, "type": "shake", "duration": 0.32, "intensity": 5, "sfx": "warn" }
```

| 类型 | 字段 | 说明 |
| --- | --- | --- |
| `shake` | `duration` 0.01~5、`intensity` 0~40 | 屏幕震动 |
| `flash` | `duration` 0.01~3、`alpha` 0~1、`color` | 全屏闪白/闪色 |
| `background` | `color`、`image`、`gradient:{from,to,angle}` | 切换舞台背景；三项至少给一项，图片优先于渐变 |
| `zoom` | `duration`、`scale` 0.2~4 | 以舞台中心缩放，先放后收 |
| `hue` | `duration`、`degrees` -360~360 | 色相脉冲 |
| `particles` | `x/y`、`count` 1~120、`color` | 在指定位置爆出像素粒子 |
| `vignette` | `duration`、`intensity` 0~1 | 暗角 |
| `sound` | `src` 或 `sfx`、`volume` 0~1 | 时间轴音效；上传音频优先，否则播放合成音效 |

所有事件都可以带 `sfx`，取值为 `ding / hit / warn / charge / beam / whoosh / thunder / text`，由 `SynthSfx` 现场合成。事件按 `t` 排序执行，不依赖帧率。`sound` 事件是独立的音效轨：`src` 指向已上传音频，或者只写 `sfx` 使用合成库。上传音频同样需要授权确认，并走 `/api/admin/rhythm/audio`。

### 云端谱面与排行榜（P5，可选）

- 谱面仍以同一份 JSON 为唯一格式；管理员可在编辑器点“保存到云端 D1”，服务端按 `meta.id` 覆盖同 ID 记录。
- 公开读取：`GET /api/rhythm/charts`（列表）、`GET /api/rhythm/chart?id=<id>`（完整 JSON）。
- 管理员写入：`POST /api/admin/rhythm/charts`，body 为 `{ "chart": { ... } }`，需要 `X-Admin-Token`；单份 JSON 上限约 1MB。
- 排行榜：`GET /api/rhythm/scores?chart=<id>&limit=5`、`POST /api/rhythm/scores`。服务端只做字段范围校验和每 IP 每分钟 8 次提交限频，不能证明客户端成绩真实，不能当作竞技排名。
- 云端谱面依赖 `schema/0013_rhythm.sql`；未迁移时游戏和本地编辑器仍可用，排行榜显示离线。


## 4. 完整最小示例

这份谱面只有 1 根矛，可以直接保存为 `rhythm/charts/minimal.json`，再登记到 `index.json`。

```json
{
  "schema": "zfsn.rhythm.chart",
  "version": 1,
  "meta": {
    "id": "minimal",
    "title": "最小谱面",
    "artist": "ZFSN Synth Lab",
    "bpm": 120,
    "offset": 0,
    "duration": 6,
    "difficulty": 1,
    "description": "一根普通矛，用来验证 schema 和护盾判定。",
    "previewStart": 0,
    "audio": { "kind": "synth", "id": "minimal", "license": "original-synth" }
  },
  "stage": { "width": 960, "height": 600, "background": "#07070b" },
  "components": [
    {
      "id": "battle-frame",
      "type": "frame",
      "x": 160, "y": 100, "w": 640, "h": 400,
      "color": "#f5f5f5", "lineWidth": 3
    },
    {
      "id": "soul",
      "type": "soul",
      "x": 480, "y": 300,
      "color": "#5cff8a",
      "hp": 60, "maxHp": 60, "hitRadius": 17
    },
    {
      "id": "spear-01",
      "type": "spear",
      "kind": "normal",
      "start": 1.5,
      "from": { "x": 480, "y": 40 },
      "speed": 280,
      "length": 34,
      "damage": 5,
      "blockable": true,
      "color": "#f5f5f5",
      "aim": "soul"
    }
  ],
  "events": [],
  "settings": {
    "shield": { "radius": 58, "widthDeg": 90, "transition": 0.09 },
    "invincible": 1
  }
}
```

## 5. 黄色反转矛完整示例

下面这份谱面只有 2 根矛：一根普通矛让玩家找方向，一根黄矛从上方绕到下方再冲锋。可以直接保存为 `rhythm/charts/reversal-example.json`。

```json
{
  "schema": "zfsn.rhythm.chart",
  "version": 1,
  "meta": {
    "id": "reversal-example",
    "title": "黄矛示例",
    "artist": "ZFSN Synth Lab",
    "bpm": 120,
    "offset": 0,
    "duration": 6,
    "difficulty": 2,
    "description": "一根普通矛，一根会绕到对侧的黄矛。",
    "previewStart": 0,
    "audio": { "kind": "synth", "id": "reversal-example", "license": "原创合成曲" }
  },
  "stage": { "width": 960, "height": 600, "background": "#07070b" },
  "components": [
    {
      "id": "battle-frame",
      "type": "frame",
      "x": 160, "y": 100, "w": 640, "h": 400,
      "color": "#f5f5f5", "lineWidth": 3
    },
    {
      "id": "soul",
      "type": "soul",
      "x": 480, "y": 300,
      "color": "#5cff8a",
      "hp": 60, "maxHp": 60, "hitRadius": 17
    },
    {
      "id": "normal-01",
      "type": "spear",
      "kind": "normal",
      "start": 1.2,
      "from": { "x": 480, "y": 40 },
      "speed": 360,
      "length": 34,
      "damage": 5,
      "blockable": true,
      "color": "#f5f5f5",
      "aim": "soul"
    },
    {
      "id": "reversal-01",
      "type": "spear",
      "kind": "reversal",
      "start": 2.2,
      "from": { "x": 480, "y": 80 },
      "speed": 360,
      "length": 40,
      "damage": 5,
      "blockable": true,
      "color": "#ffd447",
      "aim": "soul",
      "triggerDistance": 150,
      "pause": 0.45,
      "turnDuration": 0.55,
      "turnDirection": 1
    }
  ],
  "events": [],
  "settings": {
    "shield": { "radius": 58, "widthDeg": 90, "transition": 0.09 },
    "invincible": 1
  }
}
```

实际可玩的四根黄矛版本见 `rhythm/charts/reversal-demo.json`，已登记在 `charts/index.json`。

## 6. 光束炮与文字完整示例

这份谱面可以另存为 `rhythm/charts/beam-example.json`：文字先出现，左侧龙骨炮完成入场、预警、蓄力后发射。它的 `blockable` 为 `true`，盾朝左即可吸收。

```json
{
  "schema": "zfsn.rhythm.chart",
  "version": 1,
  "meta": {
    "id": "beam-example",
    "title": "龙骨炮示例",
    "artist": "ZFSN Synth Lab",
    "bpm": 120,
    "offset": 0,
    "duration": 8,
    "difficulty": 3,
    "description": "一座左侧龙骨炮，配一段逐字文字。",
    "previewStart": 0,
    "audio": { "kind": "synth", "id": "beam-example", "license": "原创合成曲" }
  },
  "stage": { "width": 960, "height": 600, "background": "#07070b" },
  "components": [
    {
      "id": "battle-frame",
      "type": "frame",
      "x": 160, "y": 100, "w": 640, "h": 400,
      "color": "#f5f5f5", "lineWidth": 3
    },
    {
      "id": "soul",
      "type": "soul",
      "x": 480, "y": 300,
      "color": "#5cff8a",
      "hp": 60, "maxHp": 60, "hitRadius": 17
    },
    {
      "id": "caption",
      "type": "text",
      "text": "龙骨炮",
      "x": 480, "y": 170,
      "size": 30, "color": "#8fffe1",
      "align": "center", "font": "mc",
      "start": 0.3, "end": 2.6,
      "typewriter": {
        "enabled": true,
        "charsPerSecond": 8,
        "punctuationPause": 0.2,
        "sound": true
      }
    },
    {
      "id": "cannon-left",
      "type": "beam",
      "x": 150, "y": 300,
      "rotation": 0,
      "scale": 1,
      "start": 1.0,
      "enterDuration": 0.3,
      "warningDuration": 0.3,
      "chargeDuration": 0.4,
      "fireDuration": 0.4,
      "fadeDuration": 0.3,
      "beamWidth": 36,
      "beamLength": 900,
      "color": "#8fffe1",
      "damage": 8,
      "blockable": true,
      "aim": "soul"
    }
  ],
  "events": [
    {
      "t": 2.0,
      "type": "shake",
      "duration": 0.3,
      "intensity": 5,
      "sfx": "warn"
    }
  ],
  "settings": {
    "shield": { "radius": 58, "widthDeg": 90, "transition": 0.09 },
    "invincible": 1
  }
}
```

实际可玩的版本见 `rhythm/charts/beam-demo.json`（三座炮、文字和暗角）。

## 7. 可视化谱面编辑器

打开 `/rhythm/editor.html`。编辑器与游戏共用 `RhythmEngine` 和 `Renderer`，所以舞台预览里的护盾、矛、光束和文字表现与游戏一致。

- 左侧组件库：灵魂、线框、普通矛、黄色反转矛、文字、龙骨光束炮，以及七种全局事件。拖到舞台或直接点击添加。
- 中间舞台：拖动组件改位置；选中后右侧属性面板可精确输入数值。
- 波形：导入本地音乐后显示真实波形；有 BPM 网格、节拍吸附和缩放。导入音乐只用于本地预览；登录管理员后点“上传音频到站点”，会走现有 MEDIA KV 的 8MiB 分片接口，把音频存到 `media/rhythm/audio/`，并把返回 URL 写进 `meta.audio.src`。没有管理员令牌时导出 JSON 里的 `audio.src` 仍是 `local-audio`，游戏会用合成曲占位。
- 快速放矛：在波形上双击节拍点生成普通矛，`Alt`/`Shift` + 双击生成黄色反转矛；生成方向会按右、上、左、下循环，之后可在属性面板改起点。
- 时间轴：每个组件一行，菱形是关键帧；可添加、拖动、复制、删除。全局事件在单独一行。
- 属性面板：记录位置、尺寸、旋转、缩放、透明度、颜色和缓动；矛目前由程序化弹道控制，游戏入口不接受矛关键帧，因此编辑器不会给矛加关键帧。
- 撤销/重做、组件复制粘贴（Ctrl+C / Ctrl+V）、自动保存到 IndexedDB、导入/导出 JSON、从头预览、从当前时间预览、在游戏里试玩。
- “保存为我的默认模板”会把当前组件的常用参数写入浏览器 localStorage；以后从组件库拖入同类组件会套用。可随时“恢复内置默认”。
- 文字组件支持 `mc / mono / sans` 三种已注册字体。自定义字体上传尚未接入：需要先把字体文件放到站点静态目录，并在 `js/core/text.js` 的 `TEXT_FONTS` 里注册，才能被导出谱面引用。

编辑器页面本身是静态文件，真正防止别人写库仍要靠管理员 API 的 `X-Admin-Token`；页面上的“管理员”横幅只是提示，不是权限边界。

## 8. 校验与测试

```powershell
node --test tests/rhythm-schema.test.mjs tests/rhythm-replay.test.mjs tests/rhythm-docs.test.mjs tests/rhythm-editor-store.test.mjs
```

校验器会返回 `{ ok, errors, warnings }`，错误路径精确到 `components[3].keyframes[2].t`。游戏入口额外调用 `assertPlayable()`：当前引擎接受 `normal / reversal / text / beam` 组件和七种全局事件；矛使用程序化弹道，不接受关键帧，入口会明确报错。

## 9. 当前边界

- P1~P3 已实现 `normal`、`reversal`、`text`、`beam` 组件和 `shake / flash / background / zoom / hue / particles / vignette` 事件。
- P4 已实现本地可视化编辑器；谱面导出是完整的 v1 JSON，但管理员上传到 KV/D1、音频上传、排行榜和服务端防刷尚未接入。
- 文字支持逐字显示、标点停顿和每字合成音；游戏内按 T 跳过。字体目前只接受 `mc / mono / sans`。
- 光束炮的 `x/y/rotation/scale/opacity/color` 可由关键帧控制，尺寸和五段时长目前使用组件固定参数。
- 音频目前是原创合成曲；以后接入用户上传音乐时，`audio.kind` 改成 `url`，并把文件通过管理员接口上传到 KV，不能在 JSON 里塞 data URL。
- 矛的关键帧运动留给后续版本；当前编辑器对矛只开放弹道参数。

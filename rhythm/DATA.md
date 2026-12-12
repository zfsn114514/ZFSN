# 节拍护盾 · 谱面格式 DATA.md

当前版本：`zfsn.rhythm.chart` v1（P1：心形、护盾、普通矛、HP、选曲、结算）。

## 1. 基本约定

- 时间单位统一为 **秒**，允许小数。BPM 只用于编辑器网格和生成器，运行时不再把拍换算成秒。
- 坐标系：左上角为 `(0, 0)`，右下角为 `(stage.width, stage.height)`，单位为逻辑像素。P1 默认 `960 × 600`。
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
| `audio` | object | `{kind:"synth", id}` 或 `{kind:"url", src, license}` |

`audio.kind:"synth"` 表示由 `rhythm/js/core/audio.js` 现场合成原创曲；`kind:"url"` 预留给以后上传的音乐，`license` 建议填写 `CC0` / `本人原创` / 其他授权说明。

### stage

```json
{ "width": 960, "height": 600, "background": "#07070b" }
```

`width` 320~1920，`height` 240~1080。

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
- P1 中玩家不能移动心；心的位置由谱面决定。
- `keyframes` 可记录 `x/y/color`（P1 读取这三个；`rotation/scale/opacity` 已在格式中预留）。
- 其他颜色只影响显示；数据结构没有绑定绿色玩法。

### frame

```json
{
  "id": "battle-frame",
  "type": "frame",
  "x": 160, "y": 100, "w": 640, "h": 400,
  "color": "#f5f5f5", "lineWidth": 3
}
```

战斗框。P1 读取 `x/y/w/h/color/lineWidth`；可选 `keyframes`。

### spear（普通矛）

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
| `kind` | `normal`（P1 已实现）/ `reversal`（黄矛，P2 预留） |
| `start` | 出现时间，0~duration |
| `from` | 出现坐标，可略微超出舞台 |
| `speed` | 像素/秒，10~4000 |
| `length` | 绘制和判定的矛长，4~400 |
| `damage` | 命中扣血，0~99 |
| `blockable` | 是否能被盾牌格挡 |
| `aim` | `"soul"` 自动朝心，或一个弧度值 |
| `color` | `#RRGGBB` |

**判定**：矛头第一次进入 `shield.radius` 时，用“心 → 矛头”的来向与护盾中心角比较；差值在 `widthDeg/2 + 6.3°` 内则格挡。未格挡的矛继续飞到 `soul.hitRadius` 内才扣血。

**格挡等级**：成功格挡后，用 `|差值| / (widthDeg / 2)` 给出 `PERFECT`（≤0.22）、`GREAT`（≤0.55）、`GOOD`（≤0.90）、`BAD`（≤1.20）。等级影响基础分（150/120/95/60）、火花数量、扩散环、浮动文字颜色和格挡音高；连击加成固定为 `当前连击 × 5`。等级不需要写进谱面，由引擎按盾弧宽度和来向实时计算。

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

## 5. 校验与测试

```powershell
node --test tests/rhythm-schema.test.mjs tests/rhythm-replay.test.mjs
```

校验器会返回 `{ ok, errors, warnings }`，错误路径精确到 `components[3].keyframes[2].t`。游戏入口额外调用 `assertPlayable()`：P1 会明确拒绝 `reversal`、全局事件和矛关键帧，避免“谱面能载入但行为不对”。

## 6. 当前边界

- P1 只实现 `normal` 矛；黄矛 `reversal` 的字段已保留，但引擎会拒绝播放。
- `events` 已保留结构，但 P1 不会执行全局事件（震动、闪白、文字等）。
- 音频目前是原创合成曲；以后接入用户上传音乐时，`audio.kind` 改成 `url`，并把文件通过管理员接口上传到 KV，不能在 JSON 里塞 data URL。
- 普通矛是直线瞄准心；关键帧控制矛运动留给编辑器批次。

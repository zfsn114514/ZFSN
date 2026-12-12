# ULB 网页版 · 数据格式说明

网页版第一阶段的全部战斗内容都在 `ulb/data/phase1.json` 里。
改数值 → 刷新页面即生效（`?v=2` 或强刷可绕过缓存）；改动后建议先跑一次校验：

```bash
node --no-warnings ulb/tools/validate-data.mjs
```

---

## 1. 顶层字段

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `id` | string | 关卡标识，仅用于标识 |
| `title` / `subtitle` | string | 标题文字（结算页 / 画面顶部会用） |
| `box` | object | 战斗框：`x, y, w, h`，逻辑坐标基于 640×480 画布 |
| `player` | object | `hp` 初始血量、`speed` 移动速度（像素/秒）、`level` 等级（仅显示） |
| `script` | array | 剧本步骤列表，按顺序执行 |

## 2. 剧本步骤（script 数组元素）

| `type` | 字段 | 说明 |
| --- | --- | --- |
| `dialogue` | `lines: string[]` | 对话框逐行打出；1.6s + 每字 0.022s 后自动继续，点击/按键可跳过 |
| `wave` | `name, duration, events[]` | 一波弹幕，`duration` 为持续秒数 |
| `wait` | `duration` | 空拍，让上一波弹幕飞完 |
| `title` | `text, duration` | 画面中央大字（阶段提示） |

## 3. 波次事件（wave.events 数组元素）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `at` | number | 相对本波开始的秒数，必须 ≥ 0 |
| `repeat` | object? | `{ every, times }`：每隔 `every` 秒生成一次，共 `times` 次 |
| `spawn` | object | 一次生成的弹幕描述 |
| `spawns` | object[] | 一次生成多条（同一时刻） |

## 4. 弹幕描述（spawn）

通用字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `pattern` | string | `boneV` / `boneH` / `boneWall` / `blaster` |
| `color` | `white` \| `blue` \| `orange` | 蓝：移动才受伤（静止安全）；橙：静止才受伤（必须一直动）；白：碰到就掉血 |
| `damage` | number | 单次伤害，默认 3（冲击波 4） |
| `life` | number | 存活秒数，超时自动回收 |

### `boneV` 竖直骨

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `from` | `bottom` | `bottom` 从下往上，`top` 从上往下 |
| `x` | 框中心 | 数字或 `"random"` |
| `count` / `spacing` | 1 / 46 | 一次生成 `count` 根，横向间隔 `spacing` |
| `length` | 72 | 骨头长度 |
| `speed` | 120 | 移动速度（像素/秒） |

### `boneH` 横骨

`from`（`left`/`right`）、`y`（数字或 `"random"`）、`count`、`spacing`、`length`、`speed`，含义同上。

### `boneWall` 骨墙

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `from` | `left` | 从哪一侧推过来 |
| `gap` | 60 | 缺口高度 |
| `gapY` | 随机 | 缺口顶部 y 坐标；不填则随机 |
| `thick` | 26 | 墙体厚度 |
| `speed` | 110 | 推进速度 |

### `blaster` 加斯特冲击波

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `side` | `top` | 从哪条边射入：`top` / `bottom` / `left` / `right` |
| `offset` | 0.5 | 沿边的位置，0~1，可写 `"random"` |
| `warn` | 0.65 | 蓄力秒数（此时无伤害） |
| `fire` | 0.45 | 光柱持续秒数 |
| `width` | 44 | 光柱宽度 |

---

## 5. 三个完整示例

### 示例 A：一个完整阶段（最小可用）

```json
{
  "id": "demo",
  "title": "DEMO",
  "box": { "x": 37, "y": 246, "w": 566, "h": 132 },
  "player": { "hp": 92, "speed": 150, "level": 19 },
  "script": [
    { "type": "title", "text": "PHASE 1", "duration": 1.2 },
    { "type": "dialogue", "lines": ["* 试一下。"] },
    {
      "type": "wave",
      "name": "WARM UP",
      "duration": 6,
      "events": [
        {
          "at": 0.2,
          "repeat": { "every": 0.8, "times": 6 },
          "spawn": { "pattern": "boneV", "x": "random", "length": 70, "speed": 150, "from": "bottom" }
        }
      ]
    }
  ]
}
```

### 示例 B：一条复用的弹幕模板（用 `spawns` 一次打出组合）

```json
{
  "at": 2.0,
  "repeat": { "every": 2.5, "times": 3 },
  "spawns": [
    { "pattern": "boneH", "y": "random", "length": 566, "speed": 190, "from": "left", "color": "blue", "life": 4.2 },
    { "pattern": "blaster", "side": "right", "offset": "random", "warn": 0.6, "fire": 0.4, "width": 42 },
    { "pattern": "boneWall", "from": "left", "gap": 64, "speed": 140 }
  ]
}
```

把这段放进任意 `wave.events` 即可同时出现「蓝骨横扫 + 右侧冲击波 + 骨墙」，不需要改引擎。

### 示例 C：加一个新波次（不改代码）

在 `script` 里加一个对象即可，例如高压版：

```json
{
  "type": "wave",
  "name": "OVERDRIVE",
  "duration": 12,
  "events": [
    { "at": 0, "repeat": { "every": 0.35, "times": 30 },
      "spawn": { "pattern": "boneV", "x": "random", "length": 90, "speed": 190, "from": "bottom" } },
    { "at": 1, "repeat": { "every": 1.8, "times": 6 },
      "spawn": { "pattern": "blaster", "side": "top", "offset": "random", "warn": 0.55, "fire": 0.4 } }
  ]
}
```

---

## 6. 缓存

`_headers` 里给 `/ulb/data/*` 设了 `max-age=0, must-revalidate`，改数据后普通刷新即可拿到新版本；
`/ulb/assets/*`（图片、音乐）走长缓存，替换同名文件需要改名或加 `?v=` 版本号。

## 7. 加新弹幕图案（要动代码的唯一情况）

`ulb/js/bullets.js` 里的 `PATTERNS` 对象增加一个函数即可，签名 `(spec, ctx) => Bullet[]`；
`MOTIONS` 里可增加新的运动函数（`linear` / `accel` / `sine` / `static` 已内置）。
新增后记得把图案名加进 `ulb/tools/validate-data.mjs` 的 `PATTERNS` 白名单。

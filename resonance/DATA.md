# 残响协议 · 数据手册（DATA.md）

这个游戏的所有战斗内容都在 `resonance/data/` 的 JSON 里，引擎代码只负责「按数据跑」。
改完 JSON 不需要动一行 JS，刷新页面就能看到效果。

```
resonance/
├── index.html          页面外壳（HUD / 覆盖层 / 触屏控件）
├── js/
│   ├── main.js         引导：读参数 → 载数据 → 建引擎 → 接 UI
│   ├── engine.js       固定 60Hz 主循环 + 状态机（ready/playing/paused/win/lose）
│   ├── phases.js       阶段时间轴：把阶段+攻击编译成「时间点 → 发射」
│   ├── bullets.js      弹幕系统：模板 → 对象 → 移动器 → 判定 → 绘制
│   ├── player.js       玩家移动 / 无敌帧 / 冲刺
│   ├── collision.js    圆-圆碰撞、夹取、随机数
│   ├── render.js       Canvas 绘制（Boss、场地、玩家、调试面板）
│   ├── input.js        键盘 + 触屏摇杆
│   ├── hud.js          DOM HUD
│   ├── audio.js        WebAudio 合成音效（无音频文件）
│   ├── storage.js      本地最佳用时
│   ├── data.js         加载 / 合并模组 / 热重载
│   └── schema.js       数据校验（浏览器与 Node 共用）
├── data/
│   ├── boss.json       场地、玩家数值、阶段、台词、UI 文案
│   ├── templates.json  弹幕模板：长相 + 规则 + 移动方式
│   ├── attacks.json    攻击：什么时候、从哪、几颗、朝哪、多快
│   └── mods/           模组包（示例：example-mod.json）
└── tools/
    └── validate-data.mjs  命令行校验
```

---

## 1. 约定（先看这一节，能省很多调试）

| 项目 | 约定 |
|---|---|
| 逻辑分辨率 | 960 × 540（画布按窗口等比缩放并居中，不会拉伸） |
| 场地 | `arena {x,y,w,h}`，默认 240/96/480/336；战斗只在框内发生 |
| 角度 | 度。`0` = 向右，`90` = 向下，`180` = 向左，`270` = 向上 |
| 弹幕速度 | 像素 / 秒 |
| 玩家速度 | 像素 / 帧（60fps 下），所以 `3.1` ≈ 186 px/秒 |
| 判定半径 | 弹幕 = `size × 0.72`，玩家 = `player.hitRadius`；都小于显示图形 |
| 时间轴 | 攻击的 `at` 是**相对本阶段开头**的秒数 |
| 数值上限 | 单条攻击 `count ≤ 64`（引擎再截断）、校验层允许到 120；同时存活上限 1100 颗 |

### harm 四种规则（这是玩法区分的核心）

| harm | 名字 | 判定 |
|---|---|---|
| `touch` | 碰到就疼 | 只要重叠就掉血 |
| `move` | 静默场 | **只有你在动**时才掉血；站着不动是安全的 |
| `idle` | 脉冲场 | **只有你不动**时才掉血；必须一直走 |
| `dir` | 单向幕 | 只有当你**没在顺着它飞的方向走**时才掉血（贴着同向走是安全的） |

> `dir` 的数学判定：把「玩家本帧位移方向」和「弹幕速度方向」做点积，`≥ 0.5` 视为顺着走 → 不受伤。

---

## 2. `boss.json`

```jsonc
{
  "id": "resonance-protocol",     // 必填。本地存档按它区分
  "version": 1,                    // 建议跟着数据一起 +1，便于排查旧缓存
  "title": "残响协议",
  "subtitle": "RESONANCE PROTOCOL",
  "arena": { "x": 240, "y": 96, "w": 480, "h": 336 },

  "player": {
    "hp": 14,                      // 血量（整数，1–999）
    "speed": 3.1,                  // 像素/帧，(0,20]
    "radius": 6.5,                 // 仅显示用
    "hitRadius": 4.2,              // 判定半径，(0,40]
    "iframes": 1.0,                // 受击后无敌秒数，0–5
    "dash": {
      "distance": 64,              // 冲刺位移，(0,400]
      "cooldown": 4.5,             // 冷却秒数，0.2–30
      "invuln": 0.22               // 冲刺期间的额外无敌，0–2
    }
  },

  "palette": { "core": "#ff5f6d", "coreDim": "#7a2430",
               "player": "#e9f2ff", "playerGlow": "#7fe0ff" },

  "phases": [ /* 见下 */ ],

  "ui": {
    "winTitle": "相位稳定",
    "winText": "你把噪声推回了井底，塔重新亮起一格。",
    "loseTitle": "信号丢失",
    "loseText": "你被自己的噪声淹没了。"
  }
}
```

### 阶段对象

```jsonc
{
  "id": "p1_carrier",              // 必填，唯一；模组按 id 打补丁
  "name": "载波 · 漂移",           // HUD 上显示
  "duration": 24,                  // 3–180 秒；跑完就进下一段，最后一段跑完 = 胜利
  "bg": "#080a12",                 // 画布底色
  "tint": "#7fe0ff",               // 边框/网格/ Boss 光晕的主色
  "intro": {                       // 进阶段时的台词卡片（可省略）
    "who": "失调之核",
    "text": "信号还在。你听见的每一下，都是别人没说完的话。",
    "duration": 2.6                // 台词停留秒数
  },
  "outro": "……你只是把噪声推远了一点。",  // 通关这一段时的 toast（可省略）
  "attacks": [                     // 引用的攻击 id；也可写成 {id, at} 覆盖起手时间
    "a_burst_intro",
    { "id": "a_sine_curtain", "at": 6.0 }
  ]
}
```

Boss 血量条 = **阶段进度**（时间驱动），玩家没有攻击键，赢的方式是撑到最后一段结束。

---

## 3. `templates.json`（弹幕模板）

一个模板决定「一颗弹幕长什么样、怎么飞、碰到算什么」。

```jsonc
"t_shard": {
  "name": "加速碎片",      // 仅备注，给人看
  "shape": "diamond",     // dot | ring | cross | chevron | diamond
  "size": 5,              // 显示半径，(0,60]；判定 = size×0.72
  "color": "#ff9f6b",     // #rgb / #rrggbb
  "life": 7,              // 存活秒数，(0,60]
  "harm": "touch",        // touch | move | idle | dir
  "damage": 1,            // 掉几点血，0–99，默认 1
  "mover": { "type": "accel", "ax": 0, "ay": 46 }
}
```

以 `_` 开头的键（如 `_comment`）会被当成注释，不参与校验和加载。

### mover 六种

| type | 参数 | 行为 |
|---|---|---|
| `linear` | — | 按发射速度直线飞 |
| `accel` | `ax`,`ay`（px/s²） | 持续加速，可做「先慢后快」的碎片 |
| `sine` | `amp`（px，≤400）、`freq`（Hz，≤12） | 沿飞行方向前进，同时在垂直方向正弦摆动 |
| `homing` | `turn`（度/秒，≤720）、`maxSpeed`（px/s） | 逐渐转向玩家，转向速度有上限 |
| `ring` | `speed`（径向 px/s）、`angular`（弧度/秒） | 从出生点螺旋外扩 |
| `orbit` | `speed`（半径增长速度）、`angular`（弧度/秒）、`radius`（最大半径，默认 92） | 绕着出生点转圈 |

形状（`shape`）不只是好看：`dot / ring / cross / chevron / diamond` 五种轮廓让色弱玩家也能靠轮廓区分四种规则。

---

## 4. `attacks.json`（发射配方）

一条攻击 = 一次（或重复若干次）发射事件。

```jsonc
"a_shard_accel": {
  "name": "碎片加速",
  "at": 13.5,                       // 阶段内起手时间，0–300 秒
  "template": "t_shard",            // 必填，引用 templates 里的 id
  "repeat": { "interval": 0.55, "count": 20 },   // 共 20 次，每次间隔 0.55s
  "spawn": { "from": "boss" },      // 从哪发射，见下表
  "params": {
    "count": 2,                     // 每次发射几颗（1–64）
    "spread": 34,                   // 扇形总角度（0–360）
    "angle": 90,                    // 基准方向（度）
    "speed": 58,                    // px/s
    "speedVar": 18,                 // 每颗随机 ±18 px/s（让弹幕不呆板）
    "life": 6,                      // 覆盖模板的 life（可省略）
    "size": 5                       // 覆盖模板的 size（可省略）
  }
}
```

`spread` 的排布：`count = 1` 时直接取 `angle`；`spread ≥ 360` 时按圆周均分（环形爆发）；否则在 `angle ± spread/2` 之间均分。

### spawn 四种来源

| from | 额外字段 | 位置 |
|---|---|---|
| `boss` | — | 战斗框顶部中线（Boss 就在框上方，视觉上像它打进来的） |
| `center` | — | 场地正中心 |
| `point` | `x`,`y` | 指定逻辑坐标 |
| `edge` | `edge`: `top/bottom/left/right`、`jitter`（0–1200） | 该边中点附近随机抖动 `jitter` 像素 |

> 弹幕超出场地 160px 后自动回收；同时存在上限 1100 颗，超出后新的不再生成（保护帧率）。

---

## 5. 模组（不改引擎换内容）

### 用法

| 方式 | 说明 |
|---|---|
| `?mod=example-mod` | 加载 `data/mods/example-mod.json` |
| `?mod=/resonance/data/mods/xxx.json` | 同源绝对路径 |
| `?mod=https://example.com/x.json` | 跨域（对方必须带 `Access-Control-Allow-Origin`） |
| `data:` / `blob:` / `javascript:` | **拒绝**，避免把任意内容塞进数据管线 |

页面顶部会 toast 出模组名，`document.title` 也会加上模组名。

### 合并规则

- `templates` / `attacks`：按 key **逐条覆盖**，新 key 直接追加。
- `phases`：按 `id` **局部打补丁**（只写想改的字段），新 id 追加到末尾。
- `boss`：浅合并（例如只改 `ui.winTitle`）。
- `_remove: { attacks:[], templates:[], phases:[] }`：从结果里删掉指定条目。

---

## 6. 调试、热重载与缓存

| 操作 | 效果 |
|---|---|
| `?debug=1` 或 `F1` / `` ` `` | 显示判定框、FPS、弹幕数、阶段与剩余时间、时间轴 |
| `?nocache=1` | 三个 JSON 加时间戳并 `no-store`，专治「改了没生效」 |
| `R`（调试模式或 `?nocache=1` 下，或 Shift+R） | 重新 fetch 数据并在**当前阶段当前位置**热重载，不刷新页面 |
| `window.__resonance` | 控制台里可直接读 `engine / bundle / player / runner`，自动化测试也用它 |

缓存策略：`_headers` 没有给 `/resonance/data/*.json` 设长缓存，所以部署后即是新数据；
若浏览器仍拿旧副本，用 `?nocache=1` 或任意 `?v=2` 参数即可绕开。

---

## 7. 校验（提交前必跑）

```bash
node resonance/tools/validate-data.mjs          # 只校验三个主文件
node resonance/tools/validate-data.mjs --mods   # 连 data/mods/*.json 一起校验
npm run resonance:check                         # 同上（等价于 --mods）
```

- 退出码 `0` = 通过（可能有警告），`1` = 有错误。
- 报错格式是 `路径：说明`，例如 `attacks.a_big.params.count：范围 1–120`。
- 页面加载时也跑同一套规则：数据不合法会直接弹出「数据载入失败」并列出前 8 条错误，不会带病开打。

浏览器端回归（需要本地静态服务或线上地址）：

```bash
npm run resonance:serve        # 另开一个终端：http://127.0.0.1:18791/resonance/
npm run resonance:test         # 真实 Chrome 跑：开始/移动/冲刺/暂停/胜负/模组/移动端
```

---

## 8. 三个完整示例

### 示例 A：一个完整阶段（直接贴进 `boss.json` 的 `phases`）

```json
{
  "id": "p_silence",
  "name": "静默 · 收束",
  "duration": 22,
  "bg": "#0a0f14",
  "tint": "#8fd6ff",
  "intro": {
    "who": "失调之核",
    "text": "安静一点。让我听听你还剩下多少。",
    "duration": 2.4
  },
  "outro": "……原来你也会安静。",
  "attacks": [
    { "id": "a_burst_intro", "at": 2.5 },
    { "id": "a_static_pool", "at": 8.0 },
    { "id": "a_pulse_grid", "at": 14.0 }
  ]
}
```

### 示例 B：一个自定义弹幕模板（贴进 `templates.json`）

「会拐弯的细针」：先直线飞，再逐渐追人，但转向很慢，所以永远追不上——用来逼玩家换位。

```json
"t_lazy_needle": {
  "name": "慢针",
  "shape": "chevron",
  "size": 6,
  "color": "#a8ff9e",
  "life": 10,
  "harm": "touch",
  "damage": 1,
  "mover": { "type": "homing", "turn": 26, "maxSpeed": 110 }
}
```

配套攻击（贴进 `attacks.json`）：

```json
"a_lazy_needle_fan": {
  "name": "慢针扇",
  "at": 4.0,
  "template": "t_lazy_needle",
  "repeat": { "interval": 1.4, "count": 8 },
  "spawn": { "from": "edge", "edge": "left", "jitter": 120 },
  "params": { "count": 3, "spread": 40, "angle": 0, "speed": 120, "speedVar": 8 }
}
```

### 示例 C：一个完整模组包（放进 `data/mods/`）

这个模组：新增一个模板、一条攻击、一个第四阶段，并把第二阶段从 30s 改成 26s。
（仓库里的 `data/mods/example-mod.json` 就是它的实际版本，可以直接 `?mod=example-mod` 试。）

```json
{
  "id": "mod-slice",
  "name": "静噪切片",

  "templates": {
    "t_lancet": {
      "name": "细针",
      "shape": "diamond",
      "size": 5,
      "color": "#9ef0c0",
      "life": 6,
      "harm": "touch",
      "damage": 1,
      "mover": { "type": "linear" }
    }
  },

  "attacks": {
    "a_lancet_fan": {
      "name": "细针扇",
      "at": 1.5,
      "template": "t_lancet",
      "repeat": { "interval": 1.2, "count": 10 },
      "spawn": { "from": "edge", "edge": "top", "jitter": 200 },
      "params": { "count": 9, "spread": 120, "angle": 90, "speed": 138, "speedVar": 12 }
    }
  },

  "phases": [
    { "id": "p2_phase_shift", "duration": 26 },
    {
      "id": "p4_slice",
      "name": "切片 · 静噪",
      "duration": 18,
      "bg": "#08120f",
      "tint": "#9ef0c0",
      "intro": { "who": "失调之核", "text": "把噪声切成薄片，你就能看见里面剩下什么。", "duration": 2.2 },
      "outro": "……薄片里什么都没有。",
      "attacks": ["a_lancet_fan", "a_static_pool"]
    }
  ]
}
```

---

## 9. 常见坑

1. **改了没生效**：加 `?nocache=1`；或按 `R` 热重载。
2. **弹幕看不见**：`spawn.from = "point"` 忘了写 `x/y`、`angle` 方向朝外（比如从 top 边缘却写 `angle: 270`，它直接飞出场地）。
3. **太简单 / 太难**：优先调 `params.count`、`params.speed`、`repeat.interval`；`repeat.count × params.count` 是屏幕上的压力总量。
4. **帧率掉**：同时存活超过 ~600 颗就要注意；把 `life` 缩短、或把 `repeat.interval` 拉长。
5. **触屏按 DASH 没反应**：没输入方向时会朝「上次移动方向」冲；从来没动过则朝上冲。

---

## 10. 原创与替换

角色（失调之核 / 校准者）、台词、五种弹幕形状、场地视觉和所有音效都是本项目的原创内容，
不依赖任何现有游戏或同人游戏的素材。想换美术或音乐时：

- 美术：改 `render.js` 里的形状绘制，或给模板加 `sprite` 字段（需要自己加绘制分支）。
- 音效：`audio.js` 的 `sfx()` 里按名字合成，替换成 `<audio>` 或 Oscillator 均可。
- 音乐：`audio.js` 的 `startDrone()` 是底噪；想接完整 BGM 时把音频文件放进 `resonance/`，
  但注意单文件 25 MiB 上限（Cloudflare 静态资源限制），大文件应放 KV / 外链。

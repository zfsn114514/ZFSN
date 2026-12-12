# ULB 网页版 · 数据格式说明

网页版的所有战斗内容都在 `ulb/data/` 下：`manifest.json` 是关卡目录，每个阶段一个 JSON 文件
（`phase1.json` / `phase15.json` / `phase2.json`）。改数值 → 刷新页面即生效（`?v=2` 或强刷可绕过缓存）；
改动后建议先跑一次校验：

```bash
node --no-warnings ulb/tools/validate-data.mjs
```

---

## 0. 关卡目录 manifest.json

选阶段界面完全由这个文件生成，加一个阶段不必改引擎代码。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `version` | number | 数据结构版本，当前为 `2` |
| `phases` | array | 阶段列表，顺序即界面顺序 |
| `phases[].id` | string | 唯一 id，也用于 `?phase=xxx` 直达 |
| `phases[].label` | string | 按钮上的名字，如 `PHASE 1.5` |
| `phases[].note` | string | 按钮下的一行小字（选关卡片副标题） |
| `phases[].clearText` | string | 通关结算页显示的一句话 |
| `phases[].file` | string | 相对 `ulb/data/` 的文件名 |
| `phases[].status` | `open` \| `soon` | `soon` 显示为「制作中」且不可点 |

新增一个阶段：把新 JSON 放进 `ulb/data/`，在 `phases` 里加一条 `status: "open"` 的记录即可。

---

## 1. 顶层字段

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `id` | string | 关卡标识，仅用于标识 |
| `title` / `subtitle` | string | 标题文字（结算页 / 画面顶部会用） |
| `box` | object | 战斗框：`x, y, w, h`，逻辑坐标基于 640×480 画布 |
| `player` | object | `hp` 初始血量、`speed` 移动速度（像素/秒）、`level` 等级（仅显示）、`soul` 灵魂模式（见第 8 节） |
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
| `pattern` | string | `boneV` / `boneH` / `boneWall` / `blaster` / `knife` |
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
    { "pattern": "boneH", "y": "random", "length": 230, "speed": 190, "from": "left", "color": "blue", "life": 4.2 },
    { "pattern": "blaster", "side": "right", "offset": "random", "warn": 0.6, "fire": 0.4, "width": 42 },
    { "pattern": "boneWall", "from": "left", "gap": 64, "speed": 140 }
  ]
}
```

把这段放进任意 `wave.events` 即可同时出现「蓝骨横扫 + 右侧冲击波 + 骨墙」，不需要改引擎。`length` 建议 200–260，别写满框宽：帧伤害下全宽横骨等于无处可躲。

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

### `knife` 落刀

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `x` | 框中心 | 落点 x，数字或 `"random"` |
| `warn` | 0.7 | 预警秒数，此时只画闪烁的落点竖线，无伤害 |
| `accel` | 1400 | 下落加速度（像素/秒²），越大越突然 |
| `speed` | 180 | 初速 |
| `count` | 1 | 一次落几把，落点横向散开 `spacing` |

---

## 8. 灵魂模式（player.soul）

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `mode` | `red` | `red` 自由移动；`blue` 重力模式，只能左右走 + 跳跃 |
| `gravity` | 1500 | 仅 `blue`：重力加速度（像素/秒²） |
| `jump` | 460 | 仅 `blue`：起跳初速度。跳跃高度 ≈ `jump² / (2·gravity)`，默认约 70px |

`blue` 模式下方向键 ↑ / W 起跳，落地自动吸附框底；空中仍可左右修正。

## 9. 自定义脚本：现状说明

**没有** eval / Function 型脚本钩子，这是刻意的：模组 JSON 可能来自他人，字符串执行等于把站点交给对方。
纯数据能表达的（速度、数量、角度、间隔、生命周期、图案、运动）都已经参数化；
确实需要新玩法时，按第 7 节在 `ulb/js/bullets.js` 里加一个图案或运动函数，再在数据里引用它的名字。

## 10. 素材与表情（改美术时看这里）

| 文件 | 来源 | 说明 |
| --- | --- | --- |
| `sans_body.png` | 解包帧 `Example\_0.png` 裁片（116×102） | 整段身体（夹克+手臂+腿）原样裁下来，按原尺寸贴，接缝和原版一致 |
| `sans_head.png` | `Sans Head\Animation 0` | 平常脸（眼窝带高光），按 2 倍绘制成 62×62 |
| `sans_head_blink.png` | `Animation 13` | 眨眼，每 4.2s 闭 0.12s |
| `sans_head_angry.png` | `Animation 16` | 受击时换成无高光的死眼 |
| `sans_head_glow.png` | `Animation 36` | 出招时右眼燃蓝（原版这张就是这个用途） |

位置常量在 `js/render.js` 顶部的 `SANS`：`bodyTop = -100`、`headTop = -152`（相对脚底 feet）。
换素材时只要保持「头 31×31、2 倍绘制」这个约定，偏移不用改。

## 11. 伤害模型：帧伤害与 KR

原版 Sans 战没有「打一下进无敌」这回事，贴着就是每帧掉血。所以伤害分两种，写在阶段顶层：

```json
"damage": { "mode": "frame", "dps": 20, "karma": 7, "karmaMax": 18 }
```

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `mode` | `frame` \| `iframes` | `frame`：接触期间按 `dps` 每帧结算，没有无敌；`iframes`：命一次掉一次血，然后 1.15s 无敌（老行为） |
| `dps` | number | 每秒伤害。20 表示站着不动约 4.6s 掉光 92 血；同时压到几根骨头就叠几份 |
| `karma` | number | 接触时每秒积攒的 KR 点数；池子上限见 `karmaMax` |
| `karmaMax` | number | KR 池上限 |

KR 的结算：只要池子里还有值，就按 4 HP/s 持续抽血，池子按 5/s 消退；
血条右侧那段紫色就是「接下来会被 KR 吃掉的血」，数字区会显示 `KR n`。

单个弹幕可以覆盖 dps：在 spawn 里写 `"dps": 40` 就比阶段默认更疼。

校验脚本会打印 `帧伤害 20/s，站着不动约 4.6s 掉光血`，`dps` 高到 2s 内必死会警告。

## 12. 难度探针（`npm run ulb:bot`）

改完数值不知道会不会太狠时，跑一次贪心机器人：

```bash
node tools/dev/static-server.mjs 18791     # 先起本地静态服务
npm run ulb:bot  -- http://127.0.0.1:18791 4
```

它按 1/60 步长直接推进引擎（不占真实时间），用一个「选 0.35 秒后最不危险位置」的机器人
把每个阶段跑 4 遍，输出通关率、平均剩余 HP、首次受击时间、同屏最多弹幕。

机器人比人笨（不会绕大圈、不会预判刀线），所以它是**难度下界**：
它都能稳定通关，人类一般更宽松；它一次都过不去，多半那段有躲不掉的布局。

当前基线（dps 20 / karma 7）：

| 阶段 | 机器人通关率 | 平均剩余 HP |
| --- | --- | --- |
| PHASE 1 | 4/4 | ~32 |
| PHASE 1.5 | 4/4 | ~68 |
| PHASE 2 | 4/4 | ~14 |
| PHASE 3 | 4/4 | ~30 |

## 13. 连战（FULL RUN）

选关界面多了 `FULL RUN · 连续四阶段`：按 manifest 里开放的阶段顺序连着打。

- 阶段之间继承血量：过关时按「剩余 + 上限 20%，且至少补到 55」结算，上限 92。
- 过关后停 1.7 秒看结算，自动进下一段；左上角一直显示 `FULL RUN 2/4 · PHASE 1.5`。
- 中途倒下就整轮结束，结算显示倒在第几段和总战斗时间；四段全清显示 `FULL RUN CLEAR`。
- RETRY / RESTART / MENU 都会退出连战，回到单段模式。

难度探针里也带连战模拟（同样的补给规则）：

```bash
npm run ulb:bot -- http://127.0.0.1:18791 2
# 连战第 1 次：3/4 段  p1:过(75) -> p15:过(63) -> p2:过(8) -> p3:倒(0)
```

## 14. 音乐

阶段数据里可以写 `music`，不给就用默认的审判曲（`Judgement_Intro.ogg` → `Judgemet_Loop.ogg` 前奏接循环）。

```json
"music": { "loop": "bgm_phase2.ogg" }
```

| 写法 | 行为 |
| --- | --- |
| 不写 `music` | 默认审判曲：intro 播完接 loop |
| `{"intro": "a.ogg", "loop": "b.ogg"}` | 先播 intro，结束接 b 循环 |
| `{"loop": "a.ogg"}` 或只给 `intro` | 单曲整段循环 |
| `"music": false` | 该阶段不放音乐 |

文件名相对 `ulb/assets/audio/`，校验脚本会检查文件是否存在、后缀是否为 ogg/mp3/wav。

当前分配：Phase 1 审判曲 / Phase 1.5 `bgm_slaughter.ogg` / Phase 2 `bgm_phase2.ogg` / Phase 3 `bgm_phase3.ogg`。
后三首是整轨 OGG（3.5–9.8MB），首次进阶段会边下边播；`/ulb/assets/*` 走长缓存，换曲请改名或加 `?v=`。

## 15. 攻击音效与收尾

- `spawn` 里可以写 `sound` 指定音效名，不写就按图案取默认：`blaster` → `blaster`、`knife` → `knife`、`boneWall` → `slam`，写 `""` 静音。
- 音效文件放在 `ulb/assets/audio/`，命名 `sfx_*.ogg`；音量在 `main.js` 顶部的 `SFX_GAIN` 里调。
- 弹幕从预警进入实体的那一刻播一次；同一帧同一种音效只响一次（骨墙两块不会叠音）。
- 受击音 `sfx_hurt.ogg`、打字音 `sfx_text.ogg`：原来是 WAV，Chrome 的 `decodeAudioData` 直接报
  `Unable to decode audio data`，等于一直是哑的，现在都转成 OGG。
- 最后一段（`p3`）通关时会有 1.2 秒白闪停顿再进结算，标题显示 `THE END`；
  结算画面不再透出战斗框与 FIGHT/ACT 按钮（只剩淡淡的 Sans 骨影）。

## 16. 弹幕模板（`ulb/data/templates.json`）

模板是「一条命名好的 spawn」，攻击里引用它，自己写的字段覆盖模板里的同名字段：

```json
{
  "templates": {
    "knifeRain": { "pattern": "knife", "x": "random", "speed": 270, "accel": 260, "warn": 0.5 },
    "boneWallGap": { "pattern": "boneWall", "from": "left", "gap": 66, "speed": 145, "thick": 22 }
  }
}
```

```json
{ "at": 0.3, "repeat": { "every": 1.1, "times": 9 }, "spawn": { "template": "knifeRain" } },
{ "at": 0.3, "spawn": { "template": "boneWallGap", "from": "right" } }
```

规则：
- 合并顺序「模板 → 攻击里写的字段」，所以 `from: "right"` 能覆盖模板里的 `left`。
- 模板必须自带 `pattern`，且不能再引用别的模板（不做链式展开，避免循环引用）。
- 模板名只能字母/数字/下划线/短横；不存在的模板名会直接报错（引擎抛出、页面显示载入失败）。
- 现在 Phase 3 的 `RAIN AND LIGHT`、`SQUEEZE` 就是用上面两个模板写的，数值与之前完全一致。

## 17. 模组（`ulb/data/mods/*.json` + `?mod=`）

模组 = 一份补丁，按阶段 id 深合并到原数据上：

```json
{
  "name": "练习模式",
  "description": "血量 200、帧伤害 10/s、KR 减半。",
  "phases": {
    "p1": { "player": { "hp": 200 }, "damage": { "dps": 10, "karma": 4 } }
  },
  "templates": { "blasterWide": { "pattern": "blaster", "side": "top", "width": 60 } }
}
```

- 合并规则：对象递归合并，数组整体替换（`script` / `events` 写多少就是多少）。
- `templates` 会并入全局模板表，模组里可以定义自己的模板再在 `phases.*.script` 里引用。
- 切换方式三种：
  1. 选关界面的 `MOD` 栏点一下（列表来自 `data/mods/index.json`）；
  2. `?mod=easy`（等价于 `data/mods/easy.json`）；
  3. `?mod=./some/where.json` 或 `?mod=https://…`（完整路径/外链，注意跨域）。
- 限制：目前只能**改已有阶段**。要加全新阶段，还是「新建一个 phase JSON + manifest 里加一行」，同样不需要改引擎代码。
- 校验：`npm run ulb:check -- --mods` 会顺带检查模组（阶段 id 是否存在、血量/dps 越界、模板是否合法、index.json 列的文件是否都在）。

## 18. debug 热重载

`?debug=1`（或 F1）打开调试后，战斗中按 **R** 会重新读模板表、当前阶段 JSON 和模组，然后从这一段开头重开。

- 数据请求都带 `cache: "no-store"`，所以本地改完 JSON 按 R 就能看到效果，不用刷新页面。
- 改 `manifest.json`（阶段增删/改名）仍然需要刷新，因为它只在启动时读一次。
- 线上走 Cloudflare 缓存时，`/ulb/data/*` 是 `max-age=0, must-revalidate`，按 R 也能拿到新版本。

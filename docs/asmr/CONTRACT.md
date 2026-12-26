# ZF ASMR 开发契约（多 Agent 并行协作约定）

> 所有参与 ZF ASMR（`/asmr/`）的 Agent 必须遵守本文件。本文件由 Organizer 维护，是各工单之间的接口契约。

## 0. 并行规则（必读）

- 仓库：`D:\ZFSNwebsite`。**禁止**任何子 Agent 执行 `git add / commit / push / stash / checkout / reset`，也不要改 `index.html`、`wrangler.toml`、`src/index.js`、`_headers`（由 Organizer 统一合并提交）。
- 只写自己分工的文件/目录（见第 1 节），不要改别人的文件；需要对方配合时在回报里说明。
- 新增文件统一 UTF-8 无 BOM；JS 用原生 ES Module（`type="module"`），不引入构建步骤、不引第三方依赖。
- 页面最终通过 `https://www.zfsnnb.dpdns.org/asmr/` 访问；资源引用用相对路径（`../assets/...` 或 `new URL('../assets/xxx', import.meta.url)`）。
- 主题：深色科技感 / 红黑终端风格（主色 `#ff3b5c` / `#ff2d55`，背景 `#07070b` 一带），可参考 `minesweeper/style.css` 的视觉语言。

## 1. 目录分工

> 2026-12-19 分工调整：由三个独立 Organizer 分别生产 `asmr/audio/**`（#3 音频素材）与 `asmr/scenes/**`（#4 场景底图）、以及 #7 多人后端（`src/asmr-room.js` 等 + wrangler 绑定）。本 Organizer 不再分派 #3 素材 / #4 底图 / #7 后端实现，只负责 #1/#2/#5/#6/#8/#9 与素材融合。

| 工单 | 负责文件 / 目录 |
| --- | --- |
| #1 页面骨架与核心交互（本 Organizer） | `asmr/index.html`、`asmr/css/asmr.css`、`asmr/js/main.js`、`asmr/js/engine.js`、`asmr/js/catalog.js`、`asmr/js/test-tones.js` |
| #2 程序合成工具（本 Organizer 子 Agent） | `asmr/js/synth-tools.js`（+ 自测脚本 `tests/asmr/synth-tools.check.mjs`） |
| #3 拟声素材（外部 Organizer 生产素材，本 Organizer 融合） | 音频文件：`asmr/audio/**`；融合产物：`asmr/js/sample-tools.js`、`asmr/data/sample-tools.json`、`asmr/ATTRIBUTIONS.md` |
| #4 场景系统（外部 Organizer 生产底图，本 Organizer 融合） | 底图：`asmr/scenes/**`；融合产物：`asmr/js/scenes.js`、`asmr/js/scene-fx.js`、`asmr/data/scenes.json`、`asmr/data/scene-licenses.md` |
| #5 AI 偏好模式 | `asmr/js/ai-mode.js` |
| #6 上传与后台归类 | `asmr/js/upload.js`、`src/asmr-media.js`（Worker 侧路由模块）、`admin/` 下新增面板（与 Organizer 对接） |
| #7 多人房间基础设施 | `asmr/js/rooms.js`、`src/asmr-room.js`（DO + `/api/asmr/*` 模块）；`wrangler.toml`/`src/index.js` 的接线由 Organizer 合并 |
| #8 多人实时音频 | `asmr/js/multi-audio.js` |

共享文件名（追加式写入，不覆盖）：`asmr/data/*.json` 各归各的文件。

## 2. 工具契约（ToolDefinition）

`#2`、`#3`、`#6`、`#8` 共用。工具栏和引擎只认这一套：

```js
/** @typedef {Object} ToolEnv  引擎传给每个工具实例的环境 */
// {
//   ctx: AudioContext,                 // 全局唯一 AudioContext（可能处于 suspended，引擎负责 resume）
//   input: GainNode,                   // 工具把所有声音接到这里；引擎负责 input → 声像 → 左右耳增益 → 总输出
//   emit(type: string, detail?: any): void,  // 抛页面级事件：'lightning' | 'tool-event' ...
//   loadBuffer(url: string): Promise<AudioBuffer>, // 带缓存
// }

/** @typedef {Object} ToolInstance */
// {
//   start(time?: number): void,   // 开始发声；幂等（已发声再调用不能叠加/爆音）
//   stop(time?: number): void,    // 停止发声；要淡出（~30ms）后静音；幂等
//   setSpeed(mult: number): void, // 0.5–1.5，实时生效（节奏/强度联动）
//   setVariant?(id: string): void,
//   trigger?(time?: number): void,// trigger: 'instant' 型：单次触发（如轻敲）。没实现则引擎退化为 start() 并由实例自行收尾
//   dispose(): void,              // 释放所有节点/音源
// }

/** @typedef {Object} ToolDefinition */
// {
//   id: string,            // 全局唯一，短横线小写
//   name: string,          // 中文名
//   category: string,      // 见第 3 节
//   icon: string,          // 单个 emoji 或字符（如 '🌧'）
//   kind: 'synth' | 'sample',
//   trigger?: 'hold' | 'instant',  // 默认 'hold'（按住/开启时持续）；'instant' 每次按下触发一次
//   nsfw?: boolean,
//   variants?: [{ id: string, name: string }],  // 可选音色/变体
//   attribution?: string,  // CC-BY 署名（#3）
//   create(env: ToolEnv): ToolInstance,
// }
```

要点：

- 工具**不直接连 `ctx.destination`**，只连 `env.input`。引擎已经接好：`input → StereoPanner(声像) → 左耳 Gain / 右耳 Gain → 总输出`。
- 每个工具音量弹窗由引擎调 `input.gain`，工具自己不要再按「整体音量」调 gain（内部层次调节可以）。
- `start()` 内自行调用 `env.ctx.resume()` 不必须，但不要抛错。
- 程序合成工具**零外部文件**；循环不能有接缝/爆音，建议用连续噪声源 + LFO/随机调度，`stop()` 淡出后断开。
- `#2` 的 `雷雨` 工具在闪电事件时调用 `env.emit('lightning', { strength })`，场景粒子与 UI 会监听 `'lightning'`（#4 实现画布闪光；#1 做兜底）。
- `#3` 的 NSFW 工具必须 `nsfw: true`；内容仅「亲密暗示向」，不得露骨。
- 模板导出：`#2` 导出 `export const SYNTH_TOOLS = [ToolDefinition, ...]`；`#3` 导出 `export const SAMPLE_TOOLS = [ToolDefinition, ...]`（`src` 用 `new URL('../audio/...', import.meta.url).href` 解析成绝对 URL，音频放在 `asmr/audio/<category>/`）。

## 3. 分类（工具栏从左到右）

| id | 名称 | 归属 |
| --- | --- | --- |
| `scene` | 场景 | #4（最左） |
| `weather` | 雨 / 雷 | #2 |
| `nature` | 自然 | #2 |
| `pleasure` | 掏耳朵 | #3 |
| `bottle` | 水瓶 | #3 |
| `nsfw` | NSFW | #3 |
| `mine` | 我的音频 | #6 |
| `device` | 设备 | #1（小音箱） |

## 4. 工具 ID 清单（固定，不得改名）

`#2`
- weather：`rain-light` 小雨、`rain-mid` 中雨、`rain-heavy` 大雨、`eaves-drip` 屋檐滴水、`thunder` 雷声、`thunderstorm` 雷雨
- nature：`wind` 风、`waves` 海浪、`birds` 鸟鸣、`crickets` 虫鸣、`snow-calm` 雪 / 静风

`#3`
- pleasure：`ear-pick` 耳勺、`ear-cotton` 棉签、`ear-feather` 羽毛、`ear-brush` 刷子、`ear-blow` 吹气、`ear-tap` 轻敲、`ear-whisper` 耳语
- bottle：`water-pour` 倒水、`bottle-glug` 水瓶咕嘟、`bottle-stir` 搅拌
- nsfw：`nsfw-whisper` 耳语、`nsfw-breath` 呼吸、`nsfw-blow` 吹气、`nsfw-kiss` 轻吻、`nsfw-heartbeat` 心跳、`nsfw-sheets` 床单摩擦、`nsfw-sigh` 轻叹、`nsfw-moan` 轻吟、`nsfw-gasp` 轻喘、`nsfw-nuzzle` 贴耳轻蹭、`nsfw-fabric` 衣料摩挲、`nsfw-hum` 低哼、`nsfw-neck-kiss` 颈侧轻吻

## 5. 场景契约（#4）

`asmr/js/scenes.js`：

```js
export const SCENES = [
  {
    id: 'day-sunny',            // `${period}-${weather}`，weather 取值：sunny | light-rain | moderate-rain | heavy-rain | thunderstorm | snow
    period: 'day' | 'night',
    weather: 'sunny' | 'light-rain' | 'moderate-rain' | 'heavy-rain' | 'thunderstorm' | 'snow',
    name: '白天 · 晴',
    image: new URL('../scenes/day-sunny.webp', import.meta.url).href,   // 底图统一放 asmr/scenes/
    music: 'none' | 'rain' | 'snow' | 'wind' | 'thunder',   // 粒子/环境音类型
    createAmbience(env): ToolInstance | null,  // 很轻的环境底噪（接 env.input），可选
  },
  // ... 共 12 个
];
export const SCENE_LIST = SCENES; // 兼容别名
```

`asmr/js/scene-fx.js`：`export class SceneFX { constructor(canvas); setWeather(weather); flash(strength); resize(); start(); stop(); destroy(); }`（不依赖页面其他代码；#4 最终集成时由 Organizer 的 `main.js` 调 `setWeather`/`flash`）。

## 6. 素材与体积

- #3 音频：mp3 或 ogg（优先 ogg/opus 或 mp3 64–96kbps 单声道），单个循环 3–12 秒、体积 ≤ 300KB；总音频预算 ≤ 25MB。
- #4 场景图：12 张，webp（或压缩 jpg ≤ 200KB/张，1600×900 左右），总 ≤ 3MB；来源与授权写入 `asmr/data/scene-licenses.md`。
- 所有素材必须可免费商用/使用（CC0、CC-BY 署名、Unsplash/Pexels 等免费授权、或本任务内 AI 生成）；在 `ATTRIBUTIONS.md` / `scene-licenses.md` 记录来源 URL 与授权。
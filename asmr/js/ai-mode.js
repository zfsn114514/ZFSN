// ZF ASMR #5 · AI 偏好模式（纯前端本地规划，不调用 LLM / 后端）
// 对接：main.js 调用 initAiMode(appApi)，返回 { open(), close(), getPrefs(), openWithPrefs() }。
// 规划器 buildPlan(prefs, tools, seed) 为纯函数，可独立单测。

import { normalizeAiPrefs } from './presets.js';

const STORE_KEY = 'zfsn:asmr:ai:v1';
const END_FADE_SEC = 6;        // 到点后最后 6 秒线性淡出
const STOP_FADE_MS = 1600;     // 停止 / 退出时渐弱时长
const STYLE_ID = 'asmr-ai-style';

// ── 可复现随机数（mulberry32）──────────────────────────────────────
function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ── 偏好常量 ──────────────────────────────────────────────────────
const PURPOSES = ['sleep', 'relax', 'focus', 'unwind'];
const INTENSITIES = ['soft', 'medium', 'strong'];
const DURATIONS = ['10', '20', '30', '60', 'unlimited'];
const EARS = ['L', 'R', 'both'];

const DUR_SEC = { 10: 600, 20: 1200, 30: 1800, 60: 3600 };

// 目的 → 分类 / 工具 id 打分权重
const PURPOSE_SCORE = {
  sleep: {
    cat: { weather: 1, nature: 1, pleasure: 1, whisper: 2, fire: 1, flow: 1 },
    id: {
      'rain-light': 3, 'snow-calm': 3, wind: 2, 'ear-whisper': 3, 'ear-feather': 3, 'ear-blow': 2, 'ear-cotton': 2,
      'eaves-drip': 2, 'ear-brush': 2, waves: 1,
      'whisper-soft': 3, 'whisper-lullaby': 4, 'whisper-close': 2, 'whisper-dual': 2, 'whisper-breathy': 3, 'whisper-en': 2,
      'whisper-random': 3,
      'fireplace': 3, 'campfire': 2, 'stream': 2, 'roof-rain': 2, 'frogs': 1, 'wind-chimes': 1, 'waterfall': 1,
      'cat-purr': 3, 'umbrella-rain': 2, 'rain-drop': 2, 'cicadas': 1,
    },
  },
  relax: {
    cat: { nature: 1, weather: 1, bottle: 1, fire: 1, flow: 1, tactile: 1, whisper: 2 },
    id: {
      'ear-whisper': 2, 'whisper-soft': 3, 'whisper-lullaby': 2, 'whisper-close': 2, 'whisper-dual': 2,
      'whisper-breathy': 3, 'whisper-en': 2, 'whisper-random': 3,
      waves: 3, birds: 3, 'water-pour': 2, wind: 2, 'rain-light': 2, crickets: 1, 'bottle-glug': 1,
      'campfire': 3, 'stream': 3, 'wind-chimes': 3, 'fireplace': 2, 'waterfall': 2, 'frogs': 1, 'roof-rain': 2,
      'car-rain': 2, 'sparkling': 2, 'ice-clink': 1, 'page-turn': 1, 'hair-comb': 2, 'scalp': 2, 'bubble-wrap': 1,
      'cat-purr': 3, 'tea-pour': 2, 'coffee-machine': 2, 'umbrella-rain': 2, 'rain-drop': 2,
      'paper-tear': 1, 'spoon-clink': 1, 'keyboard-typing': 1, 'cicadas': 1, 'hair-clipper': 1,
    },
  },
  focus: {
    cat: { nature: 1, weather: 1, flow: 1, fire: 1 },
    id: {
      'rain-mid': 3, wind: 3, crickets: 3, 'rain-light': 2, waves: 2, 'eaves-drip': 1,
      'stream': 3, 'roof-rain': 3, 'car-rain': 3, 'fireplace': 2, 'campfire': 2, 'wind-chimes': 1,
      'distant-rumble': 1, 'waterfall': 2, 'page-turn': 2, 'wood-tap': 1, 'hair-comb': 1,
      'keyboard-typing': 3, 'rain-drop': 2, 'umbrella-rain': 2, 'coffee-machine': 2,
      'tea-pour': 1, 'paper-tear': 2, 'spoon-clink': 1, 'hair-clipper': 1,
    },
  },
  unwind: {
    cat: { weather: 1, bottle: 1, pleasure: 1, tactile: 1, whisper: 1, fire: 1, flow: 1 },
    id: {
      'ear-whisper': 2, 'whisper-soft': 2, 'whisper-close': 2, 'whisper-dual': 2, 'whisper-breathy': 2, 'whisper-en': 1,
      'whisper-random': 3,
      'rain-heavy': 3, thunder: 3, thunderstorm: 3, 'water-pour': 2, 'bottle-glug': 2, 'ear-tap': 3, 'eaves-drip': 2,
      'campfire': 3, 'fireplace': 3, 'bubble-wrap': 3, 'glass-tap': 2, 'wood-tap': 2, 'ice-clink': 2,
      'sparkling': 2, 'distant-rumble': 2, 'car-rain': 2, 'roof-rain': 1, 'hair-comb': 2, 'scalp': 1, 'straw': 1,
      'stream': 2, 'waterfall': 1,
      'paper-tear': 3, 'hair-clipper': 3, 'spoon-clink': 3, 'keyboard-typing': 2, 'tea-pour': 2,
      'coffee-machine': 2, 'rain-drop': 2, 'umbrella-rain': 2, 'cicadas': 2, 'cat-purr': 2,
    },
  },
};

// 强度 → 层数 / 音量 / 速度 / 阶段时长
const INTENSITY = {
  soft:   { layers: [1, 2], vol: [0.35, 0.55], speed: [0.7, 0.95], stageMin: 6 * 60, stageMax: 9 * 60 },
  medium: { layers: [2, 3], vol: [0.50, 0.75], speed: [0.85, 1.10], stageMin: 4 * 60, stageMax: 6 * 60 },
  strong: { layers: [3, 4], vol: [0.65, 0.95], speed: [1.00, 1.30], stageMin: 3 * 60, stageMax: 5 * 60 },
};

// 耳侧 → 左右耳基线增益
const EAR_BASE = {
  L:    { L: 1.0, R: 0.25 },
  R:    { L: 0.25, R: 1.0 },
  both: { L: 1.0, R: 1.0 },
};

const PURPOSE_LABEL = {
  sleep: '铺陈柔和底噪，帮助放松入睡',
  relax: '调节舒缓氛围，缓解紧绷感',
  focus: '维持稳定节奏，陪伴专注',
  unwind: '释放积压情绪，舒缓压力',
};

// 规划器内部排除的分类：场景（#4 接管）、设备（小音箱依赖麦克风，不自动调度）、
// NSFW（需 18+ 门确认，不自动混入普通 AI 偏好计划）
const EXCLUDED_CATS = new Set(['scene', 'device', 'nsfw']);

/** 归一化偏好，非法值回退默认 */
function normalizePrefs(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const purpose = PURPOSES.includes(p.purpose) ? p.purpose : 'relax';
  const intensity = INTENSITIES.includes(p.intensity) ? p.intensity : 'medium';
  const duration = DURATIONS.includes(String(p.duration)) ? String(p.duration) : '20';
  const ear = EARS.includes(p.ear) ? p.ear : 'both';
  const prefer = Array.isArray(p.prefer) ? p.prefer.filter(Boolean) : [];
  const avoid = Array.isArray(p.avoid) ? p.avoid.filter(Boolean) : [];
  // 偏好与避开不重叠：同一边优先保留
  const avoidSet = new Set(avoid.filter((c) => !prefer.includes(c)));
  return { purpose, intensity, duration, ear, prefer, avoid: [...avoidSet] };
}

function scoreTool(tool, p) {
  const rule = PURPOSE_SCORE[p.purpose] || PURPOSE_SCORE.relax;
  let s = rule.cat[tool.category] || 0;
  s += rule.id[tool.id] || 0;
  if (p.prefer.includes(tool.category)) s += 2;
  return s;
}

/**
 * 按得分加权、无放回地抽取 count 个条目；得分为 0 的条目仅在正分候选不足时随机补足。
 * @param {Array<{t:object,s:number}>} scored
 * @param {number} count
 * @param {() => number} rnd
 */
function weightedPick(scored, count, rnd) {
  const pool = scored.filter((e) => e.s > 0).map((e) => ({ ...e, w: e.s }));
  const out = [];
  while (out.length < count && pool.length) {
    const total = pool.reduce((a, e) => a + e.w, 0);
    let r = rnd() * total;
    let idx = pool.length - 1;
    for (let i = 0; i < pool.length; i++) {
      r -= pool[i].w;
      if (r <= 0) { idx = i; break; }
    }
    out.push(pool[idx]);
    pool.splice(idx, 1);
  }
  if (out.length < count) {
    const rest = scored.filter((e) => e.s <= 0);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    out.push(...rest.slice(0, count - out.length));
  }
  return out;
}

/**
 * 纯函数规划器：根据偏好生成时间线 / 阶段计划。
 * @param {object} prefs { purpose, intensity, duration, ear, prefer[], avoid[] }
 * @param {Array<object>} tools ToolDefinition 列表
 * @param {number} seed 随机种子（可复现）
 * @returns {{ ok:boolean, reason:string|null, loop:boolean, totalSec:number|null, stages:Array }}
 * 阶段：{ durationSec, label, ear:{L,R}, placements:[{toolId,x,y,volume,speed,variant,on}] }
 */
export function buildPlan(prefs, tools, seed = 1) {
  const rnd = mulberry32(Number(seed) || 1);
  const p = normalizePrefs(prefs);

  const avoidSet = new Set(p.avoid);
  const pool = (tools || []).filter((t) => t && t.id && !EXCLUDED_CATS.has(t.category) && !avoidSet.has(t.category));

  if (!pool.length) {
    return { ok: false, reason: '当前没有可用工具（所选避开分类已把可用工具全部排除）', loop: false, totalSec: null, stages: [] };
  }

  const scored = pool
    .map((t) => ({ t, s: scoreTool(t, p) }))
    .sort((a, b) => b.s - a.s || a.t.id.localeCompare(b.t.id));

  const inten = INTENSITY[p.intensity];
  const loop = p.duration === 'unlimited';
  const totalSec = loop ? null : DUR_SEC[p.duration];

  const rndRange = (lo, hi) => lo + rnd() * (hi - lo);
  const rndInt = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

  // 阶段时长
  let stageLen;
  let stageCount;
  if (loop) {
    stageLen = rndRange(inten.stageMin, inten.stageMax);
    stageCount = 4; // 不限时长：生成一批阶段，引擎循环复用
  } else {
    const targetLen = rndRange(inten.stageMin, inten.stageMax);
    stageCount = clamp(Math.round(totalSec / targetLen), 2, 8);
    stageLen = totalSec / stageCount;
  }

  const stages = [];
  for (let i = 0; i < stageCount; i++) {
    const layerCount = rndInt(inten.layers[0], inten.layers[1]);
    // 加权无放回抽样：得分越高越容易被选中，同时保留随机变化，
    // 避免少数高分工具长期垄断（尤其工具库扩充后保证新工具也能被 AI 模式调度到）。
    const picked = weightedPick(scored, layerCount, rnd);
    const chosen = picked.map((x) => x.t);

    const placements = chosen.map((t, slot) => {
      // 位置按层分布；耳侧偏好决定整体偏左 / 偏右 / 居中
      let baseX;
      if (p.ear === 'L') baseX = 0.22 + slot * 0.18;
      else if (p.ear === 'R') baseX = 0.78 - slot * 0.18;
      else baseX = 0.5 + (layerCount === 1 ? 0 : (slot / (layerCount - 1) - 0.5) * 0.5);
      const x = clamp(baseX + (rnd() - 0.5) * 0.08, 0.08, 0.92);
      const y = clamp(0.35 + rnd() * 0.4, 0.15, 0.85);
      const variants = Array.isArray(t.variants) ? t.variants : [];
      const variant = variants.length ? variants[rndInt(0, variants.length - 1)].id : null;
      return {
        toolId: t.id,
        x,
        y,
        volume: Number(rndRange(inten.vol[0], inten.vol[1]).toFixed(2)),
        speed: Number(rndRange(inten.speed[0], inten.speed[1]).toFixed(2)),
        variant,
        on: true,
      };
    });

    // 耳侧增益：基线 + 小幅抖动
    const base = EAR_BASE[p.ear];
    const jitter = () => clamp(base.L + (rnd() - 0.5) * 0.2, 0, 1.5);
    const ear = { L: jitter(), R: clamp(base.R + (rnd() - 0.5) * 0.2, 0, 1.5) };

    stages.push({
      durationSec: Number(stageLen.toFixed(2)),
      label: `${PURPOSE_LABEL[p.purpose]}（第 ${i + 1} 段）`,
      ear,
      placements,
    });
  }

  return { ok: true, loop, totalSec, stages };
}

// ── 样式注入 ───────────────────────────────────────────────────────
function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
  .ai-modal, .ai-panel {
    --red: #ff3b5c; --red-soft: #ff8fa3; --bg: #07070b;
    --panel: rgba(12,12,19,.86); --line: rgba(255,255,255,.09);
    --txt: #e9e9f2; --dim: #8f8fa8;
    --mono: ui-monospace, SFMono-Regular, Consolas, "Cascadia Mono", monospace;
  }
  .ai-modal {
    position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center;
    background: rgba(4,4,8,.72); backdrop-filter: blur(4px); padding: 16px;
  }
  .ai-modal[hidden] { display: none; }
  .ai-modal__box {
    width: min(560px, 100%); max-height: 88vh; overflow-y: auto;
    background: var(--panel); border: 1px solid var(--line); border-radius: 16px;
    box-shadow: 0 18px 60px rgba(0,0,0,.55); padding: 20px 20px 16px; color: var(--txt);
  }
  .ai-modal__head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
  .ai-modal__head b { font-size: 17px; letter-spacing: .5px; }
  .ai-modal__head span { color: var(--dim); font-size: 12px; }
  .ai-group { margin-bottom: 14px; }
  .ai-group__label { font-size: 13px; color: var(--dim); margin: 0 0 8px; letter-spacing: .5px; }
  .ai-group__label::before { content: '◆'; color: var(--red); margin-right: 6px; font-size: 10px; }
  .ai-chips { display: flex; flex-wrap: wrap; gap: 8px; }
  .ai-chip {
    border: 1px solid var(--line); background: rgba(255,255,255,.04); color: var(--txt);
    border-radius: 10px; padding: 8px 13px; font-size: 13px; cursor: pointer;
    transition: border-color .15s, background .15s, color .15s;
  }
  .ai-chip:hover { border-color: var(--red-soft); }
  .ai-chip.is-on { background: rgba(255,59,92,.16); border-color: var(--red); color: #fff; }
  .ai-chip.is-nsfw { border-style: dashed; }
  .ai-modal__foot { display: flex; justify-content: flex-end; gap: 10px; margin-top: 16px; }
  .ai-btn {
    border: 1px solid var(--line); background: rgba(255,255,255,.05); color: var(--txt);
    border-radius: 10px; padding: 9px 16px; font-size: 13px; cursor: pointer;
  }
  .ai-btn:hover { background: rgba(255,255,255,.09); }
  .ai-btn--primary { background: var(--red); border-color: var(--red); color: #fff; }
  .ai-btn--primary:hover { background: var(--red-soft); }
  .ai-btn--danger { color: var(--red-soft); border-color: rgba(255,59,92,.4); }

  .ai-panel {
    position: fixed; z-index: 50; right: 12px; bottom: 92px; width: min(272px, calc(100vw - 24px));
    background: var(--panel); border: 1px solid var(--line); border-radius: 14px;
    box-shadow: 0 12px 40px rgba(0,0,0,.5); padding: 12px 13px; color: var(--txt);
  }
  .ai-panel[hidden] { display: none; }
  .ai-panel__head { display: flex; align-items: center; gap: 8px; font-size: 13px; }
  .ai-panel__head b { letter-spacing: .5px; }
  .ai-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--red); box-shadow: 0 0 8px var(--red); animation: ai-pulse 1.6s infinite; }
  @keyframes ai-pulse { 0%,100% { opacity: 1; } 50% { opacity: .35; } }
  .ai-panel__time { margin-left: auto; font-family: var(--mono); font-size: 12px; color: var(--dim); }
  .ai-panel__status { margin: 8px 0 8px; font-size: 13px; line-height: 1.5; min-height: 38px; }
  .ai-panel__prog { height: 4px; border-radius: 4px; background: rgba(255,255,255,.08); overflow: hidden; margin-bottom: 10px; }
  .ai-panel__bar { height: 100%; width: 0%; background: var(--red); border-radius: 4px; transition: width .5s linear; }
  .ai-panel__btns { display: flex; gap: 8px; flex-wrap: wrap; }
  .ai-panel__btns .ai-btn { padding: 7px 11px; font-size: 12px; }
  @media (max-width: 640px) {
    .ai-panel { left: 12px; right: 12px; width: auto; bottom: 84px; }
    .ai-modal__box { padding: 16px 14px 12px; }
  }`;
  document.head.appendChild(style);
}

// ── 模块主逻辑 ─────────────────────────────────────────────────────
export function initAiMode(api) {
  let state = 'idle'; // idle | choosing | running | paused | ending
  let plan = null;
  let handles = new Map(); // toolId -> placeTool 句柄
  let stageIndex = 0;
  let stageElapsed = 0;
  let elapsed = 0;
  let savedEar = { L: 1, R: 1 };
  let modalEl = null;
  let panelEl = null;
  let stageTimer = null;
  let tickTimer = null;
  let fadeTimer = null;
  let runSeq = 0;
  let sel = loadStored();

  function loadStored() {
    const def = { purpose: 'relax', intensity: 'medium', duration: '20', ear: 'both', prefer: [], avoid: [] };
    try {
      const raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (raw && typeof raw === 'object') return normalizeAiPrefs(raw) || def;
    } catch { /* 忽略损坏缓存 */ }
    return def;
  }

  function persist() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(sel)); } catch { /* 存储不可用不影响运行 */ }
  }

  function clearTimers() {
    if (stageTimer) { clearTimeout(stageTimer); stageTimer = null; }
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    if (fadeTimer) { clearTimeout(fadeTimer); fadeTimer = null; }
  }

  // ── 面板 ─────────────────────────────────────────────────────────
  function ensurePanel() {
    if (panelEl) return;
    panelEl = document.createElement('div');
    panelEl.className = 'ai-panel';
    panelEl.hidden = true;
    panelEl.innerHTML = `
      <div class="ai-panel__head"><span class="ai-dot"></span><b>AI 调度</b><span class="ai-panel__time" data-time></span></div>
      <div class="ai-panel__status" data-status></div>
      <div class="ai-panel__prog"><div class="ai-panel__bar" data-bar></div></div>
      <div class="ai-panel__btns">
        <button type="button" class="ai-btn" data-act="pause">暂停</button>
        <button type="button" class="ai-btn ai-btn--danger" data-act="stop">停止</button>
        <button type="button" class="ai-btn" data-act="resel">重选偏好</button>
      </div>`;
    panelEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'pause') { state === 'paused' ? resume() : pause(); }
      else if (act === 'stop') stop();
      else if (act === 'resel') resel();
    });
    document.body.appendChild(panelEl);
  }

  function renderPanel() {
    if (!panelEl) return;
    const timeEl = panelEl.querySelector('[data-time]');
    const statusEl = panelEl.querySelector('[data-status]');
    const barEl = panelEl.querySelector('[data-bar]');
    const pauseBtn = panelEl.querySelector('[data-act="pause"]');

    const mm = Math.floor(elapsed / 60);
    const ss = elapsed % 60;
    const elapsedStr = `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;

    if (plan && !plan.loop && plan.totalSec != null) {
      const remain = Math.max(0, plan.totalSec - elapsed);
      const rm = Math.floor(remain / 60), rs = remain % 60;
      timeEl.textContent = `剩余 ${String(rm).padStart(2, '0')}:${String(rs).padStart(2, '0')}`;
      barEl.style.width = `${clamp((elapsed / plan.totalSec) * 100, 0, 100)}%`;
    } else {
      timeEl.textContent = `已运行 ${elapsedStr}`;
      barEl.style.width = plan ? `${clamp((stageIndex / plan.stages.length) * 100, 0, 100)}%` : '0%';
    }

    if (state === 'paused') {
      statusEl.textContent = `⏸ 已暂停 · 第 ${stageIndex + 1}/${plan.stages.length} 段`;
      pauseBtn.textContent = '继续';
    } else if (state === 'ending') {
      statusEl.textContent = '🌙 计划结束，正在淡出…';
      pauseBtn.textContent = '暂停';
    } else {
      const stage = plan?.stages[stageIndex];
      statusEl.textContent = stage ? `🤖 ${stage.label}` : 'AI 正在初始化…';
      pauseBtn.textContent = '暂停';
    }
  }

  // ── 阶段应用 ────────────────────────────────────────────────────
  function applyStage(idx) {
    const stage = plan.stages[idx];
    if (!stage) return;
    api.setEarVolume('L', stage.ear.L);
    api.setEarVolume('R', stage.ear.R);

    const target = new Map(stage.placements.map((p) => [p.toolId, p]));
    for (const p of stage.placements) {
      let h = handles.get(p.toolId);
      if (!h) {
        h = api.placeTool(p.toolId, p.x, p.y, {
          volume: p.volume, speed: p.speed, variant: p.variant || undefined, on: p.on,
        });
        if (h) handles.set(p.toolId, h);
      } else {
        h.setVolume(p.volume);
        h.setSpeed(p.speed);
        if (p.variant) h.setVariant(p.variant);
        h.setOn(true);
      }
    }
    // 旧工具渐隐后移除
    for (const [id, h] of [...handles]) {
      if (!target.has(id)) {
        h.setOn(false);
        handles.delete(id);
        setTimeout(() => { try { h.remove(); } catch { /* 已移除 */ } }, 500);
      }
    }
    api.setAiStatus(`AI 正在：${stage.label}`);
    renderPanel();
  }

  function scheduleStage() {
    if (stageTimer) clearTimeout(stageTimer);
    const remainMs = Math.max(500, (plan.stages[stageIndex].durationSec - stageElapsed) * 1000);
    stageTimer = setTimeout(() => {
      stageIndex = (stageIndex + 1) % plan.stages.length;
      stageElapsed = 0;
      applyStage(stageIndex);
      scheduleStage();
    }, remainMs);
  }

  function startTick() {
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = setInterval(() => {
      elapsed += 1;
      stageElapsed += 1;
      renderPanel();
      if (plan && !plan.loop && plan.totalSec != null) {
        if (elapsed >= plan.totalSec - END_FADE_SEC) beginEndFade();
      }
    }, 1000);
  }

  function beginEndFade() {
    if (state === 'ending' || state === 'idle') return;
    state = 'ending';
    if (stageTimer) clearTimeout(stageTimer);
    if (tickTimer) clearInterval(tickTimer);
    const orig = new Map([...handles].map(([id, h]) => [id, h.item?.chain?.volume ?? 0.7]));
    const fadeMs = END_FADE_SEC * 1000;
    let t0 = performance.now();
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / fadeMs);
      const f = 1 - k;
      for (const [id, h] of handles) h.setVolume((orig.get(id) ?? 0.7) * f);
      if (k < 1) fadeTimer = setTimeout(step, 150);
      else finishRun('AI 计划完成');
    };
    step();
  }

  function finishRun(toast) {
    clearTimers();
    api.clearPlaced();
    handles.clear();
    restoreEar();
    api.setLocked(false);
    api.setAiStatus(null);
    api.setRoom('single');
    hidePanel();
    state = 'idle';
    plan = null;
    if (toast) api.showToast(toast, 2000);
  }

  function restoreEar() {
    api.setEarVolume('L', savedEar.L);
    api.setEarVolume('R', savedEar.R);
  }

  // ── 暂停 / 继续 ──────────────────────────────────────────────────
  function pause() {
    if (state !== 'running') return;
    state = 'paused';
    clearTimers();
    handles.forEach((h) => h.setOn(false));
    api.setLocked(false);
    api.setRoom('single');
    api.setAiStatus('AI 已暂停');
    renderPanel();
  }

  function resume() {
    if (state !== 'paused') return;
    state = 'running';
    api.setLocked(true);
    api.setRoom('ai');
    handles.forEach((h) => h.setOn(true));
    api.setAiStatus(`AI 正在：${plan.stages[stageIndex].label}`);
    scheduleStage();
    startTick();
    renderPanel();
  }

  // ── 停止 / 重选 ─────────────────────────────────────────────────
  function stop() {
    if (state === 'idle') return;
    clearTimers();
    const mySeq = runSeq;
    // 渐弱后清场
    const orig = new Map([...handles].map(([id, h]) => [id, h.item?.chain?.volume ?? 0.7]));
    let t0 = performance.now();
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / STOP_FADE_MS);
      const f = 1 - k;
      for (const [id, h] of handles) h.setVolume((orig.get(id) ?? 0.7) * f);
      if (k < 1) fadeTimer = setTimeout(step, 120);
      else {
        api.clearPlaced();
        handles.clear();
        restoreEar();
        api.setLocked(false);
        api.setAiStatus(null);
        api.setRoom('single');
        hidePanel();
        // 重选偏好后已重新开始时，不覆盖新的调度状态
        if (runSeq === mySeq) {
          state = 'idle';
          plan = null;
        }
      }
    };
    step();
  }

  function resel() {
    stop();
    openModal();
  }

  function hidePanel() {
    if (panelEl) panelEl.hidden = true;
  }

  // ── 偏好弹窗 ─────────────────────────────────────────────────────
  function categoryOptions() {
    return (api.cats || [])
      .filter((c) => !EXCLUDED_CATS.has(c.id))
      .map((c) => ({ id: c.id, label: c.name, nsfw: !!c.nsfw, icon: c.icon }));
  }

  function openModal(useCurrent = false) {
    ensureStyle();
    ensurePanel();
    state = 'choosing';
    savedEar = { L: api.prefs.ear.L, R: api.prefs.ear.R };
    if (!useCurrent) sel = loadStored();

    if (!modalEl) {
      modalEl = document.createElement('div');
      modalEl.className = 'ai-modal';
      modalEl.addEventListener('pointerdown', (e) => {
        if (e.target === modalEl) cancelModal();
      });
      document.body.appendChild(modalEl);
    }

    const groups = [
      {
        key: 'purpose', label: '目的', type: 'single',
        options: [{ id: 'sleep', label: '助眠' }, { id: 'relax', label: '放松' }, { id: 'focus', label: '专注' }, { id: 'unwind', label: '解压' }],
      },
      {
        key: 'intensity', label: '强度', type: 'single',
        options: [{ id: 'soft', label: '轻柔' }, { id: 'medium', label: '适中' }, { id: 'strong', label: '强烈' }],
      },
      {
        key: 'duration', label: '时长', type: 'single',
        options: [{ id: '10', label: '10 分钟' }, { id: '20', label: '20 分钟' }, { id: '30', label: '30 分钟' }, { id: '60', label: '60 分钟' }, { id: 'unlimited', label: '不限' }],
      },
      {
        key: 'ear', label: '耳侧偏好', type: 'single',
        options: [{ id: 'L', label: '左耳' }, { id: 'R', label: '右耳' }, { id: 'both', label: '双耳均衡' }],
      },
      { key: 'prefer', label: '偏好分类', type: 'multi' },
      { key: 'avoid', label: '避开分类', type: 'multi' },
    ];

    modalEl.innerHTML = `
      <div class="ai-modal__box" role="dialog" aria-label="AI 偏好设置">
        <div class="ai-modal__head"><b>🤖 AI 偏好设置</b><span>纯本地规划 · 不调用 LLM</span></div>
        ${groups.map((g) => {
          const opts = g.type === 'multi' ? categoryOptions() : g.options;
          return `
          <section class="ai-group" data-group="${g.key}">
            <p class="ai-group__label">${g.label}</p>
            <div class="ai-chips">
              ${opts.map((o) => `
                <button type="button" class="ai-chip${g.type === 'multi' && o.nsfw ? ' is-nsfw' : ''}" data-key="${g.key}" data-id="${o.id}">
                  ${o.icon ? o.icon + ' ' : ''}${o.label}
                </button>`).join('')}
            </div>
          </section>`;
        }).join('')}
        <div class="ai-modal__foot">
          <button type="button" class="ai-btn" data-act="save-preset">💾 存为预设</button>
          <button type="button" class="ai-btn" data-act="cancel">取消</button>
          <button type="button" class="ai-btn ai-btn--primary" data-act="start">开始 AI 模式</button>
        </div>
      </div>`;

    modalEl.querySelectorAll('.ai-chip').forEach((chip) => {
      chip.addEventListener('click', () => onChipClick(chip));
    });
    modalEl.querySelector('[data-act="cancel"]').addEventListener('click', cancelModal);
    modalEl.querySelector('[data-act="start"]').addEventListener('click', startFromModal);
    modalEl.querySelector('[data-act="save-preset"]').addEventListener('click', savePresetFromModal);
    refreshChips();
    modalEl.hidden = false;
  }

  function savePresetFromModal() {
    const p = normalizeAiPrefs(sel);
    if (!p) { api.showToast('偏好无效，无法保存', 1600); return; }
    persist();
    if (typeof api.saveAiPreset === 'function') {
      const res = api.saveAiPreset(p);
      api.showToast(res ? '已保存 AI 偏好预设，可在「预设」中查看' : '预设保存失败', 2000);
    } else {
      api.showToast('当前版本不支持保存 AI 预设', 1600);
    }
  }

  function onChipClick(chip) {
    const key = chip.dataset.key;
    const id = chip.dataset.id;
    if (key === 'prefer' || key === 'avoid') {
      const nsfw = chip.classList.contains('is-nsfw');
      if (nsfw) {
        api.ensureNsfw().then((ok) => { if (ok) toggleMulti(key, id); else api.showToast('未通过 18+ 确认', 1400); });
        return;
      }
      toggleMulti(key, id);
    } else {
      sel[key] = id;
      persist();
      refreshChips();
    }
  }

  function toggleMulti(key, id) {
    const other = key === 'prefer' ? 'avoid' : 'prefer';
    const list = sel[key];
    const idx = list.indexOf(id);
    if (idx >= 0) list.splice(idx, 1);
    else {
      list.push(id);
      // 偏好 / 避开不重叠
      const oIdx = sel[other].indexOf(id);
      if (oIdx >= 0) sel[other].splice(oIdx, 1);
    }
    persist();
    refreshChips();
  }

  function refreshChips() {
    if (!modalEl) return;
    modalEl.querySelectorAll('.ai-chip').forEach((chip) => {
      const key = chip.dataset.key;
      const id = chip.dataset.id;
      const on = key === 'prefer' || key === 'avoid'
        ? sel[key].includes(id)
        : sel[key] === id;
      chip.classList.toggle('is-on', on);
    });
  }

  function cancelModal() {
    modalEl.hidden = true;
    // 弹窗取消：回到单人模式，不启动调度
    state = 'idle';
    api.setRoom('single');
  }

  function startFromModal() {
    const p = normalizePrefs(sel);
    modalEl.hidden = true;
    beginRun(p);
  }

  function beginRun(p) {
    runSeq += 1;
    const res = buildPlan(p, api.tools, Math.floor(Math.random() * 1e9) + 1);
    if (!res.ok) {
      api.showToast(res.reason || '暂无可用工具', 2200);
      state = 'idle';
      hidePanel();
      api.setRoom('single');
      return;
    }
    plan = res;
    stageIndex = 0;
    stageElapsed = 0;
    elapsed = 0;
    handles.clear();
    api.clearPlaced();
    api.setLocked(true);
    api.setRoom('ai');
    panelEl.hidden = false;
    applyStage(0);
    scheduleStage();
    startTick();
    state = 'running';
  }

  // ── 对外接口 ────────────────────────────────────────────────────
  function open() {
    if (state === 'running' || state === 'paused' || state === 'ending') return; // 防重入
    if (state === 'choosing') return;
    openModal();
  }

  function close() {
    stop();
  }

  /** 当前 AI 偏好（用于保存为预设） */
  function getPrefs() {
    return normalizeAiPrefs(sel) || { purpose: 'relax', intensity: 'medium', duration: '20', ear: 'both', prefer: [], avoid: [] };
  }

  /** 应用保存的 AI 偏好：写入本地并打开已预填的 AI 偏好弹窗，由用户确认开始 */
  function openWithPrefs(prefs) {
    const p = normalizeAiPrefs(prefs);
    if (!p) return false;
    if (state === 'running' || state === 'paused' || state === 'ending') stop();
    sel = p;
    persist();
    openModal(true);
    return true;
  }

  ensureStyle();

  return { open, close, getPrefs, openWithPrefs };
}

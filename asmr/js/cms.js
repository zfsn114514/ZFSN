// ZF ASMR · 前台 CMS 动态配置消费
// 职责：
//  · 拉取 /api/asmr/config（1.5s 超时，no-store），成功写入 localStorage 离线缓存；
//    失败 / 超时 / 无后端时回退最近缓存，仍无则返回 null（走静态默认）。
//  · 把配置中的 tools / categories / scenes / content 解析、过滤、排序后应用到前台；
//  · 为自定义工具（以及配置覆盖过变体的素材工具）生成通用音频播放实例，
//    支持 loop / loopStart / loopEnd / gain / 多变体切换，不依赖 /api/asmr/library。
// 纯函数部分可在 Node 单测中直接调用；DOM 应用部分在无 document 时静默跳过。

import { createAmbience } from './scenes.js';

const CACHE_KEY = 'zfsn:asmr:cms:v1';
const CONFIG_URL = '/api/asmr/config';
const FETCH_TIMEOUT_MS = 1500;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

let cachedConfig = null;

// ── 配置拉取与离线缓存 ────────────────────────────────────────────────

function isValidConfig(cfg) {
  return cfg && typeof cfg === 'object'
    && Array.isArray(cfg.tools)
    && Array.isArray(cfg.categories)
    && Array.isArray(cfg.scenes);
}

function readLocal() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const cfg = JSON.parse(raw);
    return isValidConfig(cfg) ? cfg : null;
  } catch {
    return null;
  }
}

function writeLocal(cfg) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(cfg)); } catch { /* 存储不可用不影响运行 */ }
}

/** 当前内存中的配置（loadCmsConfig 成功后更新）；未加载时为 null */
export function getCmsConfig() { return cachedConfig; }

/** localStorage 中最近一次成功的配置（离线回退）；无则 null */
export function getCachedConfig() { return readLocal(); }

/**
 * 拉取 CMS 配置：网络优先 → 离线缓存 → null（静态默认）。
 * @returns {Promise<object|null>}
 */
export async function loadCmsConfig() {
  let cfg = null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    const res = await fetch(CONFIG_URL, { cache: 'no-store', signal: ctrl.signal });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      if (isValidConfig(data)) cfg = data;
    }
  } catch {
    cfg = null;
  }
  if (cfg) {
    writeLocal(cfg);
    cachedConfig = cfg;
  } else {
    cachedConfig = readLocal();
  }
  return cachedConfig;
}

// ── 工具解析 ────────────────────────────────────────────────────────

function numOr(fallback, dflt) {
  const n = Number(fallback);
  return Number.isFinite(n) ? n : dflt;
}

/** 规范化变体：补齐 id/name/loop/loopStart/loopEnd/gain，丢弃非法 src */
function normalizeVariants(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  list.forEach((v, i) => {
    if (!v || typeof v !== 'object') return;
    let id = typeof v.id === 'string' && v.id ? v.id : `v${i + 1}`;
    if (seen.has(id)) id = `${id}-${i}`;
    seen.add(id);
    const src = typeof v.src === 'string' && v.src.trim() ? v.src.trim() : '';
    if (!src) return;
    const loop = v.loop == null ? true : !!v.loop;
    let loopStart = Number(v.loopStart);
    let loopEnd = Number(v.loopEnd);
    if (!Number.isFinite(loopStart)) loopStart = null;
    if (!Number.isFinite(loopEnd)) loopEnd = null;
    if (loopStart != null && loopEnd != null && !(loopStart >= 0 && loopEnd > loopStart)) {
      loopStart = null;
      loopEnd = null;
    }
    let gain = Number(v.gain);
    if (!Number.isFinite(gain)) gain = 1;
    gain = clamp(gain, 0.25, 4);
    out.push({
      id,
      name: typeof v.name === 'string' && v.name.trim() ? v.name.trim() : '标准',
      src,
      loop,
      loopStart,
      loopEnd,
      gain,
      note: typeof v.note === 'string' ? v.note : '',
    });
  });
  return out.slice(0, 20);
}

/**
 * 通用素材工具实例：解码变体音频，支持循环区间 / 增益 / 多变体切换 / 非循环重播。
 * 接口与既有 ToolInstance 一致：start / stop / setSpeed / setVariant / dispose。
 */
// 随机变体：同一工具在本次会话内记录上一次随机抽到的变体，避免连续重复
const lastRandomVariant = new Map();

function createGenericSampleInstance(tool, env) {
  const ctx = env.ctx;
  const variants = Array.isArray(tool.variants) ? tool.variants : [];
  const defVariant = variants[0] ? variants[0].id : null;
  const randomOn = !!tool.randomVariant && variants.length > 1;
  let variant = defVariant;
  let manualLocked = false;
  let speed = 1;
  let started = false;
  let disposed = false;
  let current = null; // { src, gain }
  let token = 0;
  let replayTimer = null;

  function meta(id) {
    return variants.find((v) => v.id === id) || variants[0] || null;
  }

  function clearReplay() {
    if (replayTimer) { clearTimeout(replayTimer); replayTimer = null; }
  }

  function teardownCurrent(fade) {
    const cur = current;
    current = null;
    if (!cur) return;
    try {
      const t = ctx.currentTime;
      if (fade) {
        cur.gain.gain.cancelScheduledValues(t);
        cur.gain.gain.setTargetAtTime(0, t, 0.014);
        cur.src.stop(t + 0.06);
      } else {
        cur.src.stop();
      }
    } catch { /* 已停止 */ }
    const g = cur.gain;
    setTimeout(() => { try { g.disconnect(); } catch { /* 忽略 */ } }, fade ? 120 : 0);
  }

  function pickRandomVariant() {
    const last = lastRandomVariant.get(tool.id);
    const pool = variants.filter((v) => v.id !== last);
    const list = pool.length ? pool : variants;
    const chosen = list[Math.floor(Math.random() * list.length)] || list[0];
    if (!chosen) return false;
    lastRandomVariant.set(tool.id, chosen.id);
    variant = chosen.id;
    try { if (typeof env.emit === 'function') env.emit('variant', { variant: chosen.id, toolId: tool.id }); } catch {}
    return true;
  }

  async function beginPlayback() {
    const my = ++token;
    if (randomOn && !manualLocked) pickRandomVariant();
    const v = meta(variant);
    if (!v) return;
    let buf;
    try {
      buf = await env.loadBuffer(v.src);
    } catch (err) {
      console.warn('[asmr] cms sample load failed:', tool.id, err);
      return;
    }
    if (disposed || !started || my !== token) return;
    teardownCurrent(false);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = !!v.loop;
    const ls = Number(v.loopStart);
    const le = Number(v.loopEnd);
    if (Number.isFinite(ls) && Number.isFinite(le) && ls >= 0 && le > ls && le <= buf.duration) {
      src.loopStart = ls;
      src.loopEnd = le;
    }
    src.playbackRate.value = speed;
    const gain = ctx.createGain();
    const t = ctx.currentTime;
    gain.gain.setValueAtTime(0, t);
    const g = Number(v.gain);
    gain.gain.linearRampToValueAtTime(Number.isFinite(g) && g > 0 ? g : 1, t + 0.02);
    src.connect(gain);
    gain.connect(env.input);
    src.onended = () => {
      try { gain.disconnect(); } catch { /* 忽略 */ }
      if (!current || current.src !== src) return;
      current = null;
      // 非循环素材：仍处于按住状态 → 间隔一小段后自动重播，形成连续体验
      if (started && !disposed && !v.loop) {
        clearReplay();
        replayTimer = setTimeout(() => {
          replayTimer = null;
          if (started && !disposed && !current) beginPlayback();
        }, Math.round(260 / clamp(speed, 0.5, 1.5)));
      }
    };
    try { src.start(t); } catch (err) { console.warn('[asmr] cms sample start failed:', tool.id, err); return; }
    current = { src, gain };
  }

  return {
    start() {
      if (disposed || started) return;
      started = true;
      beginPlayback();
    },
    stop() {
      if (!started) return;
      started = false;
      token++;
      clearReplay();
      teardownCurrent(true);
    },
    setSpeed(mult) {
      speed = clamp(Number(mult) || 1, 0.5, 1.5);
      if (current) {
        try { current.src.playbackRate.value = speed; } catch { /* 忽略 */ }
      }
    },
    setVariant(id) {
      if (!id || !meta(id)) return;
      // 手动/显式指定变体后锁定当前链，不再随机
      manualLocked = true;
      if (id === variant) return;
      variant = id;
      if (started && !disposed) {
        token++;
        clearReplay();
        teardownCurrent(true);
        beginPlayback();
      }
    },
    unlockRandom() { manualLocked = false; },
    dispose() {
      if (disposed) return;
      disposed = true;
      started = false;
      token++;
      clearReplay();
      teardownCurrent(false);
    },
  };
}

/**
 * 按配置解析工具列表：
 *  · 顺序按 config.tools；hidden 过滤；
 *  · 匹配到静态工具：保留 create / maxVolume / builtin / attribution 等运行时字段，
 *    覆盖 name/icon/desc（desc 非空才覆盖）/category/nsfw/defaultVolume/defaultSpeed；
 *  · 素材类用配置 variants 规范化覆盖（src/loop/loopStart/loopEnd/gain）；
 *  · 配置中不存在的静态工具（旧缓存）追加到末尾，不隐藏；
 *  · 配置里有 variants 但静态不存在的工具 → 生成自定义 sample 工具。
 * @param {Array<object>} staticTools 静态内置工具列表
 * @param {object|null} config CMS 配置
 * @returns {Array<object>}
 */
export function resolveTools(staticTools, config) {
  const statics = Array.isArray(staticTools) ? staticTools : [];
  if (!config || !Array.isArray(config.tools)) return statics.map((t) => ({ ...t }));

  const staticMap = new Map(statics.map((t) => [t.id, t]));
  const out = [];
  const seen = new Set();
  const cfgIds = new Set();

  for (const cfg of config.tools) {
    if (!cfg || !cfg.id) continue;
    cfgIds.add(cfg.id);
    if (cfg.hidden) continue;
    const st = staticMap.get(cfg.id);
    const base = st ? { ...st } : {};
    const kind = cfg.kind === 'synth' ? 'synth' : 'sample';
    const tool = {
      ...base,
      id: cfg.id,
      name: String(cfg.name || base.name || cfg.id),
      icon: cfg.icon || base.icon || '🎵',
      desc: typeof cfg.desc === 'string' && cfg.desc.trim() ? cfg.desc : (base.desc || ''),
      category: cfg.category || base.category || 'pleasure',
      nsfw: !!cfg.nsfw,
      kind,
      source: cfg.source || base.source || (st ? 'builtin' : 'custom'),
      builtin: base.builtin != null ? !!base.builtin : !!cfg.builtin,
      defaultVolume: numOr(cfg.defaultVolume, numOr(base.defaultVolume, 0.8)),
      defaultSpeed: numOr(cfg.defaultSpeed, numOr(base.defaultSpeed, 1)),
      randomVariant: kind === 'sample' && cfg.special !== 'random-whisper' ? !!cfg.randomVariant : false,
    };
    if (cfg.special) tool.special = cfg.special;
    if (st && st.maxVolume != null) tool.maxVolume = st.maxVolume;
    if (st && st.noVolumeDefaults) tool.noVolumeDefaults = true;
    if (st && st.attribution) tool.attribution = st.attribution;

    if (kind === 'sample' && cfg.special !== 'random-whisper') {
      const variants = normalizeVariants(cfg.variants);
      if (variants.length) {
        tool.variants = variants;
        tool.audio = Object.fromEntries(variants.map((v) => [v.id, {
          file: v.src, loop: v.loop, loopStart: v.loopStart, loopEnd: v.loopEnd, gain: v.gain,
        }]));
        tool.create = (env) => createGenericSampleInstance(tool, env);
      } else if (!st) {
        continue; // 自定义工具必须至少带一个变体
      }
      // 无变体的内置特殊工具（random-whisper）保留静态 create / pool / audio
    } else {
      tool.variants = Array.isArray(st?.variants) ? st.variants : [];
    }
    out.push(tool);
    seen.add(tool.id);
  }

  // 旧缓存 / 静态兜底：配置未提及的静态工具追加到末尾；显式隐藏的不再补回
  for (const st of statics) {
    if (!cfgIds.has(st.id)) out.push({ ...st });
  }
  return out;
}

// ── 分类解析 ────────────────────────────────────────────────────────

/**
 * 返回配置中的可见分类；无配置时回退静态分类。
 * @param {object|null} config CMS 配置
 * @param {Array<object>} staticCats 静态分类
 * @returns {Array<object>}
 */
export function resolveCategories(config, staticCats) {
  const statics = Array.isArray(staticCats) ? staticCats : [];
  if (!config || !Array.isArray(config.categories)) return statics.map((c) => ({ ...c }));
  return config.categories
    .filter((c) => c && c.id && !c.hidden)
    .map((c) => ({
      id: c.id,
      name: String(c.name || c.id),
      icon: c.icon || '🏷',
      nsfw: !!c.nsfw,
      builtin: !!c.builtin,
    }));
}

// ── 场景解析 ────────────────────────────────────────────────────────

const WEATHER_AMBIENCE = {
  sunny: 'air',
  'light-rain': 'rain',
  'moderate-rain': 'rain',
  'heavy-rain': 'rain',
  thunderstorm: 'thunder',
  snow: 'snow',
};
const WEATHER_MUSIC = {
  sunny: 'none',
  'light-rain': 'rain',
  'moderate-rain': 'rain',
  'heavy-rain': 'rain',
  thunderstorm: 'thunder',
  snow: 'snow',
};

/**
 * 按配置重建场景列表：
 *  · 内置场景复用静态 createAmbience / music 模板，覆盖 name/period/weather/image；
 *  · 自定义场景按 weather 选对应合成底噪；
 *  · hidden 过滤；顺序按配置；配置缺失时保留静态默认。
 * @param {Array<object>} scenes 静态 SCENES
 * @param {object|null} config CMS 配置
 * @returns {Array<object>}
 */
export function applySceneConfig(scenes, config) {
  const statics = Array.isArray(scenes) ? scenes : [];
  if (!config || !Array.isArray(config.scenes) || !config.scenes.length) {
    return statics.map((s) => ({ ...s }));
  }
  const staticMap = new Map(statics.map((s) => [s.id, s]));
  const out = [];
  for (const cfg of config.scenes) {
    if (!cfg || !cfg.id || cfg.hidden) continue;
    const st = staticMap.get(cfg.id);
    const period = cfg.period === 'night' ? 'night' : 'day';
    const weather = cfg.weather || st?.weather || 'sunny';
    if (st) {
      out.push({
        ...st,
        name: String(cfg.name || st.name),
        period,
        weather,
        image: cfg.image || st.image,
        hidden: !!cfg.hidden,
        builtin: true,
      });
    } else {
      const ambKey = WEATHER_AMBIENCE[weather] || 'air';
      out.push({
        id: cfg.id,
        name: String(cfg.name || cfg.id),
        period,
        weather,
        image: cfg.image || '',
        music: WEATHER_MUSIC[weather] || 'none',
        hidden: !!cfg.hidden,
        builtin: false,
        createAmbience(env) { return createAmbience(env, ambKey); },
      });
    }
  }
  return out;
}

// ── 页面文案解析与应用 ───────────────────────────────────────────────

const strField = (v, dflt = '') => (typeof v === 'string' ? v.slice(0, 5000) : dflt);

/** 解析 / 归一化 content，缺失字段补默认（空串 / 空数组） */
export function parseCmsContent(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const steps = Array.isArray(c.onboardingSteps)
    ? c.onboardingSteps.slice(0, 5).map((s, i) => ({
        icon: strField(s?.icon),
        title: strField(s?.title, `第 ${i + 1} 步`),
        body: strField(s?.body),
        sub: strField(s?.sub),
      }))
    : [];
  return {
    siteTitle: strField(c.siteTitle),
    brandTitle: strField(c.brandTitle),
    brandSubtitle: strField(c.brandSubtitle),
    workspaceHint: strField(c.workspaceHint),
    ageTitle: strField(c.ageTitle),
    ageText: strField(c.ageText),
    credits: strField(c.credits),
    onboardingTitle: strField(c.onboardingTitle),
    onboardingSteps: steps,
  };
}

function setText(sel, val, asHtml) {
  if (!val) return;
  const el = typeof document !== 'undefined' ? document.querySelector(sel) : null;
  if (!el) return;
  if (asHtml) el.innerHTML = val;
  else el.textContent = val;
}

function applyOnboardingSteps(steps) {
  if (!Array.isArray(steps) || !steps.length || typeof document === 'undefined') return;
  steps.forEach((step, i) => {
    const sec = document.querySelector(`.onboard-step[data-step="${i}"]`);
    if (!sec) return;
    if (step.icon) {
      const ico = sec.querySelector('.onboard-ico');
      if (ico) ico.textContent = step.icon;
    }
    if (step.title) {
      const h4 = sec.querySelector('h4');
      if (h4) h4.textContent = step.title;
    }
    if (step.body) {
      const p = [...sec.querySelectorAll('p')].find((x) => !x.classList.contains('onboard-sub'));
      if (p) p.innerHTML = step.body;
    }
    if (step.sub) {
      const sub = sec.querySelector('.onboard-sub');
      if (sub) sub.textContent = step.sub;
    }
  });
}

/**
 * 应用 CMS 页面文案；缺失字段保持原默认。
 * @param {object|null} content config.content
 */
export function applyCmsContent(content) {
  if (typeof document === 'undefined') return;
  const c = parseCmsContent(content);
  if (c.siteTitle) document.title = c.siteTitle;
  setText('.brand__title', c.brandTitle, true);
  setText('.brand__eyebrow', c.brandSubtitle, false);
  setText('#workspace-hint', c.workspaceHint, false);
  setText('#nsfw-title', c.ageTitle, false);
  setText('.nsfw-text', c.ageText, true);
  if (c.credits) {
    setText('.scene-credits', c.credits, true);
    setText('#site-credit', c.credits, true);
  }
  setText('#onboarding-title', c.onboardingTitle, false);
  applyOnboardingSteps(c.onboardingSteps);
}

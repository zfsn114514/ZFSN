// ZF ASMR · 耳语工具与「随机耳语」
// 随机耳语：每次播放从全部耳语类音频（ear_whisper / nsfw_whisper / whisper_soft / whisper_lullaby /
// whisper_close / whisper_dual / whisper_breathy / whisper_en 等实际入库清单）中抽取一条；
// 播完自动换下一条，并用洗牌袋 + 全局去重避免连续重复同一条。
// 仍以普通 ToolChain 驱动：音量 / 声像 / 速度 / 放置 / 收藏 / AI 模式全部沿用既有链路。

import { SAMPLE_TOOLS } from './sample-tools.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const SAMPLE_BASE = new URL('./sample-tools.js', import.meta.url).href;

export const WHISPER_AUDIO_IDS = [
  'ear-whisper',
  'nsfw-whisper',
  'whisper-soft',
  'whisper-lullaby',
  'whisper-close',
  'whisper-dual',
  'whisper-breathy',
  'whisper-en',
];

export function isWhisperTool(tool) {
  if (!tool || !tool.id || tool.id === 'whisper-random') return false;
  if (WHISPER_AUDIO_IDS.includes(tool.id)) return true;
  if (tool.category === 'whisper') return true;
  return /(^|-)whisper(-|$)/.test(tool.id) && tool.category !== 'nsfw';
}

/**
 * 汇总全部耳语音频片段（每个工具的每个变体各算一条）。
 * 固定 loop=false：随机耳语必须单条播完后自动切换，不能整段循环。
 */
export function collectWhisperPool(tools = SAMPLE_TOOLS) {
  const out = [];
  const seen = new Set();
  for (const tool of tools || []) {
    if (!isWhisperTool(tool)) continue;
    const audio = tool.audio || {};
    const variants = (tool.variants && tool.variants.length)
      ? tool.variants
      : Object.keys(audio).map((id) => ({ id, name: '标准' }));
    for (const v of variants) {
      const a = audio[v.id];
      if (!a || !(a.file || a.src)) continue;
      const file = a.file || a.src;
      if (seen.has(file)) continue;
      seen.add(file);
      out.push({
        toolId: tool.id,
        category: tool.category,
        variantId: v.id,
        label: `${tool.name}·${v.name || '标准'}`,
        toolName: tool.name,
        variantName: v.name || '标准',
        file,
        loop: false,
      });
    }
  }
  return out;
}

/**
 * 洗牌袋随机抽取器：每轮把整个池子洗牌后依次取，取完再洗；
 * 且保证相邻两次（含跨轮边界）绝不抽到同一条。
 * @param {number} count 池大小
 * @param {() => number} rnd 可注入随机源（测试用）
 */
export function createWhisperPicker(count, rnd = Math.random) {
  const n = Math.max(0, Math.floor(count));
  let bag = [];
  let last = -1;
  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };
  function refill() {
    const arr = [];
    for (let i = 0; i < n; i++) arr.push(i);
    shuffle(arr);
    // 跨轮边界：新一轮首个/最后一个都不能与上次相同
    if (n > 1 && arr[arr.length - 1] === last) {
      const j = Math.floor(rnd() * (n - 1));
      [arr[arr.length - 1], arr[j]] = [arr[j], arr[arr.length - 1]];
    }
    bag = arr;
  }
  function next() {
    if (!n) return -1;
    if (!bag.length) refill();
    let idx = bag.pop();
    if (n > 1 && idx === last && bag.length) {
      // 极端情况下袋内仍与上次相同：与下一枚交换，把重复的放回袋里稍后再抽
      idx = bag.pop();
      bag.push(last);
      if (idx === last) idx = bag.pop();
    }
    last = idx;
    return idx;
  }
  return {
    next,
    reset() { bag = []; last = -1; },
    get last() { return last; },
    get remaining() { return bag.length; },
  };
}

const RANDOM_POOL = collectWhisperPool(SAMPLE_TOOLS);
const SHARED_PICKER = createWhisperPicker(RANDOM_POOL.length);

export function createRandomWhisperInstance(tool, env) {
  const pool = tool.pool || RANDOM_POOL;
  const ctx = env.ctx;
  let started = false;
  let disposed = false;
  let speed = 1;
  let token = 0;
  let current = null;
  let replayTimer = null;
  const history = [];

  function clearReplay() {
    if (replayTimer) { clearTimeout(replayTimer); replayTimer = null; }
  }
  function teardown(fade) {
    const cur = current;
    current = null;
    if (!cur) return;
    try {
      const t = ctx.currentTime;
      if (fade) {
        cur.gain.gain.cancelScheduledValues(t);
        cur.gain.gain.setTargetAtTime(0, t, 0.014);
        cur.src.stop(t + 0.07);
      } else {
        cur.src.stop();
      }
    } catch { /* 已停止 */ }
    const g = cur.gain;
    setTimeout(() => { try { g.disconnect(); } catch {} }, fade ? 160 : 0);
  }

  function scheduleNext(delayMs) {
    clearReplay();
    replayTimer = setTimeout(() => {
      replayTimer = null;
      if (started && !disposed && !current) beginPlayback();
    }, Math.max(120, Math.round(delayMs / clamp(speed, 0.5, 1.5))));
  }

  async function beginPlayback() {
    if (disposed || !started || !pool.length) return;
    const my = ++token;
    const idx = SHARED_PICKER.next();
    if (idx < 0) return;
    const clip = pool[idx];
    const absUrl = new URL(clip.file, SAMPLE_BASE).href;
    let buf;
    try {
      buf = await env.loadBuffer(absUrl);
    } catch (err) {
      console.warn('[asmr] random whisper load failed:', clip.file, err);
      if (started && !disposed && my === token) scheduleNext(420);
      return;
    }
    if (disposed || !started || my !== token) return;
    teardown(false);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = false; // 单条播完后再抽下一条
    src.playbackRate.value = speed;
    const gain = ctx.createGain();
    const t = ctx.currentTime;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(1, t + 0.035);
    src.connect(gain);
    gain.connect(env.input);
    src.onended = () => {
      try { gain.disconnect(); } catch {}
      if (!current || current.src !== src) return;
      current = null;
      if (started && !disposed) scheduleNext(300); // 留一点呼吸间隔后随机换下一条
    };
    try {
      src.start(t);
    } catch (err) {
      console.warn('[asmr] random whisper start failed:', err);
      if (started && !disposed) scheduleNext(420);
      return;
    }
    current = { src, gain, clip, index: idx };
    history.push({ index: idx, toolId: clip.toolId, label: clip.label, at: Date.now() });
    if (history.length > 64) history.shift();
    try { env.emit?.('whisper', { index: idx, toolId: clip.toolId, label: clip.label, file: clip.file }); } catch {}
  }

  return {
    start() {
      if (disposed || started) return;
      started = true;
      clearReplay();
      teardown(true);
      beginPlayback();
    },
    stop() {
      if (!started) return;
      started = false;
      token++;
      clearReplay();
      teardown(true);
    },
    /** 单击试听/触发：未处于按住状态时也会播一条并自动续播下一条 */
    trigger() {
      if (disposed) return;
      if (!started) { started = true; beginPlayback(); }
    },
    setSpeed(mult) {
      speed = clamp(Number(mult) || 1, 0.5, 1.5);
      if (current) { try { current.src.playbackRate.value = speed; } catch {} }
    },
    setVariant() {},
    get currentClip() { return history.length ? history[history.length - 1] : null; },
    get history() { return history.slice(); },
    get isPlaying() { return !!current; },
    dispose() {
      if (disposed) return;
      disposed = true;
      started = false;
      token++;
      clearReplay();
      teardown(false);
    },
  };
}

export const RANDOM_WHISPER_TOOL = {
  id: 'whisper-random',
  name: '随机耳语',
  category: 'whisper',
  icon: '🎲',
  kind: 'sample',
  nsfw: false,
  desc: `每次播放从全部 ${RANDOM_POOL.length} 条耳语音频里随机抽一条，播完自动换下一条，绝不连续重复（含温柔、哄睡、贴耳、左右耳交替、气声、英文与亲密耳语）`,
  attribution: 'AI 生成（本项目内生成）',
  variants: [],
  audio: {},
  pool: RANDOM_POOL,
  create(env) { return createRandomWhisperInstance(this, env); },
};

export const WHISPER_TOOLS = [RANDOM_WHISPER_TOOL];

/** 测试辅助：重置共享随机袋 */
export function __resetRandomWhisperPickerForTest() {
  SHARED_PICKER.reset();
}

export const __whisperInternals = { RANDOM_POOL, SHARED_PICKER };
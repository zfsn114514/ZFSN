// ZF ASMR · 场景清单（#4）
// 12 个场景：day/night × sunny/light-rain/moderate-rain/heavy-rain/thunderstorm/snow
// 底图由外部分工按 `../scenes/<period>-<weather>.webp` 命名放置；环境底噪为程序合成，零外部音频文件。

// ── 环境底噪合成（自包含 WebAudio 噪声，不 import 其他 Agent 文件）────────────

/** 生成循环噪声缓冲；color: 'white' | 'brown' */
function noiseBuffer(ctx, seconds, color) {
  const rate = ctx.sampleRate;
  const len = Math.floor(rate * seconds);
  const buf = ctx.createBuffer(1, len, rate);
  const d = buf.getChannelData(0);
  let brown = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    if (color === 'brown') {
      brown = (brown + 0.02 * w) / 1.02;
      d[i] = brown * 3.5;
    } else {
      d[i] = w;
    }
  }
  return buf;
}

// 各场景底噪参数：滤波类型/频率、音量、缓慢起伏 LFO
const AMBIENCE_PRESETS = {
  air:     { color: 'white', lowpass: 900,  gain: 0.025, lfoRate: 0.10, lfoDepth: 0.2 },
  rain:    { color: 'white', bandpass: 1600, q: 0.6, lowpass: 4200, gain: 0.055, lfoRate: 0.25, lfoDepth: 0.25 },
  thunder: { color: 'brown', lowpass: 240,  gain: 0.09,  lfoRate: 0.07, lfoDepth: 0.4 },
  snow:    { color: 'white', lowpass: 480,  gain: 0.014, lfoRate: 0.05, lfoDepth: 0.3 },
};

/**
 * 创建轻量环境底噪 ToolInstance。
 * @param {object} env ToolEnv（ctx / input / emit ...）
 * @param {keyof AMBIENCE_PRESETS} presetKey
 * @returns {import('./engine.js').ToolInstance}
 */
export function createAmbience(env, presetKey) {
  const cfg = AMBIENCE_PRESETS[presetKey] || AMBIENCE_PRESETS.air;
  const ctx = env.ctx;

  const instance = {
    started: false,
    disposed: false,
    speed: 1,
    nodes: null,
  };

  instance.start = () => {
    if (instance.disposed || instance.started) return;
    instance.started = true;
    const t = ctx.currentTime;

    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer(ctx, 2, cfg.color);
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    if (cfg.bandpass) {
      filter.type = 'bandpass';
      filter.frequency.value = cfg.bandpass;
      filter.Q.value = cfg.q;
    } else {
      filter.type = 'lowpass';
      filter.frequency.value = cfg.lowpass;
    }

    let tail = null;
    if (cfg.lowpass && filter.type === 'bandpass') {
      tail = ctx.createBiquadFilter();
      tail.type = 'lowpass';
      tail.frequency.value = cfg.lowpass;
      filter.connect(tail);
    }

    const gain = ctx.createGain();
    gain.gain.value = 0;

    src.connect(filter);
    if (tail) tail.connect(gain);
    else filter.connect(gain);
    gain.connect(env.input);

    // 缓慢起伏的音量 LFO，避免平直噪声感
    let lfo = null;
    let lfoGain = null;
    if (cfg.lfoDepth > 0) {
      lfo = ctx.createOscillator();
      lfo.frequency.value = cfg.lfoRate * instance.speed;
      lfoGain = ctx.createGain();
      lfoGain.gain.value = cfg.gain * cfg.lfoDepth;
      lfo.connect(lfoGain);
      lfoGain.connect(gain.gain);
      lfo.start();
    }

    gain.gain.setTargetAtTime(cfg.gain, t, 0.4);
    src.start();

    instance.nodes = { src, filter, tail, gain, lfo, lfoGain };
  };

  instance.stop = () => {
    if (!instance.started || instance.disposed) return;
    instance.started = false;
    const n = instance.nodes;
    if (!n) return;
    const t = ctx.currentTime;
    n.gain.gain.cancelScheduledValues(t);
    n.gain.gain.setTargetAtTime(0, t, 0.03);
    try { n.src.stop(t + 0.15); } catch { /* 已停止 */ }
    try { n.lfo?.stop(t + 0.15); } catch { /* 已停止 */ }
    setTimeout(() => {
      try {
        n.src.disconnect();
        n.filter.disconnect();
        n.tail?.disconnect();
        n.gain.disconnect();
        n.lfo?.disconnect();
        n.lfoGain?.disconnect();
      } catch { /* 已断开 */ }
      instance.nodes = null;
    }, 200);
  };

  instance.setSpeed = (mult) => {
    instance.speed = Math.min(1.5, Math.max(0.5, mult));
    if (instance.nodes?.lfo) instance.nodes.lfo.frequency.value = cfg.lfoRate * instance.speed;
  };

  instance.dispose = () => {
    instance.stop();
    instance.disposed = true;
  };

  return instance;
}

// ── 场景清单 ──────────────────────────────────────────────────────────────

const PERIOD_LABEL = { day: '白天', night: '夜晚' };

// 底图版本号：重做底图时递增，让同名 webp 绕过浏览器/CDN 的长缓存（_headers 对 *.webp 设 30 天缓存）。
export const SCENE_IMAGE_VERSION = '20261219';

const WEATHER_DEFS = [
  { id: 'sunny',        label: '晴', music: 'none',     ambience: 'air' },
  { id: 'light-rain',   label: '小雨', music: 'rain',    ambience: 'rain' },
  { id: 'moderate-rain',label: '中雨', music: 'rain',    ambience: 'rain' },
  { id: 'heavy-rain',   label: '大雨', music: 'rain',    ambience: 'rain' },
  { id: 'thunderstorm', label: '雷雨', music: 'thunder', ambience: 'thunder' },
  { id: 'snow',         label: '雪',  music: 'snow',     ambience: 'snow' },
];

/** @type {Array<{id:string,period:'day'|'night',weather:string,name:string,image:string,music:string,createAmbience:(env:object)=>object}>} */
export const SCENES = [];

for (const period of ['day', 'night']) {
  for (const w of WEATHER_DEFS) {
    SCENES.push({
      id: `${period}-${w.id}`,
      period,
      weather: w.id,
      name: `${PERIOD_LABEL[period]} · ${w.label}`,
      image: new URL(`../scenes/${period}-${w.id}.webp`, import.meta.url).href + `?v=${SCENE_IMAGE_VERSION}`,
      music: w.music,
      createAmbience(env) {
        return createAmbience(env, w.ambience);
      },
    });
  }
}

// 兼容别名
export const SCENE_LIST = SCENES;

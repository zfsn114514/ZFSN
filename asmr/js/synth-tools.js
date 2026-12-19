// ZF ASMR · 自然与天气类程序合成工具（零外部音频文件）
// 接口契约见 docs/asmr/CONTRACT.md 第 2/4 节：ToolDefinition / ToolInstance
// 输出只接 env.input，不直连 ctx.destination；不改动 env.input.gain。

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/* ---------- 基础工具 ---------- */

function makeKit(env) {
  const ctx = env.ctx;
  const out = ctx.createGain();
  out.gain.value = 0;
  out.connect(env.input);
  const state = {
    started: false,
    disposed: false,
    speed: 1,
    variant: null,
    sources: [],
    timers: [],
    nodes: [],
  };
  return { ctx, env, out, state };
}

function whiteNoise(ctx, seconds = 2) {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

function brownNoise(ctx, seconds = 3) {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    last = (last + 0.02 * w) / 1.02;
    d[i] = last * 3.2;
  }
  return buf;
}

function noiseSource(ctx, buffer) {
  const s = ctx.createBufferSource();
  s.buffer = buffer;
  s.loop = true;
  return s;
}

// 单次延时（受 started/disposed 保护）
function later(kit, fn, delayMs) {
  const id = setTimeout(() => {
    if (kit.state.disposed || !kit.state.started) return;
    fn();
  }, Math.max(0, delayMs));
  kit.state.timers.push(id);
  return id;
}

// 循环调度；intervalMs 可为数字或返回毫秒的函数，间隔随 speed 缩放
function repeat(kit, fn, intervalMs) {
  const gap = () => (typeof intervalMs === 'function' ? intervalMs() : intervalMs);
  const tick = () => {
    if (kit.state.disposed || !kit.state.started) return;
    fn();
    kit.state.timers.push(setTimeout(tick, Math.max(60, gap() / kit.state.speed)));
  };
  kit.state.timers.push(setTimeout(tick, Math.max(60, gap() / kit.state.speed)));
}

function fadeIn(kit) {
  const t = kit.ctx.currentTime;
  try {
    kit.out.gain.cancelScheduledValues(t);
    kit.out.gain.setTargetAtTime(1, t, 0.06);
  } catch { kit.out.gain.value = 1; }
}

function stopKit(kit, teardown) {
  const t = kit.ctx.currentTime;
  try {
    kit.out.gain.cancelScheduledValues(t);
    kit.out.gain.setTargetAtTime(0, t, 0.012); // 约 30ms 淡出
  } catch { kit.out.gain.value = 0; }
  const id = setTimeout(() => { try { teardown && teardown(); } catch { /* 忽略 */ } }, 35);
  kit.state.timers.push(id);
}

function disposeKit(kit) {
  if (kit.state.disposed) return;
  kit.state.disposed = true;
  for (const t of kit.state.timers) clearTimeout(t);
  kit.state.timers = [];
  for (const s of kit.state.sources) { try { s.stop(); } catch { /* 忽略 */ } try { s.disconnect(); } catch { /* 忽略 */ } }
  kit.state.sources = [];
  for (const n of kit.state.nodes) { try { n.disconnect(); } catch { /* 忽略 */ } }
  kit.state.nodes = [];
  try { kit.out.disconnect(); } catch { /* 忽略 */ }
}

function lfo(ctx, freq, depth, targetParam) {
  const osc = ctx.createOscillator();
  osc.frequency.value = freq;
  const depthGain = ctx.createGain();
  depthGain.gain.value = depth;
  osc.connect(depthGain);
  depthGain.connect(targetParam);
  osc.start();
  return osc;
}

/* ---------- 一次性音色 ---------- */

// 屋檐滴水：正弦音高快速下坠 + 短包络
function drip(ctx, dest, { f0 = 800, vol = 0.4, dur = 0.14 } = {}) {
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(f0, t);
  osc.frequency.exponentialRampToValueAtTime(Math.max(120, f0 * 0.42), t + dur * 0.7);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  osc.connect(g); g.connect(dest);
  osc.start(t); osc.stop(t + dur + 0.05);
}

// 雨滴敲击：三角波短ping
function dropPing(ctx, dest, { f0 = 1800, vol = 0.15, dur = 0.09 } = {}) {
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(f0, t);
  osc.frequency.exponentialRampToValueAtTime(f0 * 0.55, t + dur);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  osc.connect(g); g.connect(dest);
  osc.start(t); osc.stop(t + dur + 0.03);
}

// 鸟鸣：正弦扫频啁啾
function chirp(ctx, dest, { base = 2800, vol = 0.3, dur = 0.12, sweep = 1.4 } = {}) {
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(base, t);
  osc.frequency.exponentialRampToValueAtTime(base * sweep, t + dur * 0.5);
  osc.frequency.exponentialRampToValueAtTime(base * 0.9, t + dur);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  osc.connect(g); g.connect(dest);
  osc.start(t); osc.stop(t + dur + 0.05);
}

// 雷声：布朗噪声低鸣 + 可选高频炸响
function rumble(ctx, dest, { dur = 2.5, cutoff = 160, vol = 0.6, crack = 0.15 } = {}) {
  const t = ctx.currentTime;
  const src = ctx.createBufferSource();
  src.buffer = brownNoise(ctx, dur + 0.6);
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = cutoff;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.18);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(lp); lp.connect(g); g.connect(dest);
  src.start(t); src.stop(t + dur + 0.3);

  if (crack > 0) {
    const cs = ctx.createBufferSource();
    cs.buffer = whiteNoise(ctx, 0.5);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1000;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(crack, t);
    cg.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    cs.connect(hp); hp.connect(cg); cg.connect(dest);
    cs.start(t); cs.stop(t + 0.35);
  }
}

/* ---------- 连续环境音构建器 ---------- */

// 雨声：白噪声低通湿底 + 带通雨幕 + 随机雨滴
function rainBuild(kit, cfg) {
  const ctx = kit.ctx;
  const src = noiseSource(ctx, whiteNoise(ctx, 2));
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = cfg.cutoff; lp.Q.value = 0.6;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = cfg.cutoff * 1.6; bp.Q.value = 0.4;
  const wet = ctx.createGain(); wet.gain.value = cfg.wet;
  const amp = ctx.createGain(); amp.gain.value = cfg.gain;
  src.connect(lp); lp.connect(amp);
  src.connect(bp); bp.connect(wet); wet.connect(amp);
  amp.connect(kit.out);
  src.start();
  const lfoOsc = lfo(ctx, 0.13, cfg.gain * 0.15, amp.gain);
  repeat(kit, () => {
    dropPing(ctx, kit.out, { f0: 1400 + Math.random() * 1600, vol: cfg.dropVol, dur: 0.08 });
  }, cfg.dropGap);
  return {
    stop() { try { src.stop(); } catch { /* 忽略 */ } try { lfoOsc.stop(); } catch { /* 忽略 */ } },
  };
}

// 风：带通噪声 + 双通道 LFO（音量/频率）+ 随机阵风
function windBuild(kit, cfg) {
  const ctx = kit.ctx;
  const src = noiseSource(ctx, whiteNoise(ctx, 2));
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = cfg.cutoff; bp.Q.value = 1.1;
  const amp = ctx.createGain(); amp.gain.value = cfg.gain;
  src.connect(bp); bp.connect(amp); amp.connect(kit.out);
  src.start();
  const lfoA = lfo(ctx, cfg.lfoA, cfg.gain * 0.4, amp.gain);
  const lfoF = lfo(ctx, cfg.lfoF, cfg.cutoff * 0.35, bp.frequency);
  if (cfg.gust) {
    repeat(kit, () => {
      const t = ctx.currentTime;
      bp.frequency.setTargetAtTime(cfg.cutoff * 1.7, t, 0.3);
      amp.gain.setTargetAtTime(cfg.gain * 1.5, t, 0.25);
      later(kit, () => {
        bp.frequency.setTargetAtTime(cfg.cutoff, ctx.currentTime, 0.5);
        amp.gain.setTargetAtTime(cfg.gain, ctx.currentTime, 0.5);
      }, 900);
    }, cfg.gustGap);
  }
  return {
    stop() {
      try { src.stop(); } catch { /* 忽略 */ }
      try { lfoA.stop(); } catch { /* 忽略 */ }
      try { lfoF.stop(); } catch { /* 忽略 */ }
    },
  };
}

// 海浪：慢周期 LFO 推低通浪涌 + 带通白沫声
function wavesBuild(kit, cfg) {
  const ctx = kit.ctx;
  const src = noiseSource(ctx, whiteNoise(ctx, 2));
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = 800;
  const amp = ctx.createGain(); amp.gain.value = 0.05;
  const hiss = ctx.createBiquadFilter();
  hiss.type = 'bandpass'; hiss.frequency.value = 3200; hiss.Q.value = 0.5;
  const hissGain = ctx.createGain(); hissGain.gain.value = 0;
  src.connect(lp); lp.connect(amp); amp.connect(kit.out);
  src.connect(hiss); hiss.connect(hissGain); hissGain.connect(kit.out);
  src.start();

  const lfoOsc = ctx.createOscillator();
  lfoOsc.frequency.value = 1 / cfg.period;
  const lfoDepth = ctx.createGain(); lfoDepth.gain.value = cfg.gain * 0.5;
  lfoOsc.connect(lfoDepth); lfoDepth.connect(amp.gain);
  const hissDepth = ctx.createGain(); hissDepth.gain.value = cfg.hiss * 0.5;
  lfoOsc.connect(hissDepth); hissDepth.connect(hissGain.gain);
  lfoOsc.start();
  return { stop() { try { src.stop(); } catch { /* 忽略 */ } try { lfoOsc.stop(); } catch { /* 忽略 */ } } };
}

// 鸟鸣：分组随机啁啾
function birdsBuild(kit, cfg) {
  const ctx = kit.ctx;
  repeat(kit, () => {
    const n = cfg.group[0] + Math.floor(Math.random() * (cfg.group[1] - cfg.group[0] + 1));
    for (let i = 0; i < n; i++) {
      later(kit, () => {
        chirp(ctx, kit.out, {
          base: cfg.base[0] + Math.random() * (cfg.base[1] - cfg.base[0]),
          vol: cfg.vol,
          dur: 0.1 + Math.random() * 0.08,
        });
      }, i * (130 + Math.random() * 80));
    }
  }, cfg.gap);
  return { stop() { /* 定时器随 kit 清理 */ } };
}

// 虫鸣：高频正弦群 + 方波调幅
function cricketsBuild(kit, cfg) {
  const ctx = kit.ctx;
  const amp = ctx.createGain(); amp.gain.value = 0; amp.connect(kit.out);
  const oscs = cfg.osc.map((f) => {
    const o = ctx.createOscillator();
    o.type = 'sine'; o.frequency.value = f;
    const og = ctx.createGain(); og.gain.value = cfg.vol / cfg.osc.length;
    o.connect(og); og.connect(amp);
    o.start();
    return o;
  });
  const am = ctx.createOscillator();
  am.type = 'square'; am.frequency.value = cfg.rate;
  const amDepth = ctx.createGain(); amDepth.gain.value = cfg.vol;
  am.connect(amDepth); amDepth.connect(amp.gain);
  am.start();
  return {
    stop() { [...oscs, am].forEach((o) => { try { o.stop(); } catch { /* 忽略 */ } }); },
  };
}

// 雪/静风：极低通柔噪 + 微弱呼吸 LFO
function snowBuild(kit, cfg) {
  const ctx = kit.ctx;
  const src = noiseSource(ctx, whiteNoise(ctx, 2));
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = cfg.cutoff;
  const amp = ctx.createGain(); amp.gain.value = cfg.gain;
  src.connect(lp); lp.connect(amp); amp.connect(kit.out);
  src.start();
  const lfoOsc = lfo(ctx, 0.09, cfg.gain * 0.3, amp.gain);
  return { stop() { try { src.stop(); } catch { /* 忽略 */ } try { lfoOsc.stop(); } catch { /* 忽略 */ } } };
}

/* ---------- 工具实例工厂 ---------- */

function createAmbient(env, def) {
  const kit = makeKit(env);
  let graph = null;
  const cfg = () => def.params(kit.state.variant, kit.state.speed);

  const launch = () => { graph = def.build(kit, cfg()); };
  const teardown = () => {
    graph && graph.stop();
    graph = null;
    for (const t of kit.state.timers) clearTimeout(t);
    kit.state.timers = [];
  };

  return {
    start() {
      if (kit.state.started || kit.state.disposed) return;
      kit.state.started = true;
      launch();
      fadeIn(kit);
    },
    stop() {
      if (!kit.state.started) return;
      kit.state.started = false;
      stopKit(kit, teardown);
    },
    setSpeed(m) {
      kit.state.speed = clamp(Number(m) || 1, 0.5, 1.5);
      if (kit.state.started) { teardown(); launch(); }
    },
    setVariant(id) {
      kit.state.variant = id;
      if (kit.state.started) { teardown(); launch(); }
    },
    trigger() { def.onTrigger && def.onTrigger(kit, cfg()); },
    dispose() { disposeKit(kit); },
  };
}

// 变体参数查表：兜底取第一个变体
function pickVariant(variants, variant) {
  const keys = Object.keys(variants);
  return variants[variant] || variants[keys[0]];
}

/* ---------- 工具定义 ---------- */

export const SYNTH_TOOLS = [
  {
    id: 'rain-light',
    name: '小雨',
    category: 'weather',
    icon: '🌧',
    kind: 'synth',
    variants: [
      { id: 'drizzle', name: '细雨' },
      { id: 'mist', name: '薄雾雨' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            drizzle: { cutoff: 2400, gain: 0.22, wet: 0.12, dropVol: 0.1, dropGap: [900, 1800] },
            mist: { cutoff: 1400, gain: 0.18, wet: 0.08, dropVol: 0.07, dropGap: [1600, 3000] },
          }, variant);
          const sp = 1 + (speed - 1) * 0.3;
          return {
            cutoff: v.cutoff * sp,
            gain: v.gain * (0.9 + (speed - 1) * 0.2),
            wet: v.wet,
            dropVol: v.dropVol,
            dropGap: () => v.dropGap[0] + Math.random() * (v.dropGap[1] - v.dropGap[0]),
          };
        },
        build: rainBuild,
      });
    },
  },
  {
    id: 'rain-mid',
    name: '中雨',
    category: 'weather',
    icon: '🌦',
    kind: 'synth',
    variants: [
      { id: 'steady', name: '平稳' },
      { id: 'gust', name: '阵风骤雨' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            steady: { cutoff: 3200, gain: 0.34, wet: 0.18, dropVol: 0.15, dropGap: [300, 700] },
            gust: { cutoff: 3800, gain: 0.4, wet: 0.22, dropVol: 0.18, dropGap: [200, 500] },
          }, variant);
          const sp = 1 + (speed - 1) * 0.3;
          return {
            cutoff: v.cutoff * sp,
            gain: v.gain * (0.9 + (speed - 1) * 0.2),
            wet: v.wet,
            dropVol: v.dropVol,
            dropGap: () => v.dropGap[0] + Math.random() * (v.dropGap[1] - v.dropGap[0]),
          };
        },
        build: rainBuild,
      });
    },
  },
  {
    id: 'rain-heavy',
    name: '大雨',
    category: 'weather',
    icon: '🌧',
    kind: 'synth',
    variants: [
      { id: 'downpour', name: '倾盆' },
      { id: 'storm', name: '暴雨' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            downpour: { cutoff: 3000, gain: 0.5, wet: 0.26, dropVol: 0.18, dropGap: [120, 300] },
            storm: { cutoff: 4200, gain: 0.56, wet: 0.3, dropVol: 0.22, dropGap: [80, 200] },
          }, variant);
          const sp = 1 + (speed - 1) * 0.3;
          return {
            cutoff: v.cutoff * sp,
            gain: v.gain * (0.9 + (speed - 1) * 0.2),
            wet: v.wet,
            dropVol: v.dropVol,
            dropGap: () => v.dropGap[0] + Math.random() * (v.dropGap[1] - v.dropGap[0]),
          };
        },
        build: rainBuild,
      });
    },
  },
  {
    id: 'eaves-drip',
    name: '屋檐滴水',
    category: 'weather',
    icon: '💧',
    kind: 'synth',
    trigger: 'hold',
    variants: [
      { id: 'slow', name: '慢滴' },
      { id: 'fast', name: '连滴' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            slow: { f0: 700, vol: 0.4, gap: [1400, 2200] },
            fast: { f0: 900, vol: 0.35, gap: [350, 700] },
          }, variant);
          return { f0: v.f0, vol: v.vol, gap: () => v.gap[0] + Math.random() * (v.gap[1] - v.gap[0]) };
        },
        build(kit, cfg) {
          const fire = () => drip(kit.ctx, kit.out, { f0: cfg.f0, vol: cfg.vol });
          repeat(kit, fire, cfg.gap);
          return { stop() { /* 定时器随 kit 清理 */ } };
        },
        onTrigger(kit, cfg) { drip(kit.ctx, kit.out, { f0: cfg.f0, vol: cfg.vol }); },
      });
    },
  },
  {
    id: 'thunder',
    name: '雷声',
    category: 'weather',
    icon: '🔊',
    kind: 'synth',
    trigger: 'hold',
    variants: [
      { id: 'distant', name: '远雷' },
      { id: 'near', name: '近雷' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            distant: { dur: 2.5, cutoff: 120, vol: 0.45, crack: 0.05, gap: [6000, 11000] },
            near: { dur: 3.2, cutoff: 220, vol: 0.7, crack: 0.25, gap: [4000, 8000] },
          }, variant);
          return { ...v, gap: () => v.gap[0] + Math.random() * (v.gap[1] - v.gap[0]) };
        },
        build(kit, cfg) {
          const fire = () => rumble(kit.ctx, kit.out, cfg);
          repeat(kit, fire, cfg.gap);
          return { stop() { /* 定时器随 kit 清理 */ } };
        },
        onTrigger(kit, cfg) { rumble(kit.ctx, kit.out, cfg); },
      });
    },
  },
  {
    id: 'thunderstorm',
    name: '雷雨',
    category: 'weather',
    icon: '⚡',
    kind: 'synth',
    variants: [
      { id: 'ordinary', name: '普通雷雨' },
      { id: 'intense', name: '猛烈雷暴' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            ordinary: { gap: [6000, 12000], rain: { cutoff: 3200, gain: 0.36, wet: 0.2, dropVol: 0.15, dropGap: [250, 600] } },
            intense: { gap: [2500, 5000], rain: { cutoff: 4000, gain: 0.5, wet: 0.28, dropVol: 0.2, dropGap: [100, 260] } },
          }, variant);
          return { gap: () => v.gap[0] + Math.random() * (v.gap[1] - v.gap[0]), rain: v.rain };
        },
        build(kit, cfg) {
          const rain = rainBuild(kit, cfg.rain);
          const fire = () => {
            const strength = 0.35 + Math.random() * 0.65;
            kit.env.emit('lightning', { strength });
            const delay = Math.random() * 600; // 先闪后雷，距离感
            later(kit, () => {
              rumble(kit.ctx, kit.out, {
                dur: 2.2 + Math.random(),
                cutoff: 140 + strength * 120,
                vol: 0.4 + strength * 0.35,
                crack: strength > 0.75 ? 0.2 : 0.05,
              });
            }, delay);
          };
          later(kit, fire, 300);
          repeat(kit, fire, cfg.gap);
          return { stop() { rain.stop(); } };
        },
      });
    },
  },
  {
    id: 'wind',
    name: '风',
    category: 'nature',
    icon: '🍃',
    kind: 'synth',
    variants: [
      { id: 'breeze', name: '微风' },
      { id: 'gale', name: '大风' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            breeze: { cutoff: 500, gain: 0.18, lfoA: 0.12, lfoF: 0.07, gust: false, gustGap: [4000, 7000] },
            gale: { cutoff: 700, gain: 0.34, lfoA: 0.2, lfoF: 0.11, gust: true, gustGap: [1800, 3500] },
          }, variant);
          return { ...v, gustGap: () => v.gustGap[0] + Math.random() * (v.gustGap[1] - v.gustGap[0]) };
        },
        build: windBuild,
      });
    },
  },
  {
    id: 'waves',
    name: '海浪',
    category: 'nature',
    icon: '🌊',
    kind: 'synth',
    variants: [
      { id: 'calm', name: '轻浪' },
      { id: 'surf', name: '涌浪' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            calm: { period: 9, gain: 0.22, hiss: 0.06 },
            surf: { period: 6, gain: 0.34, hiss: 0.14 },
          }, variant);
          // 速度越快浪涌越密
          return { period: v.period / speed, gain: v.gain, hiss: v.hiss };
        },
        build: wavesBuild,
      });
    },
  },
  {
    id: 'birds',
    name: '鸟鸣',
    category: 'nature',
    icon: '🐦',
    kind: 'synth',
    variants: [
      { id: 'forest', name: '林间群鸟' },
      { id: 'sparrow', name: '雀鸟独奏' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            forest: { group: [2, 4], base: [2400, 3400], vol: 0.28, gap: [1500, 3500] },
            sparrow: { group: [1, 2], base: [3000, 4200], vol: 0.24, gap: [2500, 5000] },
          }, variant);
          return { ...v, gap: () => v.gap[0] + Math.random() * (v.gap[1] - v.gap[0]) };
        },
        build: birdsBuild,
      });
    },
  },
  {
    id: 'crickets',
    name: '虫鸣',
    category: 'nature',
    icon: '🦗',
    kind: 'synth',
    variants: [
      { id: 'night', name: '静夜虫鸣' },
      { id: 'chorus', name: '齐鸣' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            night: { osc: [4200, 4250], rate: 22, vol: 0.12 },
            chorus: { osc: [4000, 4300, 4550], rate: 30, vol: 0.18 },
          }, variant);
          return { osc: v.osc, rate: v.rate * speed, vol: v.vol };
        },
        build: cricketsBuild,
      });
    },
  },
  {
    id: 'snow-calm',
    name: '雪 / 静风',
    category: 'nature',
    icon: '❄',
    kind: 'synth',
    variants: [
      { id: 'quiet', name: '静谧雪夜' },
      { id: 'breeze', name: '微雪风' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            quiet: { cutoff: 350, gain: 0.08 },
            breeze: { cutoff: 600, gain: 0.14 },
          }, variant);
          return { cutoff: v.cutoff * (1 + (speed - 1) * 0.2), gain: v.gain * (0.9 + (speed - 1) * 0.15) };
        },
        build: snowBuild,
      });
    },
  },
];

export default SYNTH_TOOLS;

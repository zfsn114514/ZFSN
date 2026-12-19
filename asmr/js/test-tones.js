// ZF ASMR · 占位测试音（#1 阶段用 2–3 个程序合成测试音打通音频图与交互）
// 当 #2 的 synth-tools.js 就位后，catalog 会优先使用正式工具，本文件自动退居兜底。

function makeNoiseBuffer(ctx, seconds = 2) {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

function createRainTool(env) {
  const ctx = env.ctx;
  let src = null, filter = null, gain = null, lfo = null, lfoGain = null, lfoTarget = null;
  let playing = false, speed = 1, timer = null;

  const spawn = () => {
    if (src) return;
    src = ctx.createBufferSource();
    src.buffer = makeNoiseBuffer(ctx, 2);
    src.loop = true;
    filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 2200 * speed;
    filter.Q.value = 0.5;
    gain = ctx.createGain();
    gain.gain.value = 0.0001;
    lfo = ctx.createOscillator();
    lfo.frequency.value = 0.35 * speed;
    lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.12;
    lfoTarget = ctx.createGain();
    lfoTarget.gain.value = 0.55;
    lfo.connect(lfoGain);
    lfoGain.connect(lfoTarget.gain);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(env.input);
    lfoTarget.connect(gain.gain);
    try { src.start(); lfo.start(); } catch {}
    gain.gain.cancelScheduledValues(ctx.currentTime);
    gain.gain.setTargetAtTime(0.55, ctx.currentTime, 0.08);
  };
  const teardown = (fade = 0.04) => {
    if (!src) return;
    const s = src, f = filter, g = gain, l = lfo, lg = lfoGain, lt = lfoTarget;
    src = null; filter = null; gain = null; lfo = null; lfoGain = null; lfoTarget = null;
    try { g.gain.cancelScheduledValues(ctx.currentTime); g.gain.setTargetAtTime(0.0001, ctx.currentTime, fade / 3); } catch {}
    const t = setTimeout(() => {
      try { s.stop(); l.stop(); } catch {}
      try { s.disconnect(); f.disconnect(); g.disconnect(); l.disconnect(); lg.disconnect(); lt.disconnect(); } catch {}
    }, Math.ceil(fade * 1000) + 60);
    timer = t;
  };

  return {
    start() {
      playing = true;
      spawn();
    },
    stop() {
      if (!playing) return;
      playing = false;
      teardown();
    },
    setSpeed(mult) {
      speed = Math.min(1.5, Math.max(0.5, mult));
      if (filter) { try { filter.frequency.setTargetAtTime(2200 * speed, ctx.currentTime, 0.05); } catch {} }
      if (lfo) { try { lfo.frequency.setTargetAtTime(0.35 * speed, ctx.currentTime, 0.05); } catch {} }
    },
    dispose() {
      playing = false;
      if (timer) clearTimeout(timer);
      teardown(0.02);
    },
  };
}

function createThunderTool(env) {
  const ctx = env.ctx;
  let playing = false, speed = 1, timer = null;
  let noiseBuf = null;

  const strike = () => {
    if (!playing) return;
    if (!noiseBuf) noiseBuf = makeNoiseBuffer(ctx, 3);
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1500 * speed, ctx.currentTime);
    lp.frequency.exponentialRampToValueAtTime(90, ctx.currentTime + 1.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(1.1, ctx.currentTime + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 2.2);
    src.connect(lp); lp.connect(g); g.connect(env.input);
    src.start();
    src.stop(ctx.currentTime + 2.4);
    env.emit('lightning', { strength: 0.8 });
    schedule();
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    if (!playing) return;
    timer = setTimeout(() => {
      timer = null;
      if (playing) strike();
    }, (3200 + Math.random() * 3600) / speed);
  };

  return {
    start() {
      if (playing) return;
      playing = true;
      env.emit('lightning', { strength: 0.75 });
      schedule();
    },
    stop() {
      playing = false;
      if (timer) { clearTimeout(timer); timer = null; }
    },
    setSpeed(mult) { speed = Math.min(1.5, Math.max(0.5, mult)); },
    dispose() {
      playing = false;
      if (timer) { clearTimeout(timer); timer = null; }
    },
  };
}

export const TEST_TONES = [
  {
    id: 'test-rain',
    name: '小雨（测试）',
    category: 'weather',
    icon: '🌧',
    kind: 'synth',
    create: createRainTool,
  },
  {
    id: 'test-thunder',
    name: '雷声（测试）',
    category: 'weather',
    icon: '⛈',
    kind: 'synth',
    create: createThunderTool,
  },
];
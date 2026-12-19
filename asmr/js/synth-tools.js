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

/* ---------- 扩展环境音构建器（工具库扩充） ---------- */

// 火堆爆裂声：极短带通噪声脉冲
function firePop(ctx, dest, buffer, { vol = 0.16, dur = 0.03, freq = 2600, q = 1.6 } = {}) {
  const t = ctx.currentTime;
  const s = ctx.createBufferSource();
  s.buffer = buffer;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
  s.connect(bp); bp.connect(g); g.connect(dest);
  try { s.start(t); s.stop(t + dur + 0.03); } catch { /* 忽略 */ }
}

// 溪流气泡声：短促上滑正弦
function bubbleBlip(ctx, dest, { f0 = 800, vol = 0.07, dur = 0.07 } = {}) {
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(f0, t);
  osc.frequency.exponentialRampToValueAtTime(f0 * 1.7, t + dur * 0.55);
  osc.frequency.exponentialRampToValueAtTime(f0 * 1.05, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
  osc.connect(g); g.connect(dest);
  osc.start(t); osc.stop(t + dur + 0.03);
}

// 屋顶雨：闷在屋面的低频雨幕 + 拍打屋面的低闷雨点
function roofRainBuild(kit, cfg) {
  const ctx = kit.ctx;
  const src = noiseSource(ctx, whiteNoise(ctx, 2));
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = cfg.cutoff; lp.Q.value = 0.7;
  const lpGain = ctx.createGain(); lpGain.gain.value = cfg.gain;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = cfg.patFreq; bp.Q.value = 0.9;
  const bpGain = ctx.createGain(); bpGain.gain.value = cfg.wet;
  src.connect(lp); lp.connect(lpGain); lpGain.connect(kit.out);
  src.connect(bp); bp.connect(bpGain); bpGain.connect(kit.out);
  src.start();
  const lfoOsc = lfo(ctx, 0.11, cfg.gain * 0.16, lpGain.gain);
  repeat(kit, () => {
    const f0 = cfg.dropF0[0] + Math.random() * (cfg.dropF0[1] - cfg.dropF0[0]);
    dropPing(ctx, kit.out, { f0, vol: cfg.dropVol * (0.6 + Math.random() * 0.6), dur: 0.11 });
  }, cfg.dropGap);
  return {
    stop() { try { src.stop(); } catch { /* 忽略 */ } try { lfoOsc.stop(); } catch { /* 忽略 */ } },
  };
}

// 车窗雨：车内闷响的雨底 + 打在玻璃上的清脆敲点
function carRainBuild(kit, cfg) {
  const ctx = kit.ctx;
  const bed = noiseSource(ctx, brownNoise(ctx, 3));
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = cfg.muffle; lp.Q.value = 0.5;
  const bedGain = ctx.createGain(); bedGain.gain.value = cfg.gain;
  bed.connect(lp); lp.connect(bedGain); bedGain.connect(kit.out);
  bed.start();
  const glassSrc = noiseSource(ctx, whiteNoise(ctx, 2));
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = cfg.glassFreq; bp.Q.value = 1.0;
  const glassGain = ctx.createGain(); glassGain.gain.value = cfg.glass;
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass'; hp.frequency.value = 4800;
  const hissGain = ctx.createGain(); hissGain.gain.value = cfg.hiss;
  glassSrc.connect(bp); bp.connect(glassGain); glassGain.connect(kit.out);
  glassSrc.connect(hp); hp.connect(hissGain); hissGain.connect(kit.out);
  glassSrc.start();
  const lfoOsc = lfo(ctx, 0.16, cfg.glass * 0.22, glassGain.gain);
  repeat(kit, () => {
    const f0 = 2200 + Math.random() * 2200;
    dropPing(ctx, kit.out, { f0, vol: cfg.dropVol * (0.5 + Math.random() * 0.7), dur: 0.055 });
  }, cfg.dropGap);
  return {
    stop() {
      try { bed.stop(); } catch { /* 忽略 */ }
      try { glassSrc.stop(); } catch { /* 忽略 */ }
      try { lfoOsc.stop(); } catch { /* 忽略 */ }
    },
  };
}

// 篝火 / 壁炉：低鸣火焰 + 细碎爆裂与偶发大爆点
function fireBuild(kit, cfg) {
  const ctx = kit.ctx;
  const bed = noiseSource(ctx, brownNoise(ctx, 3));
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = cfg.bedLp; lp.Q.value = 0.6;
  const bedGain = ctx.createGain(); bedGain.gain.value = cfg.bedGain;
  bed.connect(lp); lp.connect(bedGain); bedGain.connect(kit.out);
  bed.start();
  const hissSrc = noiseSource(ctx, whiteNoise(ctx, 2));
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = cfg.hissFreq; bp.Q.value = 0.7;
  const hissGain = ctx.createGain(); hissGain.gain.value = cfg.hiss;
  hissSrc.connect(bp); bp.connect(hissGain); hissGain.connect(kit.out);
  hissSrc.start();
  const lfoOsc = lfo(ctx, 0.23, cfg.bedGain * 0.3, bedGain.gain);
  const popBuf = whiteNoise(ctx, 0.12);
  const popOnce = (vol, dur, freq, q) => firePop(ctx, kit.out, popBuf, { vol, dur, freq, q });
  repeat(kit, () => {
    if (Math.random() < cfg.snapChance) {
      popOnce(cfg.popVol * (1.6 + Math.random() * 0.8), 0.05 + Math.random() * 0.04, 700 + Math.random() * 900, 1.0);
    } else {
      popOnce(cfg.popVol * (0.45 + Math.random() * 0.5), 0.016 + Math.random() * 0.03, 1700 + Math.random() * 2600, 1.7);
    }
    if (Math.random() < 0.35) {
      const delay = 18 + Math.random() * 70;
      later(kit, () => popOnce(cfg.popVol * (0.3 + Math.random() * 0.35), 0.015 + Math.random() * 0.02, 1900 + Math.random() * 2400, 1.9), delay);
    }
  }, cfg.popGap);
  return {
    stop() {
      try { bed.stop(); } catch { /* 忽略 */ }
      try { hissSrc.stop(); } catch { /* 忽略 */ }
      try { lfoOsc.stop(); } catch { /* 忽略 */ }
    },
  };
}

// 溪流：双带通水声 + 随机气泡
function streamBuild(kit, cfg) {
  const ctx = kit.ctx;
  const src = noiseSource(ctx, whiteNoise(ctx, 2));
  const bp1 = ctx.createBiquadFilter();
  bp1.type = 'bandpass'; bp1.frequency.value = cfg.f1; bp1.Q.value = 0.55;
  const g1 = ctx.createGain(); g1.gain.value = cfg.g1;
  const bp2 = ctx.createBiquadFilter();
  bp2.type = 'bandpass'; bp2.frequency.value = cfg.f2; bp2.Q.value = 1.25;
  const g2 = ctx.createGain(); g2.gain.value = cfg.g2;
  src.connect(bp1); bp1.connect(g1); g1.connect(kit.out);
  src.connect(bp2); bp2.connect(g2); g2.connect(kit.out);
  src.start();
  const bed = noiseSource(ctx, brownNoise(ctx, 3));
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = 520; lp.Q.value = 0.5;
  const bedGain = ctx.createGain(); bedGain.gain.value = cfg.bed;
  bed.connect(lp); lp.connect(bedGain); bedGain.connect(kit.out);
  bed.start();
  const lfoA = lfo(ctx, cfg.lfo, cfg.g2 * 0.35, g2.gain);
  const lfoB = lfo(ctx, cfg.lfo * 0.7, cfg.g1 * 0.2, g1.gain);
  repeat(kit, () => {
    const n = 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const f0 = 520 + Math.random() * 900;
      const vol = cfg.bubbleVol * (0.5 + Math.random() * 0.6);
      const dur = 0.05 + Math.random() * 0.06;
      if (i === 0) bubbleBlip(ctx, kit.out, { f0, vol, dur });
      else later(kit, () => bubbleBlip(ctx, kit.out, { f0, vol, dur }), 30 + Math.random() * 90);
    }
  }, cfg.bubbleGap);
  return {
    stop() {
      try { src.stop(); } catch { /* 忽略 */ }
      try { bed.stop(); } catch { /* 忽略 */ }
      try { lfoA.stop(); } catch { /* 忽略 */ }
      try { lfoB.stop(); } catch { /* 忽略 */ }
    },
  };
}

// 瀑布：宽带水幕 + 低频轰鸣
function waterfallBuild(kit, cfg) {
  const ctx = kit.ctx;
  const src = noiseSource(ctx, whiteNoise(ctx, 2));
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = cfg.lp; lp.Q.value = 0.6;
  const lowGain = ctx.createGain(); lowGain.gain.value = cfg.low;
  const mid = ctx.createBiquadFilter();
  mid.type = 'bandpass'; mid.frequency.value = cfg.midFreq; mid.Q.value = 0.45;
  const midGain = ctx.createGain(); midGain.gain.value = cfg.mid;
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass'; hp.frequency.value = cfg.hissFreq;
  const hissGain = ctx.createGain(); hissGain.gain.value = cfg.hiss;
  src.connect(lp); lp.connect(lowGain); lowGain.connect(kit.out);
  src.connect(mid); mid.connect(midGain); midGain.connect(kit.out);
  src.connect(hp); hp.connect(hissGain); hissGain.connect(kit.out);
  src.start();
  const rum = noiseSource(ctx, brownNoise(ctx, 3));
  const rlp = ctx.createBiquadFilter();
  rlp.type = 'lowpass'; rlp.frequency.value = cfg.rumLp; rlp.Q.value = 0.5;
  const rumGain = ctx.createGain(); rumGain.gain.value = cfg.rumGain;
  rum.connect(rlp); rlp.connect(rumGain); rumGain.connect(kit.out);
  rum.start();
  const lfoOsc = lfo(ctx, cfg.lfo, cfg.low * 0.22, lowGain.gain);
  return {
    stop() {
      try { src.stop(); } catch { /* 忽略 */ }
      try { rum.stop(); } catch { /* 忽略 */ }
      try { lfoOsc.stop(); } catch { /* 忽略 */ }
    },
  };
}

// 风铃单音：金属（多分音长余韵）/ 竹（短促三角波 + 轻碰声）
function chimeNote(ctx, dest, { f = 880, vol = 0.1, dur = 1.6, kind = 'metal' } = {}) {
  const t = ctx.currentTime;
  if (kind === 'bamboo') {
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(f, t);
    osc.frequency.exponentialRampToValueAtTime(f * 0.985, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    osc.connect(g); g.connect(dest);
    osc.start(t); osc.stop(t + dur + 0.05);
    const click = ctx.createBufferSource();
    click.buffer = whiteNoise(ctx, 0.04);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = f * 3.2; bp.Q.value = 1.4;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(vol * 0.8, t);
    cg.gain.exponentialRampToValueAtTime(0.0005, t + 0.035);
    click.connect(bp); bp.connect(cg); cg.connect(dest);
    click.start(t); click.stop(t + 0.05);
    return;
  }
  const partials = [
    { mult: 1, amp: 1, decay: dur },
    { mult: 2.01, amp: 0.34, decay: dur * 0.55 },
    { mult: 2.76, amp: 0.16, decay: dur * 0.32 },
  ];
  for (const p of partials) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f * p.mult, t);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol * p.amp, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0004, t + p.decay);
    osc.connect(g); g.connect(dest);
    osc.start(t); osc.stop(t + p.decay + 0.05);
  }
}

// 风铃：随机 1–3 声一组的清脆叮响
function windChimesBuild(kit, cfg) {
  const ctx = kit.ctx;
  const pick = () => cfg.scale[Math.floor(Math.random() * cfg.scale.length)];
  repeat(kit, () => {
    const n = 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const f = pick();
      const vol = cfg.vol * (0.55 + Math.random() * 0.55);
      const dur = cfg.decay[0] + Math.random() * (cfg.decay[1] - cfg.decay[0]);
      const fire = () => chimeNote(ctx, kit.out, { f, vol, dur, kind: cfg.kind });
      if (i === 0) fire();
      else later(kit, fire, 90 + Math.random() * 220);
    }
  }, cfg.burstGap);
  return { stop() { /* 定时器随 kit 清理 */ } };
}

// 蛙鸣：脉冲调幅的带通锯齿波
function frogCroak(ctx, dest, { f0 = 170, vol = 0.14, dur = 0.3, rate = 28 } = {}) {
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(f0, t);
  osc.frequency.linearRampToValueAtTime(f0 * 1.07, t + dur);
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = f0 * 5.4; bp.Q.value = 2.4;
  const g = ctx.createGain();
  const period = 1 / Math.max(8, rate);
  const pulses = Math.max(2, Math.floor(dur / period));
  g.gain.setValueAtTime(0, t);
  for (let i = 0; i < pulses; i++) {
    const ts = t + i * period;
    g.gain.setValueAtTime(vol * (0.5 + 0.5 * (i + 1) / pulses), ts);
    g.gain.linearRampToValueAtTime(0.0006, ts + period * 0.62);
  }
  g.gain.setValueAtTime(0, t + dur);
  osc.connect(bp); bp.connect(g); g.connect(dest);
  osc.start(t); osc.stop(t + dur + 0.05);
}

// 蛙鸣：随机 1–4 只蛙组成的一阵鸣叫
function frogsBuild(kit, cfg) {
  const ctx = kit.ctx;
  repeat(kit, () => {
    const n = cfg.group[0] + Math.floor(Math.random() * (cfg.group[1] - cfg.group[0] + 1));
    for (let i = 0; i < n; i++) {
      const f0 = cfg.f0[0] + Math.random() * (cfg.f0[1] - cfg.f0[0]);
      const vol = cfg.vol * (0.55 + Math.random() * 0.5);
      const dur = cfg.dur[0] + Math.random() * (cfg.dur[1] - cfg.dur[0]);
      const rate = cfg.rate * (0.85 + Math.random() * 0.35);
      const fire = () => frogCroak(ctx, kit.out, { f0, vol, dur, rate });
      if (i === 0) fire();
      else later(kit, fire, 120 + Math.random() * 380);
    }
  }, cfg.gap);
  return { stop() { /* 定时器随 kit 清理 */ } };
}

// 伞上雨：密集敲打紧绷伞面的织物雨幕 + 成串快速雨点
function umbrellaRainBuild(kit, cfg) {
  const ctx = kit.ctx;
  const src = noiseSource(ctx, whiteNoise(ctx, 2));
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = cfg.canopyFreq; bp.Q.value = 0.8;
  const canopy = ctx.createGain(); canopy.gain.value = cfg.canopy;
  src.connect(bp); bp.connect(canopy); canopy.connect(kit.out);
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass'; hp.frequency.value = cfg.hissFreq;
  const hiss = ctx.createGain(); hiss.gain.value = cfg.hiss;
  src.connect(hp); hp.connect(hiss); hiss.connect(kit.out);
  src.start();
  const lfoOsc = lfo(ctx, 0.18, cfg.canopy * 0.2, canopy.gain);
  repeat(kit, () => {
    const n = cfg.burst[0] + Math.floor(Math.random() * (cfg.burst[1] - cfg.burst[0] + 1));
    for (let i = 0; i < n; i++) {
      const f0 = cfg.dropF0[0] + Math.random() * (cfg.dropF0[1] - cfg.dropF0[0]);
      const vol = cfg.dropVol * (0.45 + Math.random() * 0.6);
      const fire = () => dropPing(ctx, kit.out, { f0, vol, dur: cfg.dropDur });
      if (i === 0) fire();
      else later(kit, fire, 14 + Math.random() * 50);
    }
  }, cfg.dropGap);
  return {
    stop() {
      try { src.stop(); } catch { /* 忽略 */ }
      try { lfoOsc.stop(); } catch { /* 忽略 */ }
    },
  };
}

// 雨滴入水：短促上滑的「plop」水滴声 + 小气泡回声
function waterPlop(ctx, dest, { f0 = 420, vol = 0.2, dur = 0.22, bubble = true } = {}) {
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(f0 * 0.55, t);
  osc.frequency.exponentialRampToValueAtTime(f0 * 1.45, t + dur * 0.34);
  osc.frequency.exponentialRampToValueAtTime(f0 * 0.9, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0006, t + dur);
  osc.connect(g); g.connect(dest);
  osc.start(t); osc.stop(t + dur + 0.04);
  if (bubble) {
    const o2 = ctx.createOscillator();
    o2.type = 'sine';
    const t2 = t + dur * 0.28;
    o2.frequency.setValueAtTime(f0 * 1.2, t2);
    o2.frequency.exponentialRampToValueAtTime(f0 * 2.1, t2 + dur * 0.3);
    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0, t2);
    g2.gain.linearRampToValueAtTime(vol * 0.45, t2 + 0.004);
    g2.gain.exponentialRampToValueAtTime(0.0005, t2 + dur * 0.45);
    o2.connect(g2); g2.connect(dest);
    o2.start(t2); o2.stop(t2 + dur * 0.5);
  }
}

// 雨滴入水：极轻水面底噪 + 随机单滴 / 连滴落水声
function rainDropBuild(kit, cfg) {
  const ctx = kit.ctx;
  const bed = noiseSource(ctx, brownNoise(ctx, 3));
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = cfg.bedLp; lp.Q.value = 0.4;
  const bedGain = ctx.createGain(); bedGain.gain.value = cfg.bed;
  bed.connect(lp); lp.connect(bedGain); bedGain.connect(kit.out);
  bed.start();
  const plop = () => {
    const n = Math.random() < cfg.doubleChance ? 2 : 1;
    for (let i = 0; i < n; i++) {
      const f0 = cfg.f0[0] + Math.random() * (cfg.f0[1] - cfg.f0[0]);
      const vol = cfg.vol * (0.55 + Math.random() * 0.55);
      const dur = cfg.dur[0] + Math.random() * (cfg.dur[1] - cfg.dur[0]);
      const fire = () => waterPlop(ctx, kit.out, { f0, vol, dur, bubble: Math.random() < 0.65 });
      if (i === 0) fire();
      else later(kit, fire, 160 + Math.random() * 260);
    }
  };
  repeat(kit, plop, cfg.gap);
  return {
    stop() { try { bed.stop(); } catch { /* 忽略 */ } },
  };
}

// 蝉鸣单声部：高频带通噪声 + 锯齿波脉冲调幅，形成快速颤鸣
function cicadaVoice(ctx, dest, f0, rate, vol) {
  const src = noiseSource(ctx, whiteNoise(ctx, 2));
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = f0; bp.Q.value = 5.5;
  const g = ctx.createGain(); g.gain.value = vol * 0.5;
  src.connect(bp); bp.connect(g); g.connect(dest);
  src.start();
  const pulse = ctx.createOscillator();
  pulse.type = 'sawtooth'; pulse.frequency.value = rate;
  const depth = ctx.createGain(); depth.gain.value = vol * 0.48;
  pulse.connect(depth); depth.connect(g.gain);
  pulse.start();
  return { src, pulse, gain: g };
}

// 蝉鸣：多声部高频颤鸣 + 慢速强弱起伏（summer 盛夏 / dusk 黄昏）
function cicadasBuild(kit, cfg) {
  const ctx = kit.ctx;
  const nodes = [];
  for (const v of cfg.voices) {
    const voice = cicadaVoice(ctx, kit.out, v.f0, v.rate, v.vol);
    const swell = ctx.createOscillator();
    swell.type = 'sine'; swell.frequency.value = v.swellRate;
    const swellDepth = ctx.createGain(); swellDepth.gain.value = v.vol * 0.32;
    swell.connect(swellDepth); swellDepth.connect(voice.gain.gain);
    swell.start();
    nodes.push(voice.src, voice.pulse, swell);
  }
  return {
    stop() { for (const n of nodes) { try { n.stop(); } catch { /* 忽略 */ } } },
  };
}

// 猫呼噜：低通噪声 + 20–30Hz 三角波脉冲调幅 + 呼吸慢起伏
function catPurrBuild(kit, cfg) {
  const ctx = kit.ctx;
  const src = noiseSource(ctx, brownNoise(ctx, 3));
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = cfg.lp; lp.Q.value = 0.7;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = cfg.bodyFreq; bp.Q.value = 0.9;
  const g = ctx.createGain(); g.gain.value = cfg.gain * 0.45;
  src.connect(lp); lp.connect(g);
  lp.connect(bp); bp.connect(g);
  g.connect(kit.out);
  src.start();
  const pulse = ctx.createOscillator();
  pulse.type = 'triangle'; pulse.frequency.value = cfg.rate;
  const pDepth = ctx.createGain(); pDepth.gain.value = cfg.gain * 0.42;
  pulse.connect(pDepth); pDepth.connect(g.gain);
  pulse.start();
  const breath = ctx.createOscillator();
  breath.type = 'sine'; breath.frequency.value = cfg.breathRate;
  const bDepth = ctx.createGain(); bDepth.gain.value = cfg.gain * 0.12;
  breath.connect(bDepth); bDepth.connect(g.gain);
  breath.start();
  const hs = noiseSource(ctx, whiteNoise(ctx, 2));
  const hbp = ctx.createBiquadFilter();
  hbp.type = 'bandpass'; hbp.frequency.value = 900; hbp.Q.value = 0.8;
  const hg = ctx.createGain(); hg.gain.value = cfg.hiss;
  hs.connect(hbp); hbp.connect(hg); hg.connect(kit.out);
  hs.start();
  return {
    stop() { [src, pulse, breath, hs].forEach((n) => { try { n.stop(); } catch { /* 忽略 */ } }); },
  };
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

  /* ── 扩充分类：weather 屋顶雨 / 车窗雨 / 远处闷雷 ── */
  {
    id: 'roof-rain',
    name: '屋顶雨',
    category: 'weather',
    icon: '🏠',
    kind: 'synth',
    variants: [
      { id: 'tile', name: '瓦顶' },
      { id: 'tin', name: '铁皮顶' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            tile: { cutoff: 900, gain: 0.3, wet: 0.22, patFreq: 2400, dropF0: [220, 520], dropVol: 0.14, dropGap: [140, 360] },
            tin: { cutoff: 700, gain: 0.34, wet: 0.3, patFreq: 3200, dropF0: [520, 1500], dropVol: 0.19, dropGap: [70, 200] },
          }, variant);
          const sp = 1 + (speed - 1) * 0.25;
          return {
            cutoff: v.cutoff * sp,
            patFreq: v.patFreq * sp,
            gain: v.gain * (0.9 + (speed - 1) * 0.2),
            wet: v.wet,
            dropF0: v.dropF0,
            dropVol: v.dropVol,
            dropGap: () => v.dropGap[0] + Math.random() * (v.dropGap[1] - v.dropGap[0]),
          };
        },
        build: roofRainBuild,
      });
    },
  },
  {
    id: 'car-rain',
    name: '车窗雨',
    category: 'weather',
    icon: '🚗',
    kind: 'synth',
    variants: [
      { id: 'soft', name: '绵绵雨' },
      { id: 'heavy', name: '暴雨敲窗' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            soft: { muffle: 380, gain: 0.16, glassFreq: 3000, glass: 0.12, hiss: 0.03, dropVol: 0.07, dropGap: [500, 1200] },
            heavy: { muffle: 300, gain: 0.24, glassFreq: 2600, glass: 0.26, hiss: 0.06, dropVol: 0.15, dropGap: [120, 360] },
          }, variant);
          const sp = 1 + (speed - 1) * 0.25;
          return {
            muffle: v.muffle * sp,
            gain: v.gain * (0.9 + (speed - 1) * 0.2),
            glassFreq: v.glassFreq * sp,
            glass: v.glass,
            hiss: v.hiss,
            dropVol: v.dropVol,
            dropGap: () => v.dropGap[0] + Math.random() * (v.dropGap[1] - v.dropGap[0]),
          };
        },
        build: carRainBuild,
      });
    },
  },
  {
    id: 'distant-rumble',
    name: '远处闷雷',
    category: 'weather',
    icon: '🌩',
    kind: 'synth',
    trigger: 'hold',
    variants: [
      { id: 'low', name: '低频闷响' },
      { id: 'roll', name: '滚雷' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            low: { dur: 4.6, cutoff: 70, vol: 0.42, gap: [11000, 19000], roll: false },
            roll: { dur: 6.0, cutoff: 95, vol: 0.52, gap: [8000, 15000], roll: true },
          }, variant);
          return {
            dur: v.dur / (0.85 + (speed - 1) * 0.3),
            cutoff: v.cutoff * (0.9 + (speed - 1) * 0.2),
            vol: v.vol,
            roll: v.roll,
            gap: () => v.gap[0] + Math.random() * (v.gap[1] - v.gap[0]),
            firstDelay: 800,
          };
        },
        build(kit, cfg) {
          const fire = () => {
            const strength = 0.45 + Math.random() * 0.55;
            rumble(kit.ctx, kit.out, { dur: cfg.dur * strength, cutoff: cfg.cutoff, vol: cfg.vol * (0.6 + 0.4 * strength), crack: 0 });
            if (cfg.roll) {
              later(kit, () => rumble(kit.ctx, kit.out, {
                dur: cfg.dur * 0.65, cutoff: cfg.cutoff * 1.3, vol: cfg.vol * 0.62, crack: 0,
              }), 900 + Math.random() * 900);
            }
          };
          later(kit, fire, cfg.firstDelay);
          repeat(kit, fire, cfg.gap);
          return { stop() { /* 定时器随 kit 清理 */ } };
        },
        onTrigger(kit, cfg) {
          rumble(kit.ctx, kit.out, { dur: cfg.dur * 0.8, cutoff: cfg.cutoff, vol: cfg.vol, crack: 0 });
        },
      });
    },
  },

  /* ── 新分类 fire：篝火 / 壁炉 ── */
  {
    id: 'campfire',
    name: '篝火',
    category: 'fire',
    icon: '🔥',
    kind: 'synth',
    variants: [
      { id: 'crackle', name: '噼啪篝火' },
      { id: 'soft', name: '柔和余烬' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            crackle: { bedLp: 420, bedGain: 0.1, hissFreq: 2600, hiss: 0.05, popVol: 0.16, snapChance: 0.12, popGap: [70, 260] },
            soft: { bedLp: 300, bedGain: 0.08, hissFreq: 2200, hiss: 0.03, popVol: 0.09, snapChance: 0.04, popGap: [160, 520] },
          }, variant);
          const sp = 1 + (speed - 1) * 0.25;
          return {
            ...v,
            bedLp: v.bedLp * sp,
            hissFreq: v.hissFreq * sp,
            popVol: v.popVol * (0.9 + (speed - 1) * 0.25),
            popGap: () => v.popGap[0] + Math.random() * (v.popGap[1] - v.popGap[0]),
          };
        },
        build: fireBuild,
      });
    },
  },
  {
    id: 'fireplace',
    name: '壁炉',
    category: 'fire',
    icon: '🪵',
    kind: 'synth',
    variants: [
      { id: 'woodfire', name: '柴火壁炉' },
      { id: 'ember', name: '炉火低鸣' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            woodfire: { bedLp: 360, bedGain: 0.13, hissFreq: 2200, hiss: 0.06, popVol: 0.18, snapChance: 0.15, popGap: [90, 320] },
            ember: { bedLp: 220, bedGain: 0.16, hissFreq: 1600, hiss: 0.025, popVol: 0.1, snapChance: 0.05, popGap: [220, 700] },
          }, variant);
          const sp = 1 + (speed - 1) * 0.25;
          return {
            ...v,
            bedLp: v.bedLp * sp,
            hissFreq: v.hissFreq * sp,
            popVol: v.popVol * (0.9 + (speed - 1) * 0.25),
            popGap: () => v.popGap[0] + Math.random() * (v.popGap[1] - v.popGap[0]),
          };
        },
        build: fireBuild,
      });
    },
  },

  /* ── 新分类 flow：溪流 / 瀑布 ── */
  {
    id: 'stream',
    name: '溪流',
    category: 'flow',
    icon: '🏞',
    kind: 'synth',
    variants: [
      { id: 'brook', name: '浅溪潺潺' },
      { id: 'rocky', name: '石涧流响' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            brook: { f1: 1400, g1: 0.2, f2: 2900, g2: 0.12, bed: 0.05, lfo: 0.35, bubbleVol: 0.06, bubbleGap: [130, 420] },
            rocky: { f1: 900, g1: 0.26, f2: 2000, g2: 0.18, bed: 0.08, lfo: 0.5, bubbleVol: 0.1, bubbleGap: [70, 240] },
          }, variant);
          const sp = 1 + (speed - 1) * 0.3;
          return {
            f1: v.f1 * sp,
            f2: v.f2 * sp,
            g1: v.g1 * (0.9 + (speed - 1) * 0.2),
            g2: v.g2,
            bed: v.bed,
            lfo: v.lfo * sp,
            bubbleVol: v.bubbleVol,
            bubbleGap: () => v.bubbleGap[0] + Math.random() * (v.bubbleGap[1] - v.bubbleGap[0]),
          };
        },
        build: streamBuild,
      });
    },
  },
  {
    id: 'waterfall',
    name: '瀑布',
    category: 'flow',
    icon: '💦',
    kind: 'synth',
    variants: [
      { id: 'distant', name: '远瀑轰鸣' },
      { id: 'curtain', name: '近瀑水帘' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            distant: { lp: 480, low: 0.34, midFreq: 1200, mid: 0.2, hissFreq: 3600, hiss: 0.05, rumLp: 170, rumGain: 0.22, lfo: 0.07 },
            curtain: { lp: 900, low: 0.4, midFreq: 1800, mid: 0.26, hissFreq: 4500, hiss: 0.12, rumLp: 220, rumGain: 0.3, lfo: 0.11 },
          }, variant);
          const sp = 1 + (speed - 1) * 0.25;
          return {
            ...v,
            lp: v.lp * sp,
            midFreq: v.midFreq * sp,
            hissFreq: v.hissFreq * sp,
            low: v.low * (0.9 + (speed - 1) * 0.2),
            lfo: v.lfo * sp,
          };
        },
        build: waterfallBuild,
      });
    },
  },

  /* ── 扩充 nature：风铃 / 蛙鸣 ── */
  {
    id: 'wind-chimes',
    name: '风铃',
    category: 'nature',
    icon: '🎐',
    kind: 'synth',
    variants: [
      { id: 'metal', name: '金属风铃' },
      { id: 'bamboo', name: '竹风铃' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            metal: { kind: 'metal', scale: [784, 880, 1046.5, 1174.66, 1318.5, 1568], vol: 0.1, decay: [1.2, 2.4], burstGap: [900, 2600] },
            bamboo: { kind: 'bamboo', scale: [392, 440, 523.25, 587.33, 659.25], vol: 0.14, decay: [0.22, 0.4], burstGap: [500, 1500] },
          }, variant);
          const sp = 0.9 + (speed - 1) * 0.45;
          return {
            ...v,
            vol: v.vol * (0.85 + (speed - 1) * 0.3),
            decay: [v.decay[0] / sp, v.decay[1] / sp],
            burstGap: () => v.burstGap[0] + Math.random() * (v.burstGap[1] - v.burstGap[0]),
          };
        },
        build: windChimesBuild,
      });
    },
  },
  {
    id: 'frogs',
    name: '蛙鸣',
    category: 'nature',
    icon: '🐸',
    kind: 'synth',
    variants: [
      { id: 'pond', name: '池塘蛙鸣' },
      { id: 'chorus', name: '夜蛙合唱' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            pond: { f0: [150, 230], vol: 0.14, dur: [0.2, 0.38], rate: 26, group: [1, 2], gap: [900, 2600] },
            chorus: { f0: [120, 300], vol: 0.16, dur: [0.22, 0.42], rate: 30, group: [2, 4], gap: [450, 1300] },
          }, variant);
          return {
            ...v,
            rate: v.rate * (0.85 + (speed - 1) * 0.4),
            vol: v.vol * (0.9 + (speed - 1) * 0.25),
            gap: () => v.gap[0] + Math.random() * (v.gap[1] - v.gap[0]),
          };
        },
        build: frogsBuild,
      });
    },
  },

  /* ── 再次扩充：weather 伞上雨 / 雨滴入水，nature 蝉鸣 / 猫呼噜 ── */
  {
    id: 'umbrella-rain',
    name: '伞上雨',
    category: 'weather',
    icon: '☔',
    kind: 'synth',
    variants: [
      { id: 'canopy', name: '伞面细雨' },
      { id: 'downpour', name: '伞面暴雨' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            canopy: { canopyFreq: 3200, canopy: 0.26, hissFreq: 5200, hiss: 0.05, dropF0: [1200, 2800], dropVol: 0.12, dropDur: 0.045, burst: [1, 2], dropGap: [45, 120] },
            downpour: { canopyFreq: 2600, canopy: 0.36, hissFreq: 4600, hiss: 0.09, dropF0: [900, 2200], dropVol: 0.2, dropDur: 0.05, burst: [2, 4], dropGap: [22, 60] },
          }, variant);
          const sp = 1 + (speed - 1) * 0.25;
          return {
            canopyFreq: v.canopyFreq * sp,
            canopy: v.canopy * (0.9 + (speed - 1) * 0.2),
            hissFreq: v.hissFreq * sp,
            hiss: v.hiss,
            dropF0: v.dropF0,
            dropVol: v.dropVol,
            dropDur: v.dropDur,
            burst: v.burst,
            dropGap: () => v.dropGap[0] + Math.random() * (v.dropGap[1] - v.dropGap[0]),
          };
        },
        build: umbrellaRainBuild,
      });
    },
  },
  {
    id: 'rain-drop',
    name: '雨滴入水',
    category: 'weather',
    icon: '💧',
    kind: 'synth',
    trigger: 'hold',
    variants: [
      { id: 'plink', name: '清亮水滴' },
      { id: 'pond', name: '小池涟漪' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            plink: { f0: [520, 1100], vol: 0.24, dur: [0.18, 0.3], gap: [420, 1100], doubleChance: 0.3, bed: 0.02, bedLp: 280 },
            pond: { f0: [300, 700], vol: 0.28, dur: [0.24, 0.42], gap: [220, 640], doubleChance: 0.55, bed: 0.035, bedLp: 220 },
          }, variant);
          const sp = 1 + (speed - 1) * 0.25;
          return {
            ...v,
            f0: [v.f0[0] * sp, v.f0[1] * sp],
            vol: v.vol * (0.9 + (speed - 1) * 0.2),
            gap: () => v.gap[0] + Math.random() * (v.gap[1] - v.gap[0]),
          };
        },
        build: rainDropBuild,
        onTrigger(kit, cfg) {
          const f0 = cfg.f0[0] + Math.random() * (cfg.f0[1] - cfg.f0[0]);
          const dur = cfg.dur[0] + Math.random() * (cfg.dur[1] - cfg.dur[0]);
          waterPlop(kit.ctx, kit.out, { f0, vol: cfg.vol, dur, bubble: true });
        },
      });
    },
  },
  {
    id: 'cicadas',
    name: '蝉鸣',
    category: 'nature',
    icon: '🌳',
    kind: 'synth',
    variants: [
      { id: 'summer', name: '盛夏蝉鸣' },
      { id: 'dusk', name: '黄昏蝉歇' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            summer: {
              voices: [
                { f0: 5200, rate: 56, vol: 0.11, swellRate: 0.17 },
                { f0: 6100, rate: 74, vol: 0.07, swellRate: 0.23 },
                { f0: 4600, rate: 48, vol: 0.06, swellRate: 0.11 },
              ],
            },
            dusk: {
              voices: [
                { f0: 4800, rate: 44, vol: 0.08, swellRate: 0.13 },
                { f0: 5600, rate: 58, vol: 0.05, swellRate: 0.19 },
              ],
            },
          }, variant);
          const sp = 0.85 + (speed - 1) * 0.35;
          const fSp = 0.95 + (speed - 1) * 0.1;
          return {
            voices: v.voices.map((x) => ({
              f0: x.f0 * fSp,
              rate: x.rate * sp,
              vol: x.vol * (0.9 + (speed - 1) * 0.25),
              swellRate: x.swellRate * (0.8 + (speed - 1) * 0.3),
            })),
          };
        },
        build: cicadasBuild,
      });
    },
  },
  {
    id: 'cat-purr',
    name: '猫呼噜',
    category: 'nature',
    icon: '🐱',
    kind: 'synth',
    variants: [
      { id: 'soft', name: '轻柔呼噜' },
      { id: 'deep', name: '深沉呼噜' },
    ],
    create(env) {
      return createAmbient(env, {
        params(variant, speed) {
          const v = pickVariant({
            soft: { lp: 260, bodyFreq: 140, gain: 0.5, rate: 26, breathRate: 0.42, hiss: 0.018 },
            deep: { lp: 190, bodyFreq: 105, gain: 0.62, rate: 21, breathRate: 0.3, hiss: 0.012 },
          }, variant);
          const sp = 0.85 + (speed - 1) * 0.35;
          return {
            ...v,
            lp: v.lp * (0.9 + (speed - 1) * 0.2),
            bodyFreq: v.bodyFreq * (0.92 + (speed - 1) * 0.16),
            gain: v.gain * (0.9 + (speed - 1) * 0.2),
            rate: v.rate * sp,
            breathRate: v.breathRate * (0.8 + (speed - 1) * 0.3),
          };
        },
        build: catPurrBuild,
      });
    },
  },
];

export default SYNTH_TOOLS;

// ZF ASMR · 声景可视化（沉浸式 Canvas 叠加层）
// 雨丝 / 雪花 / 浮尘 / 云雾 / 水面涟漪随总输出电平与声像律动；
// 仅在开启且页面可见时运行：桌面目标 60fps，手机端自动降粒子与 DPR / 30fps，减少动态只保留光晕。

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const MAX_PARTS = 96;

/** 根据场景天气决定粒子形态：rain / snow / dust */
export function particleModeForWeather(weather) {
  const w = String(weather || '');
  if (/thunder|heavy-rain|moderate-rain|light-rain|rain/.test(w)) return 'rain';
  if (/snow/.test(w)) return 'snow';
  return 'dust';
}

/** 由已放置 / 手持工具链计算左右声像能量（0..1 左右占比 + 总强度） */
export function computePanEnergy(placed, held) {
  let l = 0, r = 0, total = 0;
  const add = (chain, on) => {
    if (!chain || !on) return;
    const vol = Math.max(0, Number(chain.volume) || 0);
    if (vol <= 0) return;
    const pan = clamp(Number(chain.pan) || 0, -1, 1);
    const a = ((pan + 1) * Math.PI) / 4;
    l += vol * Math.cos(a);
    r += vol * Math.sin(a);
    total += vol;
  };
  for (const item of placed || []) add(item?.chain, item?.on);
  if (held?.using) add(held.chain, true);
  const sum = l + r;
  return {
    left: sum > 0.0001 ? l / sum : 0.5,
    right: sum > 0.0001 ? r / sum : 0.5,
    total: clamp(total, 0, 3),
  };
}

export function createVisualizer(opts = {}) {
  const { canvas, engine, api } = opts;
  if (!canvas) {
    return { setEnabled() {}, setWeather() {}, resize() {}, destroy() {}, enabled: false };
  }
  const ctx = canvas.getContext('2d');
  const doc = opts.document || document;
  const win = opts.window || window;
  const earLeft = doc.getElementById('ear-left');
  const earRight = doc.getElementById('ear-right');
  const headset = doc.getElementById('headset');
  const reduceMotion = typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const parts = [];
  for (let i = 0; i < MAX_PARTS; i++) {
    parts.push({
      x: Math.random(), y: Math.random(), sp: 0.55 + Math.random() * 0.95,
      len: 0.45 + Math.random() * 0.75, a: 0.3 + Math.random() * 0.7,
      ph: Math.random() * 6.28, drift: (Math.random() - 0.5) * 2,
    });
  }
  const ripples = [
    { x: 0.22, y: 0.86, r: 0.04, sp: 0.11, ph: 0.1 },
    { x: 0.68, y: 0.9, r: 0.05, sp: 0.09, ph: 0.45 },
    { x: 0.46, y: 0.94, r: 0.035, sp: 0.13, ph: 0.7 },
    { x: 0.84, y: 0.82, r: 0.03, sp: 0.12, ph: 0.3 },
    { x: 0.1, y: 0.74, r: 0.028, sp: 0.1, ph: 0.6 },
  ];
  const state = {
    enabled: false,
    weather: 'sunny',
    mode: 'dust',
    raf: 0,
    lastDraw: 0,
    w: 0,
    h: 0,
    dpr: 1,
    smoothed: 0,
    flash: 0,
    pan: { left: 0.5, right: 0.5, total: 0 },
    destroyed: false,
    visible: true,
    mobile: false,
    accentRgb: '255, 59, 92',
    accent2Rgb: '160, 120, 255',
    accentTick: 0,
  };

  function ensureEarPan(el) {
    if (!el || el.querySelector('.ear-pad__pan')) return;
    const bar = doc.createElement('span');
    bar.className = 'ear-pad__pan';
    bar.setAttribute('aria-hidden', 'true');
    const fill = doc.createElement('i');
    bar.appendChild(fill);
    el.appendChild(bar);
  }
  ensureEarPan(earLeft);
  ensureEarPan(earRight);

  function refreshAccent() {
    try {
      const cs = win.getComputedStyle(doc.documentElement);
      const rgb = cs.getPropertyValue('--accent-rgb').trim();
      if (rgb) state.accentRgb = rgb;
      const a2 = cs.getPropertyValue('--accent-2').trim();
      if (a2 && a2.startsWith('#')) {
        const h = a2.slice(1);
        const f = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
        state.accent2Rgb = [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16)).join(', ');
      }
    } catch { /* fallback */ }
  }

  function resize() {
    const rect = typeof canvas.getBoundingClientRect === 'function' ? canvas.getBoundingClientRect() : null;
    const cssW = Math.max(1, Math.round((rect && rect.width) || canvas.clientWidth || win.innerWidth || 1));
    const cssH = Math.max(1, Math.round((rect && rect.height) || canvas.clientHeight || win.innerHeight || 1));
    state.mobile = Math.min(cssW, cssH) < 620 || cssW < 760;
    const cap = state.mobile ? 1.15 : 1.5;
    const dpr = Math.min(cap, Math.max(1, Number(win.devicePixelRatio) || 1));
    state.w = cssW; state.h = cssH; state.dpr = dpr;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    try { ctx.setTransform(dpr, 0, 0, dpr, 0, 0); } catch {}
    refreshAccent();
  }

  function setWeather(weather) {
    state.weather = String(weather || 'sunny');
    state.mode = particleModeForWeather(state.weather);
    state.flash = 0.5;
  }

  function applyCssVars(level, breath) {
    const left = clamp(state.pan.left * 2 * clamp(state.pan.total * 0.6, 0.15, 1) * (0.55 + level * 0.9), 0, 1);
    const right = clamp(state.pan.right * 2 * clamp(state.pan.total * 0.6, 0.15, 1) * (0.55 + level * 0.9), 0, 1);
    if (headset) {
      headset.style.setProperty('--viz-level', level.toFixed(3));
      headset.style.setProperty('--viz-breath', breath.toFixed(3));
      headset.style.setProperty('--viz-left', left.toFixed(3));
      headset.style.setProperty('--viz-right', right.toFixed(3));
    }
    if (earLeft) {
      earLeft.style.setProperty('--pan-lvl', left.toFixed(3));
      earLeft.classList.toggle('is-panning', left > 0.08);
    }
    if (earRight) {
      earRight.style.setProperty('--pan-lvl', right.toFixed(3));
      earRight.classList.toggle('is-panning', right > 0.08);
    }
  }

  function drawClouds(w, h, level, breath, t) {
    const clouds = [
      { x: 0.18, y: 0.2, rx: 0.34, ry: 0.13, sp: 0.011, a: 0.08 },
      { x: 0.74, y: 0.14, rx: 0.3, ry: 0.11, sp: 0.008, a: 0.07 },
      { x: 0.48, y: 0.34, rx: 0.42, ry: 0.14, sp: 0.006, a: 0.055 },
    ];
    const snow = state.mode === 'snow';
    ctx.save();
    for (const c of clouds) {
      const x = ((c.x + t * c.sp) % 1.35 - 0.12) * w;
      const y = (c.y + Math.sin(t * 0.17 + c.sp * 50) * 0.012) * h;
      const g = ctx.createRadialGradient(x, y, 1, x, y, Math.max(c.rx * w, c.ry * h));
      const alpha = c.a * (0.7 + level * 0.55 + breath * 0.12);
      const rgb = snow ? '210, 230, 255' : state.mode === 'rain' ? '150, 175, 210' : '255, 220, 200';
      g.addColorStop(0, `rgba(${rgb}, ${alpha.toFixed(3)})`);
      g.addColorStop(0.55, `rgba(${rgb}, ${(alpha * 0.42).toFixed(3)})`);
      g.addColorStop(1, `rgba(${rgb}, 0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(x, y, c.rx * w, c.ry * h, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawHalo(w, h, level, breath, t) {
    const cx = w * 0.5, cy = h * 0.47;
    const baseR = Math.min(w, h) * 0.235;
    const r = baseR * (0.94 + level * 0.22 + breath * 0.05);
    const A = state.accentRgb, B = state.accent2Rgb;
    const g = ctx.createRadialGradient(cx, cy, baseR * 0.1, cx, cy, r * 1.42);
    const a1 = 0.045 + level * 0.21 + breath * 0.025;
    g.addColorStop(0, `rgba(${A}, ${a1.toFixed(3)})`);
    g.addColorStop(0.5, `rgba(${B}, ${(a1 * 0.34).toFixed(3)})`);
    g.addColorStop(1, `rgba(${A}, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 1.42, 0, Math.PI * 2);
    ctx.fill();
    // 呼吸外环 + 总电平细环
    ctx.save();
    ctx.strokeStyle = `rgba(${A}, ${(0.05 + level * 0.26).toFixed(3)})`;
    ctx.lineWidth = 1 + level * 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, r * (0.9 + breath * 0.06), -Math.PI * 0.86, Math.PI * 0.86);
    ctx.stroke();
    ctx.strokeStyle = `rgba(${A}, ${(0.03 + level * 0.16).toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 1.14, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    // 左右声像弧：左 accent、右 accent2，强度由各侧声像能量决定
    const lvL = parseFloat(earLeft?.style.getPropertyValue('--pan-lvl') || '0') || 0;
    const lvR = parseFloat(earRight?.style.getPropertyValue('--pan-lvl') || '0') || 0;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = `rgba(${A}, ${(0.14 + lvL * 0.65).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 1.08, Math.PI * 0.72, Math.PI * 0.72 + Math.PI * 0.22 * (0.35 + lvL));
    ctx.stroke();
    ctx.strokeStyle = `rgba(${B}, ${(0.14 + lvR * 0.65).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 1.08, Math.PI * 0.06, Math.PI * 0.06 + Math.PI * 0.22 * (0.35 + lvR));
    ctx.stroke();
    ctx.restore();
    void t;
  }

  function drawRipples(w, h, level, breath, t) {
    if (reduceMotion) return;
    ctx.save();
    const A = state.accentRgb;
    for (const rp of ripples) {
      const cyc = ((t * rp.sp + rp.ph) % 1);
      const rad = (0.018 + cyc * 0.085) * w;
      const alpha = (1 - cyc) * (0.06 + level * 0.26 + breath * 0.03);
      if (alpha <= 0.004) continue;
      ctx.strokeStyle = `rgba(${A}, ${alpha.toFixed(3)})`;
      ctx.lineWidth = 1 + (1 - cyc) * 1.2;
      ctx.beginPath();
      ctx.ellipse(rp.x * w, rp.y * h, rad, rad * 0.28, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawParticles(w, h, level, breath, dt, t) {
    if (reduceMotion) return; // 减少动态：只保留呼吸光晕
    const mode = state.mode;
    const scale = state.mobile ? 0.42 : 1;
    if (mode === 'rain') {
      const count = Math.round((64 + Math.round(level * 24)) * scale);
      ctx.save();
      ctx.lineCap = 'round';
      for (let i = 0; i < count; i++) {
        const p = parts[i];
        p.y += dt * (0.42 + p.sp * 0.7) * (0.82 + level * 1.65);
        p.x += dt * (0.05 + p.drift * 0.02) * (0.7 + p.sp * 0.4);
        if (p.y > 1.06) { p.y = -0.06 - Math.random() * 0.08; p.x = Math.random() * 1.05; }
        if (p.x > 1.06) p.x -= 1.1;
        if (p.x < -0.04) p.x += 1.1;
        const len = (11 + p.len * 20) * (0.8 + level * 0.8) * (state.mobile ? 0.8 : 1);
        const x = p.x * w, y = p.y * h;
        ctx.strokeStyle = `rgba(195, 224, 255, ${(0.04 + p.a * (0.065 + level * 0.25)).toFixed(3)})`;
        ctx.lineWidth = p.len > 0.85 ? 1.6 : 1;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - len * 0.24, y + len);
        ctx.stroke();
      }
      ctx.restore();
      drawRipples(w, h, level, breath, t);
    } else if (mode === 'snow') {
      const count = Math.round(46 * scale);
      ctx.save();
      for (let i = 0; i < count; i++) {
        const p = parts[i];
        p.y += dt * (0.04 + p.sp * 0.058) * (0.8 + level * 0.5);
        p.x += Math.sin(t * 0.6 + p.ph) * dt * 0.014 + p.drift * dt * 0.004;
        if (p.y > 1.04) { p.y = -0.04; p.x = Math.random(); }
        if (p.x < -0.03) p.x = 1.03; else if (p.x > 1.03) p.x = -0.03;
        const rad = 0.9 + p.len * 1.9;
        ctx.fillStyle = `rgba(232, 242, 255, ${(0.07 + p.a * (0.11 + level * 0.26 + breath * 0.03)).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x * w, p.y * h, rad, 0, Math.PI * 2);
        ctx.fill();
        if (!state.mobile && p.len > 1.0) {
          ctx.fillStyle = `rgba(255, 255, 255, ${(0.035 + level * 0.08).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(p.x * w, p.y * h, rad * 2.6, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    } else {
      const count = Math.round(34 * scale);
      const A = state.accentRgb;
      ctx.save();
      for (let i = 0; i < count; i++) {
        const p = parts[i];
        p.y -= dt * (0.014 + p.sp * 0.022) * (0.7 + level * 1.15);
        p.x += Math.sin(t * 0.35 + p.ph) * dt * 0.012 + p.drift * dt * 0.003;
        if (p.y < -0.04) { p.y = 1.04; p.x = Math.random(); }
        if (p.x < -0.03) p.x = 1.03; else if (p.x > 1.03) p.x = -0.03;
        const a = 0.035 + p.a * (0.05 + level * 0.2 + breath * 0.03);
        ctx.fillStyle = `rgba(${A}, ${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x * w, p.y * h, 1.1 + p.len * 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  let lastT = 0;
  function frame(now) {
    if (!state.enabled || state.destroyed) return;
    state.raf = win.requestAnimationFrame(frame);
    if (!state.visible) return;
    const frameMs = state.mobile ? 32 : 16; // 桌面 60fps / 手机 30fps
    if (now - state.lastDraw < frameMs - 1) return;
    const dt = lastT ? clamp((now - lastT) / 1000, 0.001, 0.08) : 0.016;
    lastT = now;
    state.lastDraw = now;
    const t = now / 1000;

    // 读取电平并平滑（避免每帧抖动）
    let raw = 0;
    try { raw = engine?.getLevel ? engine.getLevel() : 0; } catch { raw = 0; }
    const target = clamp(raw * 3.6, 0, 1);
    if (target - state.smoothed > 0.3) state.flash = Math.max(state.flash, 0.55);
    state.flash *= 0.9;
    state.smoothed += (target - state.smoothed) * (target > state.smoothed ? 0.35 : 0.09);
    const level = state.smoothed;
    const breath = 0.5 + 0.5 * Math.sin(t * 1.15);

    if ((state.accentTick++ % 45) === 0) refreshAccent();

    const st = api?.state || {};
    state.pan = computePanEnergy(st.placed, st.held);
    applyCssVars(level, breath);

    const w = state.w, h = state.h;
    ctx.clearRect(0, 0, w, h);
    drawClouds(w, h, level, breath, t);
    drawHalo(w, h, level, breath, t);
    drawParticles(w, h, level, breath, dt, t);
    // 瞬间灯光/闪电氛围叠层
    if (state.flash > 0.01) {
      ctx.fillStyle = `rgba(220, 232, 255, ${(state.flash * 0.08).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }
  }

  function start() {
    if (state.enabled && state.raf) return;
    state.enabled = true;
    state.lastDraw = 0; lastT = 0;
    canvas.hidden = false;
    doc.body.classList.add('viz-on');
    resize();
    state.raf = win.requestAnimationFrame(frame);
  }

  function stop() {
    state.enabled = false;
    if (state.raf) { try { win.cancelAnimationFrame(state.raf); } catch {} state.raf = 0; }
    canvas.hidden = true;
    doc.body.classList.remove('viz-on');
    try { ctx.clearRect(0, 0, state.w || 0, state.h || 0); } catch {}
    applyCssVars(0, 0);
    if (headset) { headset.style.setProperty('--viz-level', '0'); headset.style.setProperty('--viz-breath', '0'); }
  }

  function setEnabled(on) {
    if (on) start(); else stop();
    return state.enabled;
  }

  const onVisibility = () => {
    state.visible = !doc.hidden;
    if (state.visible && state.enabled) { lastT = 0; resize(); }
  };
  const onResize = () => { if (state.enabled) resize(); };
  doc.addEventListener('visibilitychange', onVisibility);
  win.addEventListener('resize', onResize, { passive: true });

  return {
    get enabled() { return state.enabled; },
    get mode() { return state.mode; },
    setEnabled,
    setWeather,
    resize,
    destroy() {
      state.destroyed = true;
      stop();
      doc.removeEventListener('visibilitychange', onVisibility);
      win.removeEventListener('resize', onResize);
    },
  };
}
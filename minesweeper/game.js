/* =========================================================
   扫雷 · 矩阵 — ZFSN GAME LAB
   一个不依赖任何库的沉浸式扫雷：四种难度 / 首点安全 /
   和弦展开 / 连击 / 粒子 / WebAudio 合成音效 / 本地纪录。
   ========================================================= */
(function () {
  "use strict";

  /* =======================================================
     1. 常量与工具
     ======================================================= */
  const PRESETS = {
    beginner: { rows: 9, cols: 9, mines: 10, label: "初级" },
    intermediate: { rows: 16, cols: 16, mines: 40, label: "中级" },
    expert: { rows: 16, cols: 30, mines: 99, label: "高级" },
  };

  const GRADE_T = {
    beginner: [2.6, 1.8, 1.1],
    intermediate: [2.7, 1.9, 1.2],
    expert: [2.9, 2.0, 1.25],
    custom: [2.5, 1.7, 1.0],
  };

  const STORE = {
    best: "ms.best.v1",
    custom: "ms.custom.v1",
    diff: "ms.diff",
    muted: "ms.muted",
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  const intOr = (v, fallback) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : fallback;
  };
  const pad = (n, len) => String(Math.abs(n)).padStart(len, "0");

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const v = JSON.parse(raw);
      return v == null ? fallback : v;
    } catch {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* 隐私模式下静默失败 */
    }
  }

  function readStr(key, fallback) {
    try {
      return localStorage.getItem(key) || fallback;
    } catch {
      return fallback;
    }
  }

  function writeStr(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
  }

  function formatClock(ms) {
    const safe = Math.max(0, ms);
    const tenths = Math.floor(safe / 100);
    const t = tenths % 10;
    const s = Math.floor(tenths / 10) % 60;
    const m = Math.floor(tenths / 600);
    return `${pad(m, 2)}:${pad(s, 2)}.${t}`;
  }

  function colName(col) {
    let c = col + 1;
    let s = "";
    while (c > 0) {
      c -= 1;
      s = String.fromCharCode(65 + (c % 26)) + s;
      c = Math.floor(c / 26);
    }
    return s;
  }

  function coordLabel(i) {
    if (i == null || i < 0) return "—";
    return `${colName(i % state.cols)}${Math.floor(i / state.cols) + 1}`;
  }

  function reduceMotion() {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  let lowFx = false;

  function enableLowFx() {
    if (lowFx) return;
    lowFx = true;
    document.documentElement.classList.add("low-fx");
    if (bg.raf) cancelAnimationFrame(bg.raf);
    bg.raf = 0;
    bg.stars = [];
    if (dom.bgCanvas) dom.bgCanvas.style.display = "none";
  }

  function vibrate(ms) {
    try {
      navigator.vibrate?.(ms);
    } catch {
      /* ignore */
    }
  }

  /* =======================================================
     2. DOM
     ======================================================= */
  const dom = {
    app: $("#app"),
    stage: $("#stage"),
    panel: $("#panel"),
    board: $("#board"),
    boardShell: $("#boardShell"),
    boardFrame: $("#boardFrame"),
    comboLayer: $("#comboLayer"),
    scrollHint: $("#scrollHint"),
    mineCounter: $("#mineCounter"),
    timer: $("#timer"),
    bestTime: $("#bestTime"),
    statusChip: $("#statusChip"),
    statusText: $("#statusText"),
    comboPill: $("#comboPill"),
    comboValue: $("#comboValue"),
    progressBar: $("#progressBar"),
    progressText: $("#progressText"),
    restartBtn: $("#restartBtn"),
    diffTabs: $("#diffTabs"),
    diffGlider: $("#diffGlider"),
    customDiffLabel: $("#customDiffLabel"),
    flagToggle: $("#flagToggle"),
    soundToggle: $("#soundToggle"),
    helpBtn: $("#helpBtn"),
    result: $("#result"),
    resultTitle: $("#resultTitle"),
    resultSub: $("#resultSub"),
    resultStats: $("#resultStats"),
    resultGrade: $("#resultGrade"),
    recordRibbon: $("#recordRibbon"),
    againBtn: $("#againBtn"),
    diffBtn: $("#diffBtn"),
    customModal: $("#customModal"),
    customRows: $("#customRows"),
    customCols: $("#customCols"),
    customMines: $("#customMines"),
    customMineHint: $("#customMineHint"),
    customDensity: $("#customDensity"),
    customDensityBar: $("#customDensityBar"),
    customError: $("#customError"),
    customApply: $("#customApply"),
    helpModal: $("#helpModal"),
    pkBtn: $("#pkBtn"),
    msPkPanel: $("#msPkPanel"),
    msPkStatus: $("#msPkStatus"),
    msPkVs: $("#msPkVs"),
    msPkMe: $("#msPkMe"),
    msPkMeScore: $("#msPkMeScore"),
    msPkOp: $("#msPkOp"),
    msPkOpScore: $("#msPkOpScore"),
    msPkLogin: $("#msPkLogin"),
    msPkStart: $("#msPkStart"),
    msPkCancel: $("#msPkCancel"),
    resultSaveRow: $("#resultSaveRow"),
    msPublic: $("#msPublic"),
    msSaveBtn: $("#msSaveBtn"),
    msSaveState: $("#msSaveState"),
    flash: $("#flash"),
    live: $("#liveRegion"),
    bgCanvas: $("#bg-canvas"),
    fxCanvas: $("#fx-canvas"),
  };

  /* =======================================================
     3. 状态
     ======================================================= */
  const state = {
    diff: "beginner",
    rows: 9,
    cols: 9,
    mines: 10,
    custom: { rows: 12, cols: 12, mines: 24 },
    cells: [],
    cellSize: 38,
    started: false,
    ended: false,
    won: false,
    startedAt: 0,
    elapsedMs: 0,
    timerId: 0,
    revealed: 0,
    flags: 0,
    wrongFlags: 0,
    safeTotal: 81,
    threeBV: 0,
    combo: 0,
    maxCombo: 0,
    lastSafeAt: 0,
    comboHideTimer: 0,
    flagMode: false,
    cursor: -1,
    keyboardMode: false,
    lastTap: null,
    lastPointerType: "mouse",
    muted: false,
    hitIndex: -1,
    resultTimer: 0,
    resultHideTimer: 0,
    bootTimer: 0,
    shakeTimer: 0,
    pkBoard: null,
  };

  const pk = {
    active: false, pending: false, submitted: false, begun: false,
    ws: null, matchId: "", opponent: null, user: null, loggedIn: false,
  };

  /* =======================================================
     4. 音效引擎（WebAudio 合成，无外部资源）
     ======================================================= */
  const Sound = (function () {
    let ctx = null;
    let master = null;

    function ensure() {
      if (state.muted) return null;
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        try {
          ctx = new AC();
          master = ctx.createGain();
          master.gain.value = 0.5;
          master.connect(ctx.destination);
        } catch {
          ctx = null;
          return null;
        }
      }
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      return ctx;
    }

    function audible() {
      return !state.muted;
    }

    function tone(opts) {
      if (!audible()) return;
      const c = ensure();
      if (!c) return;
      const {
        freq = 440,
        to = 0,
        type = "sine",
        gain = 0.08,
        dur = 0.12,
        delay = 0,
        attack = 0.006,
      } = opts || {};
      const t0 = c.currentTime + delay;
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(20, freq), t0);
      if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g);
      g.connect(master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.04);
    }

    function noise(opts) {
      if (!audible()) return;
      const c = ensure();
      if (!c) return;
      const { dur = 0.2, gain = 0.08, from = 1800, to = 200, delay = 0, type = "lowpass" } = opts || {};
      const t0 = c.currentTime + delay;
      const length = Math.max(1, Math.floor(c.sampleRate * dur));
      const buffer = c.createBuffer(1, length, c.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1;
      const src = c.createBufferSource();
      src.buffer = buffer;
      const filter = c.createBiquadFilter();
      filter.type = type;
      filter.frequency.setValueAtTime(from, t0);
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, to), t0 + dur);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(filter);
      filter.connect(g);
      g.connect(master);
      src.start(t0);
      src.stop(t0 + dur + 0.03);
    }

    return {
      unlock: ensure,
      isMuted: () => state.muted,
      click() {
        tone({ freq: 660, to: 460, type: "triangle", gain: 0.035, dur: 0.05 });
        noise({ dur: 0.03, gain: 0.018, from: 5200, to: 1800, type: "highpass" });
      },
      flag() {
        tone({ freq: 760, type: "sine", gain: 0.045, dur: 0.06 });
        tone({ freq: 1020, type: "sine", gain: 0.035, dur: 0.09, delay: 0.04 });
        noise({ dur: 0.03, gain: 0.012, from: 4200, to: 900 });
      },
      reveal(count) {
        const notes = count > 18 ? [392, 523, 659, 880] : count > 6 ? [440, 587, 784] : [520, 660];
        notes.forEach((f, i) => {
          tone({ freq: f, type: "triangle", gain: 0.032, dur: 0.1, delay: i * 0.035 });
        });
        if (count > 14) {
          noise({ dur: 0.32, gain: 0.024, from: 600, to: 3200, type: "bandpass" });
        }
      },
      chord() {
        [660, 880, 1174].forEach((f, i) => {
          tone({ freq: f, type: "sine", gain: 0.035, dur: 0.12, delay: i * 0.03 });
        });
      },
      combo(n) {
        const f = 520 + Math.min(n, 14) * 42;
        tone({ freq: f, type: "triangle", gain: 0.03, dur: 0.08 });
        tone({ freq: f * 1.5, type: "sine", gain: 0.02, dur: 0.1, delay: 0.045 });
      },
      deny() {
        tone({ freq: 180, to: 120, type: "sawtooth", gain: 0.045, dur: 0.16 });
      },
      explode() {
        noise({ dur: 1.05, gain: 0.34, from: 2600, to: 55 });
        tone({ freq: 120, to: 32, type: "sine", gain: 0.2, dur: 0.9 });
        tone({ freq: 70, to: 28, type: "triangle", gain: 0.14, dur: 1.1, delay: 0.02 });
        noise({ dur: 0.16, gain: 0.2, from: 9000, to: 2000, type: "highpass" });
      },
      win() {
        [523, 659, 784, 1047, 1319].forEach((f, i) => {
          tone({ freq: f, type: "triangle", gain: 0.07, dur: 0.5, delay: i * 0.085 });
          tone({ freq: f * 2, type: "sine", gain: 0.018, dur: 0.3, delay: i * 0.085 + 0.01 });
        });
        noise({ dur: 0.7, gain: 0.02, from: 500, to: 6000, type: "bandpass", delay: 0.1 });
      },
      record() {
        [1047, 1319, 1568, 2093].forEach((f, i) => {
          tone({ freq: f, type: "sine", gain: 0.05, dur: 0.42, delay: i * 0.085 });
        });
      },
      ui() {
        tone({ freq: 340, type: "sine", gain: 0.026, dur: 0.035 });
      },
    };
  })();

  /* =======================================================
     5. 背景渲染
     ======================================================= */
  const bg = {
    ctx: null,
    w: 0,
    h: 0,
    dpr: 1,
    stars: [],
    pointer: { x: -1, y: -1, tx: -1, ty: -1 },
    last: 0,
    lastDraw: 0,
    glow: null,
    raf: 0,
  };

  function initBackground() {
    if (lowFx) {
      dom.bgCanvas.style.display = "none";
      return;
    }
    bg.ctx = dom.bgCanvas.getContext("2d");
    makeGlowSprite();
    resizeBackground();
    createStars();
    bg.raf = requestAnimationFrame(bgLoop);

    window.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      bg.pointer.tx = e.clientX;
      bg.pointer.ty = e.clientY;
    }, { passive: true });

    window.addEventListener("resize", debounce(() => {
      resizeBackground();
      createStars();
    }, 140));
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        cancelAnimationFrame(bg.raf);
        bg.raf = 0;
      } else if (!bg.raf && !lowFx) {
        bg.last = 0;
        bg.lastDraw = 0;
        bg.raf = requestAnimationFrame(bgLoop);
      }
    });
  }

  function makeGlowSprite() {
    if (bg.glow) return;
    const size = 440;
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const g = c.getContext("2d");
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, "rgba(255,45,74,0.05)");
    grad.addColorStop(0.48, "rgba(255,45,74,0.014)");
    grad.addColorStop(1, "rgba(255,45,74,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    bg.glow = c;
  }

  function resizeBackground() {
    if (!bg.ctx || lowFx) return;
    bg.w = window.innerWidth;
    bg.h = window.innerHeight;
    /* 背景只是星点装饰：限制像素预算，避免 4K / 高 DPR 下每帧填充上千万像素 */
    const budget = 2_400_000;
    const fit = Math.sqrt(budget / Math.max(1, bg.w * bg.h));
    bg.dpr = Math.max(0.75, Math.min(1.25, window.devicePixelRatio || 1, fit));
    dom.bgCanvas.width = Math.max(1, Math.floor(bg.w * bg.dpr));
    dom.bgCanvas.height = Math.max(1, Math.floor(bg.h * bg.dpr));
    dom.bgCanvas.style.width = `${bg.w}px`;
    dom.bgCanvas.style.height = `${bg.h}px`;
    bg.ctx.setTransform(bg.dpr, 0, 0, bg.dpr, 0, 0);
  }

  function createStars() {
    bg.stars = [];
    if (lowFx) return;
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    const count = bg.w < 720 ? 24 : coarse ? 30 : 42;
    for (let i = 0; i < count; i += 1) {
      bg.stars.push({
        x: Math.random() * bg.w,
        y: Math.random() * bg.h,
        r: 0.4 + Math.random() * 1.4,
        depth: 0.3 + Math.random() * 0.7,
        phase: Math.random() * Math.PI * 2,
        speed: 2 + Math.random() * 7,
      });
    }
  }

  function bgLoop(t) {
    if (lowFx || document.hidden) return;
    bg.raf = requestAnimationFrame(bgLoop);
    if (!bg.lastDraw) bg.lastDraw = t;
    /* 星点不需要 60fps，30fps 足够且能明显降低 CPU / GPU 占用 */
    if (t - bg.lastDraw < 32) return;
    const dt = bg.last ? Math.min(0.08, (t - bg.last) / 1000) : 0.033;
    bg.last = t;
    bg.lastDraw = t;

    const ctx = bg.ctx;
    const w = bg.w;
    const h = bg.h;
    if (!ctx || !w || !h) return;

    bg.pointer.x += (bg.pointer.tx - bg.pointer.x) * 0.08;
    bg.pointer.y += (bg.pointer.ty - bg.pointer.y) * 0.08;

    ctx.clearRect(0, 0, w, h);

    const px = bg.pointer.x;
    const py = bg.pointer.y;
    const coarse = window.matchMedia("(pointer: coarse)").matches;

    for (const s of bg.stars) {
      s.y -= s.speed * dt;
      if (s.y < -6) {
        s.y = h + 6;
        s.x = Math.random() * w;
      }
      const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 0.001 + s.phase));
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,${s.depth > 0.7 ? 220 : 245},245,${0.08 + s.depth * 0.22 * tw})`;
      ctx.fill();
    }

    if (px > 0 && !coarse) {
      /* 邻近星点连线：合并成一条 path，只 stroke 一次 */
      ctx.beginPath();
      for (const s of bg.stars) {
        const dx = s.x - px;
        const dy = s.y - py;
        if (dx * dx + dy * dy < 16900) {
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(px, py);
        }
      }
      ctx.strokeStyle = "rgba(255,45,74,0.045)";
      ctx.lineWidth = 1;
      ctx.stroke();

      if (bg.glow) {
        ctx.globalCompositeOperation = "lighter";
        ctx.drawImage(bg.glow, px - 220, py - 220, 440, 440);
        ctx.globalCompositeOperation = "source-over";
      }
    }
  }

  /* =======================================================
     6. 前景粒子 / 彩带
     ======================================================= */
  const fx = {
    ctx: null,
    w: 0,
    h: 0,
    dpr: 1,
    particles: [],
    raf: 0,
    last: 0,
    running: false,
  };

  const FX_COLORS = ["#ff2d4a", "#ff6b7f", "#ffd36e", "#ffffff", "#56d9ff", "#52f2a8", "#b18cff"];
  const CONFETTI_COLORS = ["#ff2d4a", "#ff6b7f", "#ffd36e", "#fff3f3", "#56d9ff", "#52f2a8"];

  function initFx() {
    fx.ctx = dom.fxCanvas.getContext("2d");
    resizeFx();
    window.addEventListener("resize", resizeFx);
  }

  function resizeFx() {
    if (!fx.ctx) return;
    fx.dpr = Math.min(1.5, window.devicePixelRatio || 1);
    fx.w = window.innerWidth;
    fx.h = window.innerHeight;
    dom.fxCanvas.width = Math.floor(fx.w * fx.dpr);
    dom.fxCanvas.height = Math.floor(fx.h * fx.dpr);
    dom.fxCanvas.style.width = `${fx.w}px`;
    dom.fxCanvas.style.height = `${fx.h}px`;
    fx.ctx.setTransform(fx.dpr, 0, 0, fx.dpr, 0, 0);
  }

  function fxStart() {
    if (fx.running) return;
    fx.running = true;
    fx.last = 0;
    fx.raf = requestAnimationFrame(fxLoop);
  }

  function fxStop() {
    fx.running = false;
    cancelAnimationFrame(fx.raf);
    fx.raf = 0;
  }

  function fxClear() {
    fx.particles.length = 0;
    fxStop();
    if (fx.ctx) fx.ctx.clearRect(0, 0, fx.w, fx.h);
  }

  function fxLoop(t) {
    if (!fx.running) return;
    if (!fx.last) fx.last = t;
    const dt = Math.min(0.05, (t - fx.last) / 1000);
    fx.last = t;
    const ctx = fx.ctx;
    ctx.clearRect(0, 0, fx.w, fx.h);

    for (let i = fx.particles.length - 1; i >= 0; i -= 1) {
      const p = fx.particles[i];
      p.age += dt;
      if (p.age >= p.life) {
        fx.particles.splice(i, 1);
        continue;
      }
      const lifeK = 1 - p.age / p.life;
      p.vx *= Math.pow(p.drag, dt * 60);
      p.vy = p.vy * Math.pow(p.drag, dt * 60) + (p.gravity || 0) * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      ctx.save();
      ctx.globalCompositeOperation = p.blend || "source-over";
      ctx.globalAlpha = Math.min(1, lifeK * (p.fade || 1));

      if (p.type === "spark") {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size * lifeK;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.018, p.y - p.vy * 0.018);
        ctx.stroke();
      } else if (p.type === "ring") {
        const r = p.size * (1 + p.age * 4.6);
        ctx.strokeStyle = p.color;
        ctx.lineWidth = Math.max(0.5, 2.2 * lifeK);
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.type === "confetti") {
        p.rot += p.spin * dt;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size * 0.28, p.size, p.size * 0.56);
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * lifeK, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    if (!fx.particles.length) {
      fxStop();
      ctx.clearRect(0, 0, fx.w, fx.h);
      return;
    }
    fx.raf = requestAnimationFrame(fxLoop);
  }

  function spawnExplosion(clientX, clientY) {
    const count = lowFx ? 34 : reduceMotion() ? 26 : 86;
    for (let i = 0; i < count; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const speed = 60 + Math.random() * 420;
      fx.particles.push({
        type: "spark",
        x: clientX,
        y: clientY,
        vx: Math.cos(a) * speed,
        vy: Math.sin(a) * speed,
        gravity: 160,
        drag: 0.975,
        size: 1.2 + Math.random() * 2.6,
        color: FX_COLORS[(Math.random() * 4) | 0],
        life: 0.45 + Math.random() * 0.75,
        age: 0,
        blend: "lighter",
      });
    }
    for (let k = 0; k < 3; k += 1) {
      fx.particles.push({
        type: "ring",
        x: clientX,
        y: clientY,
        vx: 0,
        vy: 0,
        drag: 1,
        gravity: 0,
        size: 14 + k * 8,
        color: k === 0 ? "rgba(255,220,210,0.9)" : "rgba(255,45,74,0.5)",
        life: 0.55 + k * 0.2,
        age: 0,
        blend: "lighter",
      });
    }
    fxStart();
  }

  function spawnFirework(x, y, color) {
    const sparks = lowFx ? 18 : reduceMotion() ? 24 : 46;
    for (let i = 0; i < sparks; i += 1) {
      const a = (i / sparks) * Math.PI * 2 + Math.random() * 0.2;
      const speed = 70 + Math.random() * 260;
      fx.particles.push({
        type: "spark",
        x,
        y,
        vx: Math.cos(a) * speed,
        vy: Math.sin(a) * speed,
        gravity: 90,
        drag: 0.97,
        size: 1 + Math.random() * 2.4,
        color,
        life: 0.7 + Math.random() * 0.7,
        age: 0,
        blend: "lighter",
      });
    }
    fx.particles.push({
      type: "ring",
      x,
      y,
      vx: 0,
      vy: 0,
      drag: 1,
      gravity: 0,
      size: 10,
      color: "rgba(255,255,255,0.55)",
      life: 0.6,
      age: 0,
      blend: "lighter",
    });
    fxStart();
  }

  function spawnConfetti(goldOnly) {
    if (reduceMotion()) return;
    const colors = goldOnly ? ["#ffd36e", "#ffe9ad", "#ffb43c", "#fff6da"] : CONFETTI_COLORS;
    const count = goldOnly ? (lowFx ? 42 : 90) : (lowFx ? 72 : 170);
    for (let i = 0; i < count; i += 1) {
      fx.particles.push({
        type: "confetti",
        x: Math.random() * fx.w,
        y: -20 - Math.random() * fx.h * 0.35,
        vx: (Math.random() - 0.5) * 110,
        vy: 60 + Math.random() * 210,
        gravity: 120,
        drag: 0.995,
        size: 3 + Math.random() * 5,
        color: colors[(Math.random() * colors.length) | 0],
        rot: Math.random() * Math.PI,
        spin: (Math.random() - 0.5) * 9,
        life: 4.5 + Math.random() * 2.5,
        age: 0,
      });
    }
    fxStart();

    if (!goldOnly) {
      const bursts = [
        [fx.w * 0.22, fx.h * 0.24, 180],
        [fx.w * 0.78, fx.h * 0.2, 460],
        [fx.w * 0.5, fx.h * 0.34, 780],
      ];
      bursts.forEach(([x, y, delay]) => {
        window.setTimeout(() => {
          if (!state.won) return;
          spawnFirework(x, y, FX_COLORS[(Math.random() * 4) | 0]);
        }, delay);
      });
    }
  }

  /* =======================================================
     7. 纪录
     ======================================================= */
  function bestKey(cfg) {
    const c = cfg || state;
    if (c.diff === "custom") return `custom:${c.rows}x${c.cols}:${c.mines}`;
    return c.diff;
  }

  function allBests() {
    const v = readJSON(STORE.best, {});
    return v && typeof v === "object" ? v : {};
  }

  function getBest(cfg) {
    const entry = allBests()[bestKey(cfg)];
    if (!entry || typeof entry.ms !== "number") return null;
    return entry;
  }

  function saveBest(ms) {
    const all = allBests();
    all[bestKey()] = { ms: Math.round(ms), at: Date.now() };
    writeJSON(STORE.best, all);
  }

  function updateBestDisplay() {
    const best = getBest();
    dom.bestTime.textContent = best ? formatClock(best.ms) : "--:--";
  }

  /* =======================================================
     8. 棋盘构建与尺寸
     ======================================================= */
  function buildBoard() {
    dom.board.innerHTML = "";
    dom.board.className = "board";
    dom.board.classList.toggle("is-dense", state.rows * state.cols >= 200);
    dom.board.style.setProperty("--cols", state.cols);
    dom.comboLayer.innerHTML = "";
    state.cells = [];

    const dense = dom.board.classList.contains("is-dense");
    const frag = document.createDocumentFragment();
    for (let r = 0; r < state.rows; r += 1) {
      for (let c = 0; c < state.cols; c += 1) {
        const i = r * state.cols + c;
        const el = document.createElement("div");
        el.className = "cell";
        el.dataset.i = String(i);
        el.setAttribute("role", "gridcell");
        el.setAttribute("aria-label", `第 ${r + 1} 行，第 ${c + 1} 列，未揭开`);

        const inner = document.createElement("div");
        inner.className = "cell__inner";
        if (!dense) inner.style.setProperty("--in-delay", `${Math.min(360, (r + c) * 9)}ms`);

        const wrap = document.createElement("div");
        wrap.className = "cell__wrap";

        const tile = document.createElement("div");
        tile.className = "cell__tile";

        const face = document.createElement("div");
        face.className = "cell__face";

        wrap.append(tile, face);
        inner.append(wrap);
        el.append(inner);
        frag.append(el);

        state.cells.push({
          i,
          r,
          c,
          el,
          tile,
          face,
          state: 0,
          mine: 0,
          adj: 0,
          revealedAt: 0,
        });
      }
    }
    dom.board.append(frag);
    state.cursor = -1;
  }

  function fitBoard() {
    if (!state.rows || !state.cells.length) return;
    const stageStyle = getComputedStyle(dom.stage);
    const panelStyle = getComputedStyle(dom.panel);
    const shellStyle = getComputedStyle(dom.boardShell);

    const stageW = dom.stage.clientWidth
      - parseFloat(stageStyle.paddingLeft)
      - parseFloat(stageStyle.paddingRight);
    const stageH = dom.stage.clientHeight
      - parseFloat(stageStyle.paddingTop)
      - parseFloat(stageStyle.paddingBottom);
    const chromeX = parseFloat(panelStyle.paddingLeft)
      + parseFloat(panelStyle.paddingRight)
      + parseFloat(panelStyle.borderLeftWidth)
      + parseFloat(panelStyle.borderRightWidth)
      + parseFloat(shellStyle.paddingLeft)
      + parseFloat(shellStyle.paddingRight)
      + parseFloat(shellStyle.borderLeftWidth)
      + parseFloat(shellStyle.borderRightWidth)
      + 4;
    const chromeY = parseFloat(panelStyle.paddingTop)
      + parseFloat(panelStyle.paddingBottom)
      + parseFloat(panelStyle.borderTopWidth)
      + parseFloat(panelStyle.borderBottomWidth)
      + parseFloat(shellStyle.paddingTop)
      + parseFloat(shellStyle.paddingBottom)
      + parseFloat(shellStyle.borderTopWidth)
      + parseFloat(shellStyle.borderBottomWidth)
      + dom.panel.querySelector(".hud").offsetHeight
      + 12
      + dom.panel.querySelector(".panel__foot").offsetHeight
      + 10
      + 10;

    const gap = state.cols >= 24 || stageW < 560 ? 3 : 4;
    const availW = Math.max(160, stageW - chromeX);
    const availH = Math.max(160, stageH - chromeY);

    let cell = Math.floor(Math.min(
      (availW - (state.cols - 1) * gap) / state.cols,
      (availH - (state.rows - 1) * gap) / state.rows
    ));

    cell = clamp(cell, 22, 56);
    if (window.matchMedia("(pointer: coarse)").matches && cell < 30) cell = 30;

    state.cellSize = cell;
    dom.board.style.setProperty("--cell", `${cell}px`);
    dom.board.style.setProperty("--gap", `${gap}px`);

    const shellPadY = parseFloat(shellStyle.paddingTop)
      + parseFloat(shellStyle.paddingBottom)
      + 2;
    dom.boardShell.style.maxHeight = `${Math.max(160, availH + shellPadY)}px`;

    updateScrollHint();
  }

  function updateScrollHint() {
    const overflowX = dom.board.scrollWidth > dom.boardShell.clientWidth + 4;
    const overflowY = dom.board.scrollHeight > dom.boardShell.clientHeight + 4;
    const scrollable = overflowX || overflowY;
    dom.boardShell.classList.toggle("is-scrollable", scrollable);
    dom.boardShell.classList.toggle("is-scrollable-x", overflowX);
    dom.scrollHint.hidden = !overflowX;
    updateScrollFade();
  }

  function updateScrollFade() {
    const max = Math.max(0, dom.boardShell.scrollWidth - dom.boardShell.clientWidth);
    dom.boardShell.classList.toggle("is-at-start", dom.boardShell.scrollLeft <= 1);
    dom.boardShell.classList.toggle("is-at-end", dom.boardShell.scrollLeft >= max - 1);
  }

  function centerBoardScroll() {
    dom.boardShell.scrollLeft = 0;
    dom.boardShell.scrollTop = 0;
  }

  /* =======================================================
     9. 游戏逻辑
     ======================================================= */
  function neighbors(i) {
    const r = Math.floor(i / state.cols);
    const c = i % state.cols;
    const out = [];
    for (let dr = -1; dr <= 1; dr += 1) {
      for (let dc = -1; dc <= 1; dc += 1) {
        if (!dr && !dc) continue;
        const nr = r + dr;
        const nc = c + dc;
        if (nr >= 0 && nr < state.rows && nc >= 0 && nc < state.cols) {
          out.push(nr * state.cols + nc);
        }
      }
    }
    return out;
  }

  function placeMines(first) {
    const total = state.rows * state.cols;
    const banned = new Set([first, ...neighbors(first)]);
    let pool = [];
    for (let i = 0; i < total; i += 1) {
      if (!banned.has(i)) pool.push(i);
    }
    if (pool.length < state.mines) {
      pool = [];
      for (let i = 0; i < total; i += 1) {
        if (i !== first) pool.push(i);
      }
    }

    for (let k = 0; k < state.mines; k += 1) {
      const j = k + Math.floor(Math.random() * (pool.length - k));
      const tmp = pool[k];
      pool[k] = pool[j];
      pool[j] = tmp;
      state.cells[pool[k]].mine = 1;
    }

    for (const cell of state.cells) {
      if (cell.mine) continue;
      let n = 0;
      for (const j of neighbors(cell.i)) {
        if (state.cells[j].mine) n += 1;
      }
      cell.adj = n;
    }

    state.threeBV = compute3BV();
  }

  function compute3BV() {
    const total = state.cells.length;
    const seen = new Uint8Array(total);
    let bbbv = 0;
    for (let i = 0; i < total; i += 1) {
      const cell = state.cells[i];
      if (cell.mine || seen[i]) continue;
      if (cell.adj === 0) {
        bbbv += 1;
        const queue = [i];
        seen[i] = 1;
        while (queue.length) {
          const idx = queue.shift();
          for (const j of neighbors(idx)) {
            if (seen[j]) continue;
            const nb = state.cells[j];
            if (nb.mine) continue;
            seen[j] = 1;
            if (nb.adj === 0) queue.push(j);
          }
        }
      } else {
        seen[i] = 1;
        bbbv += 1;
      }
    }
    return bbbv;
  }

  function paintFace(cell) {
    if (cell.face.dataset.paint === "1") return;
    cell.face.dataset.paint = "1";
    cell.face.className = "cell__face";
    cell.face.textContent = "";
    cell.el.classList.remove("is-blank");
    if (cell.mine) {
      const m = document.createElement("span");
      m.className = "mine";
      cell.face.append(m);
    } else if (cell.adj > 0) {
      cell.face.textContent = String(cell.adj);
      cell.face.classList.add(`n${cell.adj}`);
    } else {
      cell.el.classList.add("is-blank");
    }
  }

  function installPrebuilt(cfg) {
    for (const cell of state.cells) {
      cell.mine = 0;
      cell.adj = 0;
    }
    for (const idx of cfg.mineIndexes || []) {
      if (state.cells[idx]) state.cells[idx].mine = 1;
    }
    for (const cell of state.cells) {
      if (cell.mine) continue;
      let n = 0;
      for (const j of neighbors(cell.i)) if (state.cells[j].mine) n += 1;
      cell.adj = n;
    }
    state.threeBV = compute3BV();
  }

  function beginGame(first) {
    state.started = true;
    if (state.pkBoard) {
      installPrebuilt(state.pkBoard);
      state.pkBoard = null;
    } else {
      placeMines(first);
    }
    state.startedAt = performance.now();
    state.timerId = window.setInterval(updateTimer, 87);
    updateTimer();
    setStatus("live", "扫描中");
  }

  function updateTimer() {
    if (!state.started || state.ended) return;
    const ms = performance.now() - state.startedAt;
    dom.timer.textContent = formatClock(ms);
  }

  function stopTimer() {
    if (state.timerId) {
      window.clearInterval(state.timerId);
      state.timerId = 0;
    }
    if (state.started) {
      state.elapsedMs = state.ended
        ? Math.max(0, performance.now() - state.startedAt)
        : state.elapsedMs;
    }
    dom.timer.textContent = formatClock(state.elapsedMs);
  }

  function revealCell(i) {
    if (state.ended) return null;
    const cell = state.cells[i];
    if (!cell || cell.state !== 0) return null;
    Sound.unlock();

    if (!state.started) beginGame(i);

    if (cell.mine) {
      loseGame(i);
      return null;
    }

    cell.revealedAt = performance.now();
    const opened = revealArea(i);
    if (!opened.length) return null;

    registerSafeAction(opened.length, i);
    shockwaveAt(i, false);
    Sound.reveal(opened.length);
    updateHUD();
    checkWin();
    return opened.length;
  }

  function revealArea(start) {
    const out = [];
    const first = state.cells[start];
    if (!first || first.state !== 0) return out;

    const seen = new Set([start]);
    let frontier = [start];
    let ring = 0;

    while (frontier.length && ring < 400) {
      const next = [];
      for (const idx of frontier) {
        const cell = state.cells[idx];
        if (!cell || cell.state !== 0) continue;
        revealOne(cell, ring);
        out.push(cell);
        if (cell.adj === 0) {
          for (const j of neighbors(idx)) {
            if (seen.has(j)) continue;
            const nb = state.cells[j];
            if (nb.mine || nb.state !== 0) continue;
            seen.add(j);
            next.push(j);
          }
        }
      }
      frontier = next;
      ring += 1;
    }
    return out;
  }

  function revealOne(cell, ring) {
    cell.state = 1;
    state.revealed += 1;
    const dense = dom.board.classList.contains("is-dense");
    const delay = dense
      ? Math.min(140, ring * 9 + (cell.c * 2) % 9)
      : Math.min(360, ring * 18 + (cell.c * 3) % 17);
    cell.el.style.setProperty("--d", `${delay}ms`);
    paintFace(cell);
    cell.el.classList.add("is-revealed");
    cell.el.classList.toggle("is-blank", !cell.mine && cell.adj === 0);
    updateAria(cell);
  }

  function registerSafeAction(count, origin) {
    const now = performance.now();
    if (state.combo > 0 && now - state.lastSafeAt <= 3200) {
      state.combo += 1;
    } else {
      state.combo = 1;
    }
    state.lastSafeAt = now;
    state.maxCombo = Math.max(state.maxCombo, state.combo);

    if (state.combo >= 2) {
      showComboPop(origin, state.combo);
      showComboPill(state.combo);
      if (state.combo >= 3) Sound.combo(state.combo);
    }
    if (count >= 12) showCellsPop(origin, count);
    updateProgress();
  }

  function checkWin() {
    if (!state.ended && state.revealed >= state.safeTotal) winGame();
  }

  function winGame() {
    if (state.ended) return;
    state.ended = true;
    state.won = true;
    stopTimer();
    hideComboPill(true);
    setStatus("won", "已清除");
    dom.board.classList.add("is-won");

    // 自动补齐正确的旗子，清除错误旗子
    for (const cell of state.cells) {
      if (cell.mine && cell.state !== 2) {
        cell.state = 2;
        syncFlagVisual(cell);
      } else if (!cell.mine && cell.state === 2) {
        cell.state = 0;
        syncFlagVisual(cell);
      }
    }
    let flagCount = 0;
    for (const cell of state.cells) if (cell.state === 2) flagCount += 1;
    state.flags = flagCount;
    updateHUD();
    updateProgress(true);
    pkSendResult();

    const prevBest = getBest();
    const isRecord = !prevBest || state.elapsedMs < prevBest.ms - 30;
    if (isRecord) saveBest(state.elapsedMs);
    updateBestDisplay();

    Sound.win();
    if (isRecord) window.setTimeout(() => Sound.record(), 650);

    const center = cellCenter(state.cells[Math.floor(state.cells.length / 2)]);
    const rect = dom.boardFrame.getBoundingClientRect();
    spawnFirework(rect.left + center.x, rect.top + center.y, "#ffd36e");
    spawnConfetti(false);
    if (isRecord) window.setTimeout(() => spawnConfetti(true), 500);

    dom.live.textContent = `雷区已全部肃清，用时 ${formatClock(state.elapsedMs)}${isRecord ? "，新纪录" : ""}。`;
    state.resultTimer = window.setTimeout(() => showResult(true, isRecord, prevBest), 880);
  }

  function loseGame(hit) {
    if (state.ended) return;
    state.ended = true;
    state.won = false;
    state.hitIndex = hit;
    stopTimer();
    state.combo = 0;
    hideComboPill(true);
    setStatus("lost", "已引爆");
    dom.board.classList.add("is-lost");

    const hitCell = state.cells[hit];
    const hitRect = hitCell.el.getBoundingClientRect();
    const boardRect = dom.board.getBoundingClientRect();
    const bx = ((hitRect.left + hitRect.width / 2 - boardRect.left) / boardRect.width) * 100;
    const by = ((hitRect.top + hitRect.height / 2 - boardRect.top) / boardRect.height) * 100;
    dom.board.style.setProperty("--bx", `${clamp(bx, 0, 100)}%`);
    dom.board.style.setProperty("--by", `${clamp(by, 0, 100)}%`);

    hitCell.el.classList.add("is-exploded");
    hitCell.el.style.setProperty("--d", "0ms");

    const hr = hitCell.r;
    const hc = hitCell.c;
    let wrong = 0;
    for (const cell of state.cells) {
      const dist = Math.abs(cell.r - hr) + Math.abs(cell.c - hc);
      if (cell.mine && cell.state !== 2) {
        cell.el.style.setProperty("--d", `${Math.min(320, 20 + dist * 16)}ms`);
        paintFace(cell);
        cell.el.classList.add("is-mine-shown");
      }
      if (!cell.mine && cell.state === 2) {
        wrong += 1;
        cell.el.classList.add("is-wrong");
      }
    }
    state.wrongFlags = wrong;

    const cx = hitRect.left + hitRect.width / 2;
    const cy = hitRect.top + hitRect.height / 2;
    explodeAt(cx, cy);
    shockwaveAt(hit, true);
    shakeScreen();
    updateHUD();
    pkSendResult();

    dom.live.textContent = `踩中地雷，坐标为 ${coordLabel(hit)}。`;
    state.resultTimer = window.setTimeout(() => showResult(false, false, getBest()), 1300);
  }

  function chord(i) {
    if (state.ended) return;
    const cell = state.cells[i];
    if (!cell || cell.state !== 1 || cell.adj <= 0) return;
    const nbs = neighbors(i);
    const flagged = nbs.filter((j) => state.cells[j].state === 2);
    if (flagged.length !== cell.adj) {
      denyChord(i);
      return;
    }

    const hidden = nbs.filter((j) => state.cells[j].state === 0);
    if (!hidden.length) return;

    const mine = hidden.find((j) => state.cells[j].mine);
    if (mine != null) {
      // 标记有误：先翻开安全的，再引爆
      for (const j of hidden) {
        if (!state.cells[j].mine) revealArea(j);
      }
      updateHUD();
      loseGame(mine);
      return;
    }

    let total = 0;
    for (const j of hidden) total += revealArea(j).length;
    if (!total) return;
    registerSafeAction(total, i);
    Sound.chord();
    if (total >= 4) shockwaveAt(i, false);
    updateHUD();
    checkWin();
  }

  function denyChord(i) {
    const cell = state.cells[i];
    cell.el.classList.remove("is-denied");
    void cell.el.offsetWidth;
    cell.el.classList.add("is-denied");
    window.setTimeout(() => cell.el.classList.remove("is-denied"), 420);
    state.combo = 0;
    hideComboPill(true);
    Sound.deny();
    vibrate(18);
  }

  function toggleFlag(i, silent) {
    if (state.ended) return;
    const cell = state.cells[i];
    if (!cell || cell.state === 1) return;
    if (cell.state === 2) {
      cell.state = 0;
      state.flags = Math.max(0, state.flags - 1);
      cell.el.classList.remove("is-flagged");
      removeFlag(cell);
    } else {
      cell.state = 2;
      state.flags += 1;
      cell.el.classList.add("is-flagged", "is-flagging");
      addFlag(cell);
      window.setTimeout(() => cell.el.classList.remove("is-flagging"), 460);
      vibrate(10);
    }
    syncAria(cell);
    updateHUD();
    if (!silent) Sound.flag();
  }

  function addFlag(cell) {
    if (cell.tile.querySelector(".flag")) return;
    const f = document.createElement("span");
    f.className = "flag";
    f.innerHTML = '<span class="flag__pole"></span><span class="flag__cloth"></span><span class="flag__base"></span>';
    cell.tile.append(f);
  }

  function removeFlag(cell) {
    const f = cell.tile.querySelector(".flag");
    if (f) f.remove();
  }

  function syncFlagVisual(cell) {
    cell.el.classList.toggle("is-flagged", cell.state === 2);
    if (cell.state === 2) addFlag(cell);
    else removeFlag(cell);
    syncAria(cell);
  }

  /* =======================================================
     10. HUD / 视觉反馈
     ======================================================= */
  function setStatus(kind, text) {
    dom.statusChip.dataset.state = kind;
    dom.statusText.textContent = text;
  }

  function updateHUD() {
    const left = state.mines - state.flags;
    dom.mineCounter.textContent = left < 0 ? `-${pad(left, 2)}` : pad(left, 3);
    updateProgress();
  }

  function updateProgress(force) {
    const pct = state.safeTotal
      ? clamp((state.revealed / state.safeTotal) * 100, 0, 100)
      : 0;
    dom.progressBar.style.width = `${pct}%`;
    dom.progressText.textContent = force && pct >= 99.95 ? "100%" : `${Math.round(pct)}%`;
  }

  function showComboPill(n) {
    dom.comboValue.textContent = `×${n}`;
    dom.comboPill.classList.add("is-on");
    window.clearTimeout(state.comboHideTimer);
    state.comboHideTimer = window.setTimeout(() => {
      dom.comboPill.classList.remove("is-on");
    }, 2900);
  }

  function hideComboPill(immediate) {
    window.clearTimeout(state.comboHideTimer);
    if (immediate) {
      dom.comboPill.classList.remove("is-on");
      return;
    }
    state.comboHideTimer = window.setTimeout(() => {
      dom.comboPill.classList.remove("is-on");
    }, 1200);
  }

  function cellCenter(cell) {
    const br = dom.boardFrame.getBoundingClientRect();
    const cr = cell.el.getBoundingClientRect();
    return {
      x: cr.left - br.left + cr.width / 2,
      y: cr.top - br.top + cr.height / 2,
    };
  }

  function showComboPop(index, combo) {
    const cell = state.cells[index];
    if (!cell) return;
    const p = cellCenter(cell);
    const node = document.createElement("div");
    node.className = `combo-pop${combo >= 5 ? " is-big" : ""}`;
    node.innerHTML = `<b>×${combo}</b><small>COMBO</small>`;
    node.style.left = `${p.x}px`;
    node.style.top = `${p.y}px`;
    dom.comboLayer.append(node);
    window.setTimeout(() => node.remove(), 1250);
  }

  function showCellsPop(index, count) {
    const cell = state.cells[index];
    if (!cell) return;
    const p = cellCenter(cell);
    const node = document.createElement("div");
    node.className = "combo-pop is-big";
    node.innerHTML = `<b>+${count}</b><small>CELLS</small>`;
    node.style.left = `${p.x}px`;
    node.style.top = `${p.y + state.cellSize * 0.9}px`;
    dom.comboLayer.append(node);
    window.setTimeout(() => node.remove(), 1250);
  }

  function shockwaveAt(index, boom) {
    const cell = state.cells[index];
    if (!cell) return;
    const p = cellCenter(cell);
    const node = document.createElement("div");
    node.className = `shockwave${boom ? " shockwave--boom" : ""}`;
    const base = state.cellSize * 2;
    node.style.width = `${base}px`;
    node.style.height = `${base}px`;
    node.style.left = `${p.x}px`;
    node.style.top = `${p.y}px`;
    node.style.setProperty("--wave", boom ? "9" : "3.4");
    dom.boardFrame.append(node);
    window.setTimeout(() => node.remove(), 850);
  }

  function explodeAt(cx, cy) {
    dom.flash.style.setProperty("--fx", `${((cx / window.innerWidth) * 100).toFixed(1)}%`);
    dom.flash.style.setProperty("--fy", `${((cy / window.innerHeight) * 100).toFixed(1)}%`);
    dom.flash.classList.remove("is-on");
    void dom.flash.offsetWidth;
    dom.flash.classList.add("is-on");
    window.setTimeout(() => dom.flash.classList.remove("is-on"), 700);

    spawnExplosion(cx, cy);

    // 中心爆点再加一圈火星
    for (let i = 0; i < 16; i += 1) {
      fx.particles.push({
        type: "spark",
        x: cx,
        y: cy,
        vx: (Math.random() - 0.5) * 90,
        vy: -40 - Math.random() * 90,
        gravity: 210,
        drag: 0.98,
        size: 1 + Math.random() * 2,
        color: "#ffd7c2",
        life: 0.5 + Math.random() * 0.4,
        age: 0,
        blend: "lighter",
      });
    }
    fxStart();
  }

  function shakeScreen() {
    dom.app.classList.remove("is-shaking");
    void dom.app.offsetWidth;
    dom.app.classList.add("is-shaking");
    window.clearTimeout(state.shakeTimer);
    state.shakeTimer = window.setTimeout(() => dom.app.classList.remove("is-shaking"), 560);
  }

  function syncAria(cell) {
    updateAria(cell);
  }

  function updateAria(cell) {
    let text;
    if (cell.state === 2) text = "已标记";
    else if (cell.state === 1) {
      if (cell.mine) text = "地雷";
      else if (cell.adj > 0) text = `已揭开，周围 ${cell.adj} 颗雷`;
      else text = "已揭开，空白";
    } else text = "未揭开";
    cell.el.setAttribute("aria-label", `第 ${cell.r + 1} 行，第 ${cell.c + 1} 列，${text}`);
  }

  /* =======================================================
     11. 结算
     ======================================================= */
  function gradeFor(eff) {
    const t = GRADE_T[state.diff] || GRADE_T.custom;
    if (eff >= t[0]) return "S";
    if (eff >= t[1]) return "A";
    if (eff >= t[2]) return "B";
    return "C";
  }

  function showResult(win, isRecord, prevBest) {
    state.resultTimer = 0;
    const seconds = Math.max(0.1, state.elapsedMs / 1000);
    const eff = state.threeBV / seconds;
    const pct = state.safeTotal ? Math.round((state.revealed / state.safeTotal) * 100) : 0;
    const grade = win ? gradeFor(eff) : "D";

    dom.result.dataset.tone = win ? "won" : "lost";
    dom.resultTitle.textContent = win ? "雷区已肃清" : "信号中断";
    dom.resultSub.textContent = win
      ? (isRecord
        ? "全部安全节点已回收，并刷新了本难度的最佳纪录。"
        : `全部安全节点已回收，${state.rows}×${state.cols} 雷区恢复静默。`)
      : `引爆坐标 ${coordLabel(state.hitIndex)} · 已揭开 ${pct}% 的雷区 · 错误标记 ${state.wrongFlags} 处。`;

    dom.resultGrade.dataset.grade = grade;
    dom.resultGrade.querySelector("b").textContent = grade;

    const bestStr = isRecord ? "新纪录" : prevBest ? formatClock(prevBest.ms) : "—";
    const items = [
      ["用时", formatClock(state.elapsedMs), isRecord],
      ["最佳纪录", bestStr, isRecord],
      ["效率", `${eff.toFixed(2)} <em>3BV/s</em>`, false],
      ["最高连击", state.maxCombo > 0 ? `×${state.maxCombo}` : "—", false],
      ["揭开进度", `${pct}%`, false],
      ["雷区规格", `${state.rows}×${state.cols} <em>· ${state.mines} 雷</em>`, false],
    ];
    dom.resultStats.innerHTML = items.map(([k, v, hot]) => `
      <div class="rstat${hot ? " is-hot" : ""}">
        <span class="rstat__k">${k}</span>
        <span class="rstat__v">${v}</span>
      </div>
    `).join("");

    dom.recordRibbon.hidden = !(win && isRecord);
    if (dom.resultSaveRow) {
      dom.resultSaveRow.hidden = !!pk.active;
      if (!pk.active) {
        if (dom.msPublic) dom.msPublic.checked = false;
        if (dom.msSaveState) dom.msSaveState.textContent = "默认只存本机；公开榜需登录 ZF 语音";
      }
    }
    dom.result.hidden = false;
    requestAnimationFrame(() => dom.result.classList.add("is-open"));
    if (win && isRecord) {
      window.setTimeout(() => Sound.record(), 250);
      window.setTimeout(() => spawnConfetti(true), 260);
    }
    window.setTimeout(() => {
      if (!dom.result.hidden) dom.againBtn.focus({ preventScroll: true });
    }, 380);
  }

  function hideResult(immediate) {
    window.clearTimeout(state.resultHideTimer);
    dom.result.classList.remove("is-open");
    if (immediate) {
      dom.result.hidden = true;
      return;
    }
    state.resultHideTimer = window.setTimeout(() => {
      dom.result.hidden = true;
    }, 260);
  }

  /* =======================================================
     12. 新局 / 难度
     ======================================================= */
  function clearGameTimers() {
    if (state.timerId) window.clearInterval(state.timerId);
    state.timerId = 0;
    window.clearTimeout(state.comboHideTimer);
    window.clearTimeout(state.resultTimer);
    window.clearTimeout(state.bootTimer);
    window.clearTimeout(state.shakeTimer);
    state.resultTimer = 0;
    state.pkBoard = null;
  }

  function newGame() {
    clearGameTimers();
    hideResult(true);
    fxClear();
    dom.comboLayer.innerHTML = "";
    dom.app.classList.remove("is-shaking");

    state.started = false;
    state.ended = false;
    state.won = false;
    state.startedAt = 0;
    state.elapsedMs = 0;
    state.revealed = 0;
    state.flags = 0;
    state.wrongFlags = 0;
    state.threeBV = 0;
    state.combo = 0;
    state.maxCombo = 0;
    state.lastSafeAt = 0;
    state.lastTap = null;
    state.hitIndex = -1;
    state.safeTotal = state.rows * state.cols - state.mines;

    buildBoard();
    fitBoard();
    centerBoardScroll();
    updateHUD();
    updateBestDisplay();
    updateProgress(true);
    dom.timer.textContent = "00:00.0";
    setStatus("idle", "待命");
    hideComboPill(true);

    dom.panel.classList.remove("is-booting");
    void dom.panel.offsetWidth;
    dom.panel.classList.add("is-booting");
    state.bootTimer = window.setTimeout(() => dom.panel.classList.remove("is-booting"), 1300);
  }

  function setDifficulty(key, customCfg) {
    if (key === "custom") {
      if (customCfg) state.custom = customCfg;
      state.diff = "custom";
      state.rows = state.custom.rows;
      state.cols = state.custom.cols;
      state.mines = state.custom.mines;
    } else {
      const p = PRESETS[key] || PRESETS.beginner;
      state.diff = key;
      state.rows = p.rows;
      state.cols = p.cols;
      state.mines = p.mines;
    }
    writeStr(STORE.diff, state.diff);
    updateCustomLabel();
    updateTabs();
    newGame();
    requestAnimationFrame(updateGlider);
  }

  function updateCustomLabel() {
    const c = state.custom;
    dom.customDiffLabel.textContent = `${c.rows}×${c.cols} · ${c.mines}`;
  }

  function updateTabs() {
    $$("button[data-diff]", dom.diffTabs).forEach((btn) => {
      const active = btn.dataset.diff === state.diff;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
    updateGlider();
  }

  function updateGlider() {
    const active = dom.diffTabs.querySelector(`button[data-diff="${state.diff}"]`);
    if (!active) return;
    dom.diffGlider.style.width = `${active.offsetWidth}px`;
    dom.diffGlider.style.transform = `translateX(${active.offsetLeft}px)`;
  }

  /* =======================================================
     13. 输入
     ======================================================= */
  let press = null;

  function cellFromEvent(e) {
    const el = e.target.closest && e.target.closest(".cell");
    if (!el || !dom.board.contains(el)) return null;
    const i = Number(el.dataset.i);
    return Number.isFinite(i) ? state.cells[i] : null;
  }

  function clearPress() {
    if (press && press.timer) window.clearTimeout(press.timer);
    press = null;
  }

  function onPointerDown(e) {
    if (e.button === 2) return;
    if (!e.isPrimary) return;
    const cell = cellFromEvent(e);
    if (!cell) return;
    if (state.ended) return;

    state.lastPointerType = e.pointerType || "mouse";
    state.keyboardMode = false;
    removeCursor();

    clearPress();
    press = {
      i: cell.i,
      x: e.clientX,
      y: e.clientY,
      pointerId: e.pointerId,
      button: e.button,
      longFired: false,
      timer: 0,
    };

    if ((e.pointerType === "touch" || e.pointerType === "pen") && !state.flagMode) {
      press.timer = window.setTimeout(() => {
        if (!press) return;
        press.longFired = true;
        const c = state.cells[press.i];
        if (c && c.state !== 1) toggleFlag(press.i);
      }, 450);
    }
  }

  function onPointerMove(e) {
    if (!press || e.pointerId !== press.pointerId) return;
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 9) {
      if (press.timer) {
        window.clearTimeout(press.timer);
        press.timer = 0;
      }
    }
  }

  function onPointerUp(e) {
    if (!press || e.pointerId !== press.pointerId) return;
    if (press.timer) window.clearTimeout(press.timer);
    const p = press;
    press = null;

    if (p.button === 2) return;
    if (p.longFired) return;

    const moved = Math.hypot(e.clientX - p.x, e.clientY - p.y);
    if (moved > 10) return;

    const cell = state.cells[p.i];
    if (!cell || state.ended) return;

    dom.board.focus({ preventScroll: true });
    state.cursor = p.i;

    if (p.button === 1) {
      chord(p.i);
      return;
    }
    if (p.button !== 0) return;

    if (state.flagMode) {
      if (cell.state !== 1) toggleFlag(p.i);
      else if (cell.adj > 0) maybeDoubleTap(p.i, e.pointerType);
      return;
    }

    if (cell.state === 0) {
      revealCell(p.i);
      return;
    }

    if (cell.state === 1 && cell.adj > 0) {
      maybeDoubleTap(p.i, e.pointerType);
    }
  }

  function maybeDoubleTap(i, pointerType) {
    if (pointerType === "mouse") return;
    const now = performance.now();
    const cell = state.cells[i];
    if (cell && now - cell.revealedAt < 380) {
      state.lastTap = null;
      return;
    }
    if (state.lastTap && state.lastTap.i === i && now - state.lastTap.t < 340) {
      state.lastTap = null;
      chord(i);
    } else {
      state.lastTap = { i, t: now };
    }
  }

  function onContextMenu(e) {
    e.preventDefault();
    if (state.lastPointerType !== "mouse") return;
    const cell = cellFromEvent(e);
    if (!cell || state.ended) return;

    /* 右键在数字格上是「和弦展开」：周围旗数正确时翻开剩余格子；
       在未揭开的格子上仍然是插旗/取消插旗。 */
    if (cell.state === 1) {
      if (cell.adj > 0) chord(cell.i);
      return;
    }
    toggleFlag(cell.i);
  }

  function onMiddleDown(e) {
    if (e.button !== 1) return;
    const cell = cellFromEvent(e);
    if (!cell) return;
    e.preventDefault();
  }

  function removeCursor() {
    if (state.cursor >= 0 && state.cells[state.cursor]) {
      state.cells[state.cursor].el.classList.remove("is-cursor");
    }
  }

  function setCursor(i) {
    if (i < 0 || i >= state.cells.length) return;
    removeCursor();
    state.cursor = i;
    state.keyboardMode = true;
    const cell = state.cells[i];
    cell.el.classList.add("is-cursor");
    cell.el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function onKeyDown(e) {
    const active = document.activeElement;
    const tag = active && active.tagName ? active.tagName : "";

    if (e.key === "Escape") {
      if (!dom.customModal.hidden) closeCustom();
      else if (!dom.helpModal.hidden) closeHelp();
      return;
    }
    if (!dom.customModal.hidden || !dom.helpModal.hidden) return;

    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (tag === "BUTTON" && (e.key === " " || e.key === "Enter")) return;

    const k = e.key.toLowerCase();
    if (k === "r") {
      e.preventDefault();
      newGame();
      return;
    }
    if (k === "h") {
      e.preventDefault();
      openHelp();
      return;
    }
    if (k === "f") {
      e.preventDefault();
      toggleFlagMode();
      return;
    }
    if (k === "1" || k === "2" || k === "3" || k === "4") {
      const btn = dom.diffTabs.querySelectorAll("button[data-diff]")[Number(k) - 1];
      if (btn) {
        e.preventDefault();
        btn.click();
      }
      return;
    }

    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " ", "Enter"].includes(e.key)) return;

    e.preventDefault();
    if (state.ended) return;
    let i = state.cursor;
    if (i < 0) i = 0;
    const r = Math.floor(i / state.cols);
    const c = i % state.cols;
    if (e.key === "ArrowUp") i = ((r - 1 + state.rows) % state.rows) * state.cols + c;
    else if (e.key === "ArrowDown") i = ((r + 1) % state.rows) * state.cols + c;
    else if (e.key === "ArrowLeft") i = r * state.cols + ((c - 1 + state.cols) % state.cols);
    else if (e.key === "ArrowRight") i = r * state.cols + ((c + 1) % state.cols);
    else {
      const cell = state.cells[i];
      if (!cell) return;
      if (cell.state === 1 && cell.adj > 0) chord(i);
      else if (cell.state === 0) revealCell(i);
      return;
    }
    setCursor(i);
  }

  /* =======================================================
     14. 标记模式 / 帮助 / 自定义
     ======================================================= */
  function toggleFlagMode(force) {
    state.flagMode = typeof force === "boolean" ? force : !state.flagMode;
    dom.flagToggle.setAttribute("aria-pressed", state.flagMode ? "true" : "false");
    dom.app.classList.toggle("is-flag-mode", state.flagMode);
    dom.live.textContent = state.flagMode ? "标记模式已开启，点击格子插旗。" : "标记模式已关闭。";
  }

  function openHelp() {
    dom.helpModal.hidden = false;
  }

  function closeHelp() {
    dom.helpModal.hidden = true;
  }

  function openCustom() {
    const c = state.diff === "custom"
      ? { rows: state.rows, cols: state.cols, mines: state.mines }
      : state.custom;
    dom.customRows.value = String(c.rows);
    dom.customCols.value = String(c.cols);
    dom.customMines.value = String(c.mines);
    dom.customError.textContent = "";
    syncCustomForm();
    dom.customModal.hidden = false;
    window.setTimeout(() => {
      dom.customRows.focus();
      dom.customRows.select();
    }, 60);
  }

  function closeCustom() {
    dom.customModal.hidden = true;
  }

  function readCustomForm() {
    const rows = clamp(intOr(dom.customRows.value, state.custom.rows), 5, 24);
    const cols = clamp(intOr(dom.customCols.value, state.custom.cols), 5, 40);
    const maxMines = Math.max(1, rows * cols - 9);
    const mines = clamp(intOr(dom.customMines.value, state.custom.mines), 1, maxMines);
    return { rows, cols, mines, maxMines };
  }

  function syncCustomForm() {
    const { rows, cols, mines, maxMines } = readCustomForm();
    const density = (mines / (rows * cols)) * 100;
    dom.customMineHint.textContent = `最多 ${maxMines} 颗 · 推荐 15%–25%`;
    dom.customDensity.textContent = `${density.toFixed(1)}%`;
    dom.customDensityBar.style.width = `${clamp(density, 4, 100)}%`;
    dom.customMines.max = String(maxMines);
    dom.customError.textContent = "";
    return { rows, cols, mines };
  }

  function applyCustom() {
    const { rows, cols, mines } = readCustomForm();
    // 回写清理后的值，避免输入框停留在非法数字
    dom.customRows.value = String(rows);
    dom.customCols.value = String(cols);
    dom.customMines.value = String(mines);

    state.custom = { rows, cols, mines };
    writeJSON(STORE.custom, state.custom);
    dom.customModal.hidden = true;
    setDifficulty("custom", state.custom);
  }

  function bindStepper(parent) {
    const input = parent.querySelector("input");
    const step = (dir) => {
      const min = intOr(input.min, 1);
      const max = intOr(input.max, 999);
      const cur = intOr(input.value, min);
      input.value = String(clamp(cur + dir, min, max));
      syncCustomForm();
    };
    parent.querySelectorAll("button[data-step]").forEach((btn) => {
      btn.addEventListener("click", () => step(Number(btn.dataset.step) || 1));
    });
    input.addEventListener("input", syncCustomForm);
    input.addEventListener("change", () => {
      const { rows, cols, mines } = readCustomForm();
      dom.customRows.value = String(rows);
      dom.customCols.value = String(cols);
      dom.customMines.value = String(mines);
      syncCustomForm();
    });
  }

  /* =======================================================
     15. 初始化与事件绑定
     ======================================================= */
  function loadSettings() {
    const savedMuted = readStr(STORE.muted, "false") === "true";
    state.muted = savedMuted;
    dom.soundToggle.dataset.muted = savedMuted ? "true" : "false";
    dom.soundToggle.setAttribute("aria-label", savedMuted ? "开启声音" : "关闭声音");

    const savedCustom = readJSON(STORE.custom, null);
    if (savedCustom && Number.isFinite(savedCustom.rows) && Number.isFinite(savedCustom.cols) && Number.isFinite(savedCustom.mines)) {
      const rows = clamp(savedCustom.rows, 5, 24);
      const cols = clamp(savedCustom.cols, 5, 40);
      const maxMines = Math.max(1, rows * cols - 9);
      state.custom = {
        rows,
        cols,
        mines: clamp(savedCustom.mines, 1, maxMines),
      };
    }

    const last = readStr(STORE.diff, "beginner");
    state.diff = ["beginner", "intermediate", "expert", "custom"].includes(last) ? last : "beginner";
    if (state.diff === "custom") {
      state.rows = state.custom.rows;
      state.cols = state.custom.cols;
      state.mines = state.custom.mines;
    } else {
      const p = PRESETS[state.diff];
      state.rows = p.rows;
      state.cols = p.cols;
      state.mines = p.mines;
    }
  }

  function bindEvents() {
    dom.board.addEventListener("pointerdown", onPointerDown);
    dom.board.addEventListener("pointermove", onPointerMove);
    dom.board.addEventListener("pointerup", onPointerUp);
    dom.board.addEventListener("pointercancel", clearPress);
    dom.board.addEventListener("contextmenu", onContextMenu);
    dom.board.addEventListener("mousedown", onMiddleDown);
    dom.board.addEventListener("dragstart", (e) => e.preventDefault());
    dom.boardShell.addEventListener("scroll", updateScrollFade, { passive: true });

    dom.restartBtn.addEventListener("click", () => {
      newGame();
    });
    dom.againBtn.addEventListener("click", () => {
      newGame();
    });
    dom.diffBtn.addEventListener("click", () => {
      hideResult(false);
      dom.diffTabs.classList.remove("is-prompt");
      void dom.diffTabs.offsetWidth;
      dom.diffTabs.classList.add("is-prompt");
      window.setTimeout(() => dom.diffTabs.classList.remove("is-prompt"), 900);
      dom.diffTabs.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });

    $$("button[data-diff]", dom.diffTabs).forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.dataset.diff === "custom") openCustom();
        else setDifficulty(btn.dataset.diff);
      });
    });

    dom.flagToggle.addEventListener("click", () => toggleFlagMode());

    dom.soundToggle.addEventListener("click", () => {
      state.muted = !state.muted;
      writeStr(STORE.muted, String(state.muted));
      dom.soundToggle.dataset.muted = state.muted ? "true" : "false";
      dom.soundToggle.setAttribute("aria-label", state.muted ? "开启声音" : "关闭声音");
    });

    dom.helpBtn.addEventListener("click", () => {
      if (dom.helpModal.hidden) openHelp();
      else closeHelp();
    });

    $$("[data-close]", document).forEach((el) => {
      el.addEventListener("click", () => {
        const which = el.dataset.close;
        if (which === "custom") closeCustom();
        else if (which === "help") closeHelp();
        else if (which === "pk") { pkCancel(); dom.msPkPanel.hidden = true; }
      });
    });

    dom.customApply.addEventListener("click", applyCustom);
    $$(".stepper", dom.customModal).forEach(bindStepper);

    dom.customRows.addEventListener("keydown", (e) => {
      if (e.key === "Enter") applyCustom();
    });
    dom.customCols.addEventListener("keydown", (e) => {
      if (e.key === "Enter") applyCustom();
    });
    dom.customMines.addEventListener("keydown", (e) => {
      if (e.key === "Enter") applyCustom();
    });

    document.addEventListener("keydown", onKeyDown);

    document.addEventListener("pointerdown", () => Sound.unlock(), { passive: true });

    document.addEventListener("click", (e) => {
      const btn = e.target.closest && e.target.closest("button");
      if (btn) Sound.ui();
    });

    window.addEventListener("resize", debounce(() => {
      resizeFx();
      fitBoard();
      updateScrollHint();
      updateGlider();
    }, 140));

    if (window.ResizeObserver) {
      const ro = new ResizeObserver(debounce(() => {
        fitBoard();
        updateScrollHint();
        updateGlider();
      }, 120));
      ro.observe(dom.stage);
    }

    dom.boardShell.addEventListener("scroll", () => {
      // 滚动时清掉长按计时，避免误插旗
      if (press && press.timer) {
        window.clearTimeout(press.timer);
        press.timer = 0;
      }
    }, { passive: true });
  }

  function debounce(fn, wait) {
    let timer = 0;
    return function debounced(...args) {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => fn.apply(this, args), wait);
    };
  }

  function watchPerformance() {
    if (lowFx) return;
    let frames = 0;
    let raf = 0;
    let done = false;
    const start = performance.now();
    function count() {
      if (done || lowFx) return;
      frames += 1;
      raf = requestAnimationFrame(count);
    }
    raf = requestAnimationFrame(count);
    /* 用墙钟时间统计，而不是等 rAF 累积到 1.4 秒：
       极慢设备上 rAF 本身只有一两帧，旧逻辑会一直等不到判断。 */
    window.setTimeout(() => {
      done = true;
      cancelAnimationFrame(raf);
      if (lowFx || document.hidden) return;
      const elapsed = Math.max(600, performance.now() - start);
      const fps = (frames * 1000) / elapsed;
      if (fps < 38) enableLowFx();
    }, 1800);
  }

  /* =======================================================
     16. PK 对战 / 公开战绩
     ======================================================= */
  function pkStatus(text) {
    if (dom.msPkStatus) dom.msPkStatus.textContent = text;
  }
  function pkShow(show) {
    if (!dom.msPkPanel) return;
    dom.msPkPanel.hidden = !show;
    if (show) pkCheckSession();
  }
  const PK_API_BASE = /^games\./i.test(location.hostname) ? "https://www.zfsnnb.dpdns.org" : "";
  async function pkCheckSession() {
    try {
      const r = await fetch(PK_API_BASE + "/api/games/session", { credentials: "include", headers: { accept: "application/json" } });
      const d = await r.json();
      pk.loggedIn = !!(d && d.ok && d.loggedIn);
      pk.user = d && d.user || null;
    } catch {
      pk.loggedIn = false;
    }
    if (dom.msPkLogin) dom.msPkLogin.hidden = !!pk.loggedIn;
    return pk.loggedIn;
  }
  function pkSocket() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const host = PK_API_BASE ? new URL(PK_API_BASE).host : location.host;
    let ws;
    try { ws = new WebSocket(proto + "//" + host + "/api/games/pk/ws"); }
    catch { pkStatus("当前浏览器无法建立 PK 连接"); return; }
    pk.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({
      type: "join", game: "minesweeper", mode: "classic",
      difficulty: state.diff, custom: state.diff === "custom" ? state.custom : null
    }));
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      pkMessage(msg);
    };
    ws.onclose = () => {
      if (pk.active && !pk.submitted) { pkStatus("连接断开，本局按弃权处理"); pk.active = false; }
      else if (pk.pending) pkStatus("匹配连接断开，请重试");
      pk.pending = false;
      if (dom.msPkStart) { dom.msPkStart.disabled = false; dom.msPkStart.textContent = "开始匹配"; }
      if (dom.msPkCancel) dom.msPkCancel.hidden = true;
    };
    ws.onerror = () => { if (!pk.active) pkStatus("PK 连接失败，请确认已登录 ZF 语音"); };
  }
  function pkStart() {
    if (pk.pending || pk.active) return;
    pkCheckSession().then((logged) => {
      if (!logged) { pkStatus("请先登录 ZF 语音，再开始 PK"); return; }
      pk.pending = true;
      pk.active = false;
      pk.submitted = false;
      pk.begun = false;
      pk.matchId = "";
      pkStatus("正在匹配相同难度的对手…");
      if (dom.msPkStart) { dom.msPkStart.disabled = true; dom.msPkStart.textContent = "匹配中…"; }
      if (dom.msPkCancel) dom.msPkCancel.hidden = false;
      if (dom.msPkVs) dom.msPkVs.hidden = true;
      if (pk.ws) { try { pk.ws.close(); } catch {} pk.ws = null; }
      pkSocket();
    });
  }
  function pkBegin(cfg) {
    if (!pk.active || !cfg || pk.begun) return;
    pk.begun = true;
    state.rows = cfg.rows || cfg.config && cfg.config.rows || state.rows;
    state.cols = cfg.cols || cfg.config && cfg.config.cols || state.cols;
    state.mines = cfg.mines || cfg.config && cfg.config.mines || state.mines;
    const source = cfg.config && cfg.config.mineIndexes ? cfg.config : cfg;
    state.diff = cfg.difficulty || state.diff;
    updateTabs();
    updateCustomLabel();
    newGame();
    state.pkBoard = source;
    beginGame(source.startIndex);
    revealCell(source.startIndex);
    fitBoard();
    centerBoardScroll();
    pkShow(false);
    pkStatus("对局开始，通关或踩雷后自动交卷");
    dom.live.textContent = "PK 对局开始，雷区与对手完全相同。";
  }
  function pkMessage(msg) {
    if (!msg || !msg.type) return;
    if (msg.type === "queued") {
      pk.pending = true;
      pkStatus("匹配中 · 当前在线 " + (msg.online || 1) + " 人");
      return;
    }
    if (msg.type === "matched") {
      pk.active = true;
      pk.pending = false;
      pk.submitted = false;
      pk.matchId = msg.matchId || "";
      pk.opponent = msg.opponent || null;
      if (dom.msPkCancel) dom.msPkCancel.hidden = true;
      if (dom.msPkVs) dom.msPkVs.hidden = false;
      if (dom.msPkMe) dom.msPkMe.textContent = (pk.user && (pk.user.displayName || pk.user.username)) || "你";
      if (dom.msPkOp) dom.msPkOp.textContent = pk.opponent ? (pk.opponent.displayName || "对手") : "对手";
      if (dom.msPkMeScore) dom.msPkMeScore.textContent = "准备中";
      if (dom.msPkOpScore) dom.msPkOpScore.textContent = "准备中";
      pkStatus("找到对手，倒计时后开始");
      return;
    }
    if (msg.type === "start") { pkBegin(msg.content); return; }
    if (msg.type === "result_saved") {
      pkStatus(msg.waiting ? "已交卷，等待对手…" : "双方已交卷，正在结算");
      return;
    }
    if (msg.type === "opponent_submitted") {
      if (dom.msPkOpScore) dom.msPkOpScore.textContent = "已交卷";
      pkStatus("对手已交卷，等待结算");
      return;
    }
    if (msg.type === "finish") { pkFinish(msg); return; }
    if (msg.type === "error") pkStatus(msg.message || "PK 服务返回错误");
  }
  function pkSendResult() {
    if (!pk.active || pk.submitted || !state.ended) return;
    pk.submitted = true;
    const result = {
      won: !!state.won,
      elapsedMs: Math.round(state.elapsedMs),
      accuracy: 0,
      progress: state.safeTotal ? state.revealed / state.safeTotal : 0,
      revealed: state.revealed,
      total: state.safeTotal
    };
    if (dom.msPkMeScore) {
      dom.msPkMeScore.textContent = state.won ? formatClock(state.elapsedMs) : Math.round(result.progress * 100) + "%";
    }
    if (pk.ws && pk.ws.readyState === 1) pk.ws.send(JSON.stringify({ type: "result", result }));
    pkStatus("已交卷，等待对手…");
  }
  function pkFinish(msg) {
    pk.active = false;
    pk.pending = false;
    pk.submitted = false;
    pk.begun = false;
    pkShow(true);
    const players = Array.isArray(msg.players) ? msg.players : [];
    let me = null, op = null;
    players.forEach((p) => {
      if (pk.user && p.id === pk.user.id) me = p;
      else if (!op) op = p;
    });
    if (!me) me = players[0] || null;
    if (!op) op = players[1] || null;
    const metricText = (p) => {
      if (!p || !p.metrics) return "—";
      return p.metrics.won ? formatClock(p.metrics.elapsedMs) : Math.round((p.metrics.progress || 0) * 100) + "%";
    };
    if (dom.msPkMe && me) dom.msPkMe.textContent = me.displayName || "你";
    if (dom.msPkOp && op) dom.msPkOp.textContent = op.displayName || "对手";
    if (dom.msPkMeScore && me) dom.msPkMeScore.textContent = metricText(me);
    if (dom.msPkOpScore && op) dom.msPkOpScore.textContent = metricText(op);
    pkStatus(msg.outcome === "win" ? "你赢了 · 战绩已记录" : msg.outcome === "loss" ? "这局输了 · 再来一次" : "平局 · 双方进度接近");
    if (dom.msPkStart) dom.msPkStart.textContent = "再来一局";
    if (pk.ws) { try { pk.ws.close(); } catch {} pk.ws = null; }
  }
  function pkCancel() {
    if (pk.ws && pk.ws.readyState === 1) { try { pk.ws.send(JSON.stringify({ type: "leave" })); } catch {} }
    pk.pending = false;
    pk.active = false;
    pk.submitted = false;
    pk.begun = false;
    if (pk.ws) { try { pk.ws.close(); } catch {} pk.ws = null; }
    if (dom.msPkStart) { dom.msPkStart.disabled = false; dom.msPkStart.textContent = "开始匹配"; }
    if (dom.msPkCancel) dom.msPkCancel.hidden = true;
    pkStatus("已取消，可重新匹配");
  }
  function saveSoloRecord() {
    if (pk.active) return;
    if (!dom.msPublic || !dom.msPublic.checked) {
      if (dom.msSaveState) dom.msSaveState.textContent = "未勾选公开：本局只保留在本机";
      return;
    }
    if (!state.won) {
      if (dom.msSaveState) dom.msSaveState.textContent = "只有通关记录才能保存到公开榜";
      return;
    }
    pkCheckSession().then((logged) => {
      if (!logged) {
        if (dom.msSaveState) dom.msSaveState.textContent = "请先登录 ZF 语音，再保存到公开榜";
        return;
      }
      fetch(PK_API_BASE + "/api/games/records", {
        method: "POST", credentials: "include",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          game: "minesweeper", mode: "classic", variant: state.rows + "x" + state.cols,
          difficulty: state.diff, elapsedMs: state.elapsedMs, accuracy: 0,
          metrics: {
            won: true, progress: 1, revealed: state.revealed, total: state.safeTotal,
            rows: state.rows, cols: state.cols, mines: state.mines
          }
        })
      }).then((r) => r.json()).then((d) => {
        if (!d || !d.ok) throw new Error(d && d.error || "保存失败");
        if (dom.msSaveState) dom.msSaveState.textContent = "已保存到公开榜，可在「战绩」查看";
      }).catch((e) => {
        if (dom.msSaveState) dom.msSaveState.textContent = e.message || "保存失败，请稍后再试";
      });
    });
  }

  if (dom.pkBtn) dom.pkBtn.addEventListener("click", () => {
    if (dom.msPkPanel.hidden) {
      pkShow(true);
      pkStatus("准备匹配相同难度的对手");
      if (dom.msPkStart) dom.msPkStart.textContent = "开始匹配";
    } else {
      pkCancel();
      dom.msPkPanel.hidden = true;
    }
  });
  if (dom.msPkStart) dom.msPkStart.addEventListener("click", pkStart);
  if (dom.msPkCancel) dom.msPkCancel.addEventListener("click", pkCancel);
  if (dom.msSaveBtn) dom.msSaveBtn.addEventListener("click", saveSoloRecord);

  function init() {
    loadSettings();
    if (reduceMotion()) enableLowFx();
    initBackground();
    initFx();
    bindEvents();
    updateCustomLabel();
    updateTabs();
    newGame();
    requestAnimationFrame(() => {
      updateGlider();
      fitBoard();
      centerBoardScroll();
    });

    const forceHigh = new URLSearchParams(location.search).get("fx") === "high";
    if (!lowFx && !forceHigh) window.setTimeout(watchPerformance, 1800);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

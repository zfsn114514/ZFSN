/* ═══════════════════════════════════════════════════════════════════
   方块世界主题 · 音效模块（WebAudio 实时合成）
   ───────────────────────────────────────────────────────────────────
   没有任何音频文件：所有声音都是几个振荡器 + 包络算出来的。
   默认音量 0.10（相当于游戏里"音乐/音效"滑条拉到 2 格），
   右上角按钮可一键静音，选择写进 localStorage。

   设计原则：
     · 只在第一次真实用户手势后创建 AudioContext（浏览器自动播放策略）；
     · 悬停音只给"可交互的大件"（按钮/导航/卡片），并做 60ms 节流，
       否则鼠标划过列表会变成噪音；
     · 音效永远只是增强，按钮按下本身有位移与凹陷反馈，不是唯一反馈。

   公开接口（window.ZFSNSfx）：
     play(name)        name: click | hover | success | error | open
     setMuted(bool) / isMuted()
     ensure()          手势后初始化（theme.js 会自动调用）
   ═══════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var STORE_KEY = 'zfsn_block_sound';
  var muted = false;
  try { muted = localStorage.getItem(STORE_KEY) === 'off'; } catch (_) {}

  var ctx = null;
  var master = null;
  var VOLUME = 0.10;
  var lastHover = 0;

  function ensure() {
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume().catch(function () {});
      return ctx;
    }
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : VOLUME;
      master.connect(ctx.destination);
    } catch (_) { ctx = null; }
    return ctx;
  }

  /* 单个音：type 波形、f0→f1 扫频、d 时长、gain 峰值 */
  function tone(type, f0, f1, d, gain, delay) {
    if (!ctx) return;
    var t0 = ctx.currentTime + (delay || 0);
    var osc = ctx.createOscillator();
    var g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t0);
    if (f1 && f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + d);
    /* 快速起音 + 指数收尾，听起来像"咔嗒"而不是"嘀——" */
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
    osc.connect(g); g.connect(master);
    osc.start(t0); osc.stop(t0 + d + 0.02);
  }

  /* 白噪声脉冲：用于"石屑"的沙沙声 */
  function noise(d, gain, delay) {
    if (!ctx) return;
    var t0 = ctx.currentTime + (delay || 0);
    var len = Math.max(1, Math.floor(ctx.sampleRate * d));
    var buf = ctx.createBuffer(1, len, ctx.sampleRate);
    var data = buf.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    var src = ctx.createBufferSource();
    var g = ctx.createGain();
    g.gain.value = gain;
    var filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1800;
    src.buffer = buf;
    src.connect(filter); filter.connect(g); g.connect(master);
    src.start(t0);
  }

  var SOUNDS = {
    click: function () { tone('square', 620, 480, 0.07, 0.20); noise(0.04, 0.10); },
    hover: function () { tone('square', 1180, 1180, 0.035, 0.05); },
    open: function () { tone('square', 420, 700, 0.10, 0.14); },
    success: function () { tone('square', 523, 523, 0.09, 0.16); tone('square', 659, 659, 0.09, 0.14, 0.09); tone('square', 784, 784, 0.14, 0.14, 0.18); },
    error: function () { tone('sawtooth', 240, 110, 0.22, 0.16); noise(0.12, 0.06); }
  };

  function play(name) {
    if (muted) return;
    if (!ensure()) return;
    var fn = SOUNDS[name] || SOUNDS.click;
    try { fn(); } catch (_) {}
  }

  function setMuted(next) {
    muted = !!next;
    try { localStorage.setItem(STORE_KEY, muted ? 'off' : 'on'); } catch (_) {}
    if (master && ctx) {
      master.gain.setTargetAtTime(muted ? 0 : VOLUME, ctx.currentTime, 0.01);
    }
  }

  /* ── 全局委托 ────────────────────────────────────────────────────
     只挂一次；用捕获阶段，保证即使页面 stopPropagation 也能发声。 */
  function attach() {
    if (attach.done) return;
    attach.done = true;

    var HOVER_SEL = '.btn, .nav button, .card, .vcard, .hs-card, .sgame, .mc-hud button, .vt-option';
    var CLICK_SEL = 'button, a, summary, [role=button], .btn, .card, .vcard, .hs-card, .sgame';

    document.addEventListener('pointerdown', function (e) {
      /* 首次手势解锁音频上下文 */
      ensure();
      var t = e.target.closest ? e.target.closest(CLICK_SEL) : null;
      if (!t) return;
      if (t.disabled || t.getAttribute('aria-disabled') === 'true') return;
      play('click');
    }, true);

    document.addEventListener('pointerover', function (e) {
      var t = e.target.closest ? e.target.closest(HOVER_SEL) : null;
      if (!t) return;
      var now = performance.now();
      if (now - lastHover < 60) return;
      lastHover = now;
      play('hover');
    }, true);

    /* 键盘用户：回车/空格激活同样有反馈 */
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var t = document.activeElement;
      if (t && t.closest && t.closest(CLICK_SEL)) play('click');
    }, true);
  }

  window.ZFSNSfx = {
    play: play,
    ensure: ensure,
    attach: attach,
    setMuted: setMuted,
    isMuted: function () { return muted; }
  };
})();

/* ═══════════════════════════════════════════════════════════════════
   方块世界主题 · 加载器（theme.js）
   ───────────────────────────────────────────────────────────────────
   职责：决定"当前这一页要不要显示方块皮肤"，然后：
     1. 打上 html[data-block-theme=on]（所有皮肤样式的作用域开关）
     2. 非主站页面自己注入 tokens.css / components.css
     3. 生成纹理、挂音效、右上角 HUD（音效 + 昼夜）、页脚版权声明
     4. 主题被切走时完整回滚，页面恢复原样

   和现有主题系统的关系：
     · 主站 / 打字练习页已经由 assets/js/appearance.js 管理主题，
       它会按需加载 block 的 CSS 并自己设置 data-theme；
       这里只监听 zfsn:appearance 事件，负责"皮肤之外的 JS 部分"。
     · 语音 / 管理 / AI / 游戏等独立页面不加载 appearance.js，
       由本文件读取访客偏好与站点默认值后自行决定。

   版本号：CSS/JS 走 ?v= 手写版本，改完记得一起改（资源未接哈希管线）。
   ═══════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var THEME = 'blockcraft';
  var VERSION = '20261213e';
  var CSS = [
    '/assets/css/block/tokens.css?v=' + VERSION,
    '/assets/css/block/components.css?v=' + VERSION,
    '/assets/css/block/world.css?v=' + VERSION
  ];
  var PREF_KEY = 'zfsn_visitor_theme_v1';
  var SITE_CACHE_KEY = 'zfsn_site_appearance_v1';
  var MODE_KEY = 'zfsn_block_mode';

  var root = document.documentElement;
  var state = { on: false, managed: false, links: [], hud: null, legal: null, world: null, logo: null, status: null, fetched: false };

  function ls(key) { try { return localStorage.getItem(key); } catch (_) { return null; } }

  function visitorTheme() {
    var v = ls(PREF_KEY);
    return v || null;
  }

  function cachedSiteTheme() {
    try {
      var s = JSON.parse(ls(SITE_CACHE_KEY) || 'null');
      return s && s.theme ? s.theme : null;
    } catch (_) { return null; }
  }

  function decidedByPreference() {
    var pref = visitorTheme();
    if (pref) return pref === THEME;
    var cached = cachedSiteTheme();
    if (cached) return cached === THEME;
    return null;
  }

  /* 独立页面没有 appearance.js，需要问一次接口拿站点默认主题。
     成功后会写进同一个缓存键，之后不再请求。 */
  function fetchSiteTheme() {
    if (state.fetched) return;
    state.fetched = true;
    fetch('/api/appearance', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!data || !data.settings) return;
        try { localStorage.setItem(SITE_CACHE_KEY, JSON.stringify(data.settings)); } catch (_) {}
        if (!visitorTheme()) apply(data.settings.theme === THEME);
      })
      .catch(function () {});
  }

  function injectCss() {
    if (state.managed || state.links.length) return;
    CSS.forEach(function (href) {
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      link.dataset.zfsBlock = '1';
      document.head.appendChild(link);
      state.links.push(link);
    });
  }

  function removeCss() {
    state.links.forEach(function (link) { if (link.parentNode) link.parentNode.removeChild(link); });
    state.links = [];
  }

  function applyMode(mode, animate) {
    /* 2026-12-13：站点默认固定在白天（用户确认的样张口径）。
       只有访客自己按过右上角太阳/月亮，才用他存下的选择。 */
    var next = mode || ls(MODE_KEY) || 'day';
    if (next !== 'day' && next !== 'night') next = 'day';
    root.dataset.blockMode = next;
    if (animate) skyWipe(next);
    updateModeButton();
  }

  function skyWipe(mode) {
    if (!state.on) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var el = document.createElement('div');
    el.className = 'mc-sky-wipe ' + (mode === 'day' ? 'to-day' : 'to-night');
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 700);
  }

  function buildHud() {
    if (state.hud) return;
    var hud = document.createElement('div');
    hud.className = 'mc-hud';
    hud.innerHTML =
      '<button type="button" data-mc-sound aria-label="音效开关"></button>' +
      '<button type="button" data-mc-mode aria-label="切换白天/黑夜"></button>';
    document.body.appendChild(hud);
    state.hud = hud;

    hud.querySelector('[data-mc-sound]').addEventListener('click', function () {
      var next = !window.ZFSNSfx.isMuted();
      window.ZFSNSfx.setMuted(next);
      updateSoundButton();
      if (!next) window.ZFSNSfx.play('success');
    });
    hud.querySelector('[data-mc-mode]').addEventListener('click', function () {
      var next = root.dataset.blockMode === 'day' ? 'night' : 'day';
      try { localStorage.setItem(MODE_KEY, next); } catch (_) {}
      applyMode(next, true);
      window.ZFSNSfx.play('open');
    });
    updateSoundButton();
    updateModeButton();
  }

  function updateSoundButton() {
    if (!state.hud || !window.ZFSNSfx) return;
    var btn = state.hud.querySelector('[data-mc-sound]');
    if (!btn) return;
    var muted = window.ZFSNSfx.isMuted();
    btn.textContent = muted ? '\uD83D\uDD07' : '\uD83D\uDD0A';
    btn.setAttribute('aria-pressed', String(!muted));
    btn.title = muted ? '音效：关（点击开启）' : '音效：开（点击静音）';
  }

  function updateModeButton() {
    if (!state.hud) return;
    var btn = state.hud.querySelector('[data-mc-mode]');
    if (!btn) return;
    var day = root.dataset.blockMode === 'day';
    btn.textContent = day ? '\u2600' : '\u263E';
    btn.title = day ? '当前：白天（点击入夜）' : '当前：黑夜（点击天亮）';
  }

  function ensureLegal() {
    if (state.legal) return;
    var footer = document.querySelector('footer');
    if (!footer) return;
    var existing = footer.querySelector('.mc-legal');
    if (existing) { state.legal = existing; return; }
    var p = document.createElement('p');
    p.className = 'mc-legal';
    p.textContent = '非官方粉丝风格设计，与 Mojang 和 Microsoft 无关。纹理、图标与音效由本站程序生成，壁纸由站长提供。';
    footer.appendChild(p);
    state.legal = p;
  }

  /* ── 世界层：壁纸 ───────────────────────────────────────────────
     插到 body 最前面，z-index:0；内容层与顶栏都在它上面。 */
  function buildWorld() {
    if (state.world) return;
    var el = document.createElement('div');
    el.className = 'mc-world';
    el.setAttribute('aria-hidden', 'true');
    document.body.insertBefore(el, document.body.firstChild);
    state.world = el;
  }

  /* ── 石纹积木 Logo ─────────────────────────────────────────────
     用 canvas 逐格画 5×7 像素字，2 倍分辨率保证视网膜屏不糊。
     画完才给 .name 加 mc-logo-on，字体/脚本失败时仍显示原来的文字。 */
  function drawBlockLogo() {
    var host = document.querySelector('#page-home .name');
    if (!host || state.logo) return;
    var cv = document.createElement('canvas');
    cv.className = 'mc-logo';
    cv.width = 1200;
    cv.height = 400;
    cv.setAttribute('aria-hidden', 'true');
    var x = cv.getContext('2d');
    if (!x) return;
    x.scale(2, 2);
    x.clearRect(0, 0, 600, 200);

    function R(seed) {
      var s = seed >>> 0;
      return function () {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
      };
    }

    var G = {
      Z: ['XXXXX', '....X', '...X.', '..X..', '.X...', 'X....', 'XXXXX'],
      F: ['XXXXX', 'X....', 'X....', 'XXXX.', 'X....', 'X....', 'X....'],
      S: ['.XXXX', 'X....', 'X....', '.XXX.', '....X', '....X', 'XXXX.'],
      N: ['X...X', 'XX..X', 'XX..X', 'X.X.X', 'X..XX', 'X..XX', 'X...X']
    };
    var C = 24, OX = 24, OY = 8, letters = 'ZFSN', cells = [];
    for (var li = 0; li < letters.length; li++) {
      var g = G[letters.charAt(li)], bx = OX + li * 6 * C;
      for (var ry = 0; ry < 7; ry++) {
        for (var cx = 0; cx < 5; cx++) {
          if (g[ry].charAt(cx) === 'X') cells.push({ x: bx + cx * C, y: OY + ry * C, row: ry, col: cx });
        }
      }
    }
    /* 向下厚度 + 黑描边 */
    x.fillStyle = '#141414';
    cells.forEach(function (cl) { x.fillRect(cl.x + 12, cl.y + 14, C + 4, C + 4); });
    x.fillStyle = '#0d0d0d';
    cells.forEach(function (cl) { x.fillRect(cl.x - 5, cl.y - 5, C + 10, C + 10); });
    /* 石块面：每格独立灰度 + 上左高光、下右暗边 + 噪点 */
    cells.forEach(function (cl, i) {
      var r = R(i * 37 + 11), v = Math.round((r() - 0.5) * 24), base = 186 + v;
      x.fillStyle = 'rgb(' + base + ',' + base + ',' + (base - 5) + ')';
      x.fillRect(cl.x, cl.y, C, C);
      x.fillStyle = 'rgba(255,255,255,.45)';
      x.fillRect(cl.x, cl.y, C, 1); x.fillRect(cl.x, cl.y, 1, C);
      x.fillStyle = 'rgba(0,0,0,.28)';
      x.fillRect(cl.x, cl.y + C - 1, C, 1); x.fillRect(cl.x + C - 1, cl.y, 1, C);
      for (var s = 0; s < 14; s++) {
        var q = r();
        x.fillStyle = q < 0.4 ? 'rgba(0,0,0,.14)' : q > 0.86 ? 'rgba(255,255,255,.35)' : 'rgba(0,0,0,.05)';
        x.fillRect(cl.x + 2 + (r() * 20 | 0), cl.y + 2 + (r() * 20 | 0), 2 + (q > 0.86 ? 1 : 0), 1);
      }
    });
    /* 裂缝 */
    var cr = R(99);
    for (var k = 0; k < 14; k++) {
      var cx3 = OX + (cr() * 520 | 0), cy3 = OY + (cr() * 150 | 0);
      x.fillStyle = 'rgba(0,0,0,.25)';
      x.fillRect(cx3, cy3, 4, 1); x.fillRect(cx3 + 4, cy3 + 1, 3, 1); x.fillRect(cx3 + 7, cy3 + 2, 2, 1);
    }
    /* 苔藓与垂藤：只长在字的上沿和左沿 */
    var mr = R(123), edge = cells.filter(function (cl) { return cl.row === 0 || cl.col === 0; });
    for (var m = 0; m < 12; m++) {
      var cl2 = edge[(mr() * edge.length) | 0];
      if (!cl2) continue;
      var mx = cl2.x + 2 + (mr() * 12 | 0), my = cl2.y + 1;
      x.fillStyle = '#5f8f35'; x.fillRect(mx, my, 9, 3);
      x.fillStyle = '#7fbf4a'; x.fillRect(mx + 2, my - 2, 5, 2); x.fillRect(mx + 7, my + 2, 2, 2);
      if (mr() < 0.6) { x.fillStyle = '#4f7f2a'; x.fillRect(mx + 3, my + 3, 2, 5 + (mr() * 6 | 0)); }
    }
    for (var b = 0; b < 6; b++) {
      var cl3 = cells[(mr() * cells.length) | 0];
      x.fillStyle = mr() < 0.5 ? '#5f8f35' : '#4a7628';
      x.fillRect(cl3.x + 2, cl3.y + C - 4, 6, 4);
      x.fillStyle = '#7fbf4a'; x.fillRect(cl3.x + 4, cl3.y + C - 6, 3, 2);
    }

    host.appendChild(cv);
    host.classList.add('mc-logo-on');
    state.logo = { canvas: cv, host: host };
  }

  /* ── 首页状态条：心 / 饥饿 / 等级 / 经验 ────────────────────── */
  function drawPixelRow(cv, rows, colors) {
    var x = cv.getContext('2d');
    if (!x) return;
    x.clearRect(0, 0, cv.width, cv.height);
    var cell = 4, step = 40, top = 2;
    for (var i = 0; i < 10; i++) {
      var ox = i * step + 2;
      for (var r = 0; r < rows.length; r++) {
        for (var c = 0; c < rows[r].length; c++) {
          var ch = rows[r].charAt(c);
          if (ch === '.') continue;
          x.fillStyle = colors[ch] || colors.X;
          x.fillRect(ox + c * cell, top + r * cell, cell, cell);
        }
      }
    }
  }

  function buildStatus() {
    if (state.status) return;
    var anchor = document.getElementById('home-stats');
    if (!anchor || !anchor.parentNode) return;
    var wrap = document.createElement('div');
    wrap.className = 'mc-status';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.innerHTML =
      '<div class="mc-status-row">' +
        '<canvas data-hearts width="400" height="40"></canvas>' +
        '<span class="mc-level">39</span>' +
        '<canvas data-hunger width="400" height="40"></canvas>' +
      '</div><div class="mc-xp"><i></i></div>';
    anchor.parentNode.insertBefore(wrap, anchor);

    drawPixelRow(wrap.querySelector('[data-hearts]'), [
      '..XX.XX..',
      '.XXXXXXX.',
      'XXXXXXXXX',
      'XXXXXXXXX',
      'XXXXXXXXX',
      '.XXXXXXX.',
      '..XXXXX..',
      '...XXX...',
      '....X....'
    ], { X: '#e23b30', o: '#ff7a68', v: '#8f1b14' });

    drawPixelRow(wrap.querySelector('[data-hunger]'), [
      '....XXXX.',
      '...XXXXXX',
      '..XXXXXXX',
      '..XXXXXXX',
      '..XXXXXX.',
      '...XXXX..',
      '..oXXX...',
      '.oo......',
      'oo.......'
    ], { X: '#b06a35', o: '#f0e2c2' });

    state.status = wrap;
  }

  function teardownExtras() {
    if (state.world && state.world.parentNode) state.world.parentNode.removeChild(state.world);
    state.world = null;
    if (state.logo) {
      if (state.logo.canvas.parentNode) state.logo.canvas.parentNode.removeChild(state.logo.canvas);
      state.logo.host.classList.remove('mc-logo-on');
      state.logo = null;
    }
    if (state.status && state.status.parentNode) state.status.parentNode.removeChild(state.status);
    state.status = null;
  }

  function activate() {
    if (state.on) {
      if (window.ZFSNSkin) window.ZFSNSkin.initTextures();
      ensureLegal();
      return;
    }
    state.on = true;
    root.dataset.blockTheme = 'on';
    if (!state.managed) injectCss();
    applyMode(null, false);
    buildWorld();
    drawBlockLogo();
    buildStatus();
    if (window.ZFSNSkin) window.ZFSNSkin.initTextures();
    if (window.ZFSNSfx) window.ZFSNSfx.attach();
    buildHud();
    ensureLegal();
    document.dispatchEvent(new CustomEvent('zfsn:block-theme', { detail: { on: true } }));
  }

  function deactivate() {
    if (!state.on) return;
    state.on = false;
    root.removeAttribute('data-block-theme');
    root.removeAttribute('data-block-mode');
    teardownExtras();
    if (!state.managed) removeCss();
    if (state.hud && state.hud.parentNode) state.hud.parentNode.removeChild(state.hud);
    state.hud = null;
    if (state.legal && state.legal.parentNode) state.legal.parentNode.removeChild(state.legal);
    state.legal = null;
    document.dispatchEvent(new CustomEvent('zfsn:block-theme', { detail: { on: false } }));
  }

  function apply(on) { if (on) activate(); else deactivate(); }

  /* 方块皮肤只在主站首页与打字练习页跟随站点主题。
     语音 / 后台 / AI / 画板 / 扫雷 / 节奏等独立页面保持自己的设计，
     避免 HUD（音效/昼夜）、页脚版权行、像素底纹这些碎片泄漏到别的界面。 */
  var ALLOWED_PATHS = { '/': 1, '/index.html': 1, '/typing': 1, '/typing/': 1, '/typing/index.html': 1 };
  function themeAllowed() { return !!ALLOWED_PATHS[location.pathname]; }

  function bindAppearance() {
    if (!themeAllowed()) return;
    state.managed = true;
    var seen = null;
    function sync(theme) {
      if (theme === seen) return;
      seen = theme;
      apply(theme === THEME);
    }
    document.addEventListener('zfsn:appearance', function (e) {
      if (e.detail && e.detail.theme) sync(e.detail.theme);
    });
    if (root.dataset.theme) sync(root.dataset.theme);
    if (window.MutationObserver) {
      new MutationObserver(function () { sync(root.dataset.theme || 'classic'); })
        .observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    }
  }

  function bindStandalone() {
    /* 独立页面一律不套方块皮肤（原因见 themeAllowed 的注释）。 */
    if (!themeAllowed()) return;
    var decision = decidedByPreference();
    if (decision === null) fetchSiteTheme();
    else apply(decision);

    window.addEventListener('storage', function (e) {
      if (e.key !== PREF_KEY) return;
      var pref = e.newValue;
      if (pref) apply(pref === THEME);
      else { var d = decidedByPreference(); if (d !== null) apply(d); }
    });
  }

  function boot() {
    if (!document.body) return;
    if (window.ZFSNAppearance) bindAppearance();
    else bindStandalone();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.ZFSNBlockTheme = {
    isOn: function () { return state.on; },
    version: VERSION,
    setMode: function (mode) { applyMode(mode, true); }
  };
})();

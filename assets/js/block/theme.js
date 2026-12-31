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
  var SAKURA = 'sakura';
  var VERSION = '20261231a';
  /* 同一套骨架上的两套皮肤：方块世界 / 樱花甜心。
     DOM（世界层、HUD、状态条、坐标条）完全复用，只换材质与配色；
     sakura.css 必须排在 world.css 之后，靠后置覆盖把石头改成奶油粉。 */
  var SKINS = {
    blockcraft: [
      '/assets/css/block/tokens.css?v=' + VERSION,
      '/assets/css/block/components.css?v=' + VERSION,
      '/assets/css/block/world.css?v=' + VERSION
    ],
    sakura: [
      '/assets/css/block/tokens.css?v=' + VERSION,
      '/assets/css/block/components.css?v=' + VERSION,
      '/assets/css/block/world.css?v=' + VERSION,
      '/assets/css/sakura.css?v=' + VERSION
    ]
  };
  var TEX_VARS = ['bg', 'panel', 'button', 'slot', 'dirt', 'grass', 'planks', 'deepslate'];
  function skinOf(theme) { return theme === THEME ? THEME : (theme === SAKURA ? SAKURA : null); }
  var PREF_KEY = 'zfsn_visitor_theme_v1';
  var SITE_CACHE_KEY = 'zfsn_site_appearance_v1';
  var MODE_KEY = 'zfsn_block_mode';

  var root = document.documentElement;
  var state = { on: false, skin: null, managed: false, links: [], hud: null, legal: null, world: null, logo: null, status: null, fetched: false };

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
    if (pref) return skinOf(pref);
    var cached = cachedSiteTheme();
    if (cached) return skinOf(cached);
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
        if (!visitorTheme()) apply(skinOf(data.settings.theme));
      })
      .catch(function () {});
  }

  function injectCss(skin) {
    if (state.managed || state.links.length) return;
    (SKINS[skin] || SKINS.blockcraft).forEach(function (href) {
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
      '<button type="button" data-mc-settings aria-label="设置">\u2699\uFE0E</button>' +
      '<button type="button" data-mc-mode aria-label="切换白天/黑夜"></button>' +
      '<button type="button" data-mc-notice aria-label="留言通知">\u2709\uFE0E<i class="mc-hud-dot" aria-hidden="true"></i></button>';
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
    hud.querySelector('[data-mc-settings]').addEventListener('click', function () {
      window.ZFSNSfx.play('open');
      location.href = '/admin/';
    });
    hud.querySelector('[data-mc-notice]').addEventListener('click', function () {
      window.ZFSNSfx.play('open');
      var guest = document.querySelector('body > .nav button[data-go="guest"]');
      if (guest) guest.click(); else location.hash = '#guest';
    });
    updateSoundButton();
    updateModeButton();
  }

  function updateSoundButton() {
    if (!state.hud || !window.ZFSNSfx) return;
    var btn = state.hud.querySelector('[data-mc-sound]');
    if (!btn) return;
    var muted = window.ZFSNSfx.isMuted();
    btn.textContent = muted ? '\u2715' : '\u266A';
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
    p.textContent = '非官方粉丝风格设计，与 Mojang 和 Microsoft 无关。部分纹理来自 Minecraft 原版素材，版权归 Mojang Studios 所有；壁纸由站长提供。';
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

  /* ── 苔石积木 Logo ─────────────────────────────────────────────
     首选：assets/branding/zfsn-mossy.png（抠好的透明底苔石字，
     纹理/藤蔓/黑厚度由设计图直接给出，边缘干净、光影自然）。
     加载失败才回退到 canvas 逐格绘制，保证离线/资源缺失时仍有字。 */
  function drawBlockLogo() {
    var host = document.querySelector('#page-home .name');
    if (!host || state.logo) return;
    var img = new Image();
    img.className = 'mc-logo';
    img.alt = 'ZFSN';
    img.setAttribute('aria-hidden', 'true');
    /* PNG 是 2.4:1，CSS 容器是 3:1，用 contain 保证不变形 */
    img.style.objectFit = 'contain';
    /* 内联滤镜盖掉 world.css 里原本给金块字准备的金色光晕 */
    img.style.filter =
      'drop-shadow(0 0 2px rgba(226,240,216,.30)) ' +
      'drop-shadow(0 0 14px rgba(96,142,72,.24)) ' +
      'drop-shadow(0 6px 0 rgba(10,12,8,.45)) ' +
      'brightness(1.02) saturate(1.04)';
    img.onload = function () {
      host.appendChild(img);
      host.classList.add('mc-logo-on');
      state.logo = { canvas: img, host: host };
    };
    img.onerror = function () { drawCanvasLogo(host); };
    img.src = '/assets/branding/zfsn-mossy.png?v=' + VERSION;
  }

  /* 回退方案：canvas 逐格画 5×7 像素字（透明 PNG 加载失败时用） */
  function drawCanvasLogo(host) {
    if (!host || state.logo) return;
    var cv = document.createElement('canvas');
    cv.className = 'mc-logo';
    cv.width = 1200;
    cv.height = 400;
    cv.setAttribute('aria-hidden', 'true');
    /* 内联滤镜盖掉 world.css 里原本给金块字准备的金色光晕 */
    cv.style.filter =
      'drop-shadow(0 0 2px rgba(226,240,216,.32)) ' +
      'drop-shadow(0 0 16px rgba(96,142,72,.28)) ' +
      'drop-shadow(0 9px 0 rgba(10,12,8,.55)) ' +
      'brightness(1.03) saturate(1.05)';
    var x = cv.getContext('2d');
    if (!x) return;
    x.scale(2, 2);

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
          if (g[ry].charAt(cx) === 'X') {
            cells.push({ x: bx + cx * C, y: OY + ry * C, row: ry, col: cx });
          }
        }
      }
    }

    var tex = { stone: null, vine: null };
    var src = { stone: 'mossy_stone_bricks', vine: 'vine' };
    Object.keys(src).forEach(function (key) {
      var img = new Image();
      img.onload = function () { tex[key] = img; paint(); };
      img.src = '/assets/mc/textures/' + src[key] + '.png';
    });

    function paint() {
      x.clearRect(0, 0, 600, 200);
      /* 向下厚度 + 深色描边：苔石边缘要像被光切过一样干净 */
      x.fillStyle = '#1b1e17';
      cells.forEach(function (cl) { x.fillRect(cl.x + 12, cl.y + 14, C + 4, C + 4); });
      x.fillStyle = '#050604';
      cells.forEach(function (cl) { x.fillRect(cl.x - 5, cl.y - 5, C + 10, C + 10); });

      cells.forEach(function (cl, i) {
        var r = R(i * 37 + 11);
        x.save();
        x.beginPath(); x.rect(cl.x, cl.y, C, C); x.clip();
        if (tex.stone && tex.stone.complete && tex.stone.naturalWidth) {
          x.translate(cl.x, cl.y);
          if (r() < 0.5) { x.translate(C, 0); x.scale(-1, 1); }
          if (r() < 0.35) { x.translate(0, C); x.scale(1, -1); }
          x.imageSmoothingEnabled = false;
          x.drawImage(tex.stone, 0, 0, 16, 16, 0, 0, C, C);
          x.restore();
          /* 每格明暗略有差异，拼起来才像不同苔石砖 */
          x.fillStyle = 'rgba(12,20,10,' + (0.04 + r() * 0.14).toFixed(3) + ')';
          x.fillRect(cl.x, cl.y, C, C);
          /* 苔石不是纯色：撒一层暗绿/亮灰颗粒，靠近参考图的苔藓质感 */
          for (var sp = 0; sp < 16; sp++) {
            var sx = cl.x + 1 + (r() * (C - 2) | 0);
            var sy = cl.y + 1 + (r() * (C - 2) | 0);
            var sw = r() < 0.2 ? 2 : 1;
            x.fillStyle = r() < 0.55
              ? 'rgba(20,38,18,' + (0.10 + r() * 0.20).toFixed(3) + ')'
              : 'rgba(235,244,228,' + (0.12 + r() * 0.24).toFixed(3) + ')';
            x.fillRect(sx, sy, sw, 1);
          }
          /* 上亮下暗的整格渐变，让平铺贴图有被光切过的体积感 */
          var vg = x.createLinearGradient(cl.x, cl.y, cl.x, cl.y + C);
          vg.addColorStop(0, 'rgba(240,248,235,.16)');
          vg.addColorStop(.55, 'rgba(0,0,0,0)');
          vg.addColorStop(1, 'rgba(10,16,9,.34)');
          x.fillStyle = vg;
          x.fillRect(cl.x, cl.y, C, C);
          /* 下半部叠藤蔓，做出参考图里从石缝长出的绿色 */
          if (tex.vine && tex.vine.complete && tex.vine.naturalWidth && cl.row >= 3 && r() < 0.62) {
            x.save();
            x.globalAlpha = 0.35 + r() * 0.35;
            x.imageSmoothingEnabled = false;
            x.drawImage(tex.vine, 0, 0, 16, 16, cl.x, cl.y, C, C);
            x.restore();
          }
        } else {
          var v = Math.round((r() - 0.5) * 26), base = 150 + v;
          x.fillStyle = 'rgb(' + base + ',' + (base + 10) + ',' + base + ')';
          x.fillRect(cl.x, cl.y, C, C);
          x.restore();
          for (var s = 0; s < 12; s++) {
            var q = r();
            x.fillStyle = q < 0.4 ? 'rgba(28,42,24,.22)' : q > 0.86 ? 'rgba(226,238,220,.55)' : 'rgba(60,80,50,.10)';
            x.fillRect(cl.x + 2 + (r() * 20 | 0), cl.y + 2 + (r() * 20 | 0), 2 + (q > 0.86 ? 1 : 0), 1);
          }
        }
        /* 上左冷灰高光、下右深灰暗边，做出苔石厚度 */
        x.fillStyle = 'rgba(235,245,225,.58)';
        x.fillRect(cl.x, cl.y, C, 2); x.fillRect(cl.x, cl.y, 2, C);
        x.fillStyle = 'rgba(18,20,16,.55)';
        x.fillRect(cl.x, cl.y + C - 2, C, 2); x.fillRect(cl.x + C - 2, cl.y, 2, C);
        /* 每格内再压一道极细的暗边，远看是方块接缝 */
        x.strokeStyle = 'rgba(10,12,8,.42)';
        x.lineWidth = 1;
        x.strokeRect(cl.x + 0.5, cl.y + 0.5, C - 1, C - 1);
      });
    }

    paint();
    host.appendChild(cv);
    host.classList.add('mc-logo-on');
    state.logo = { canvas: cv, host: host };
  }

  /* ── 首页状态条：心 / 饥饿 / 等级 / 经验 ──────────────────────
     生命与饥饿改用原版 HUD 的 9×9 贴图，CSS 里按整数倍放大。 */
  function heartsHtml(n, cls) {
    var s = '';
    for (var i = 0; i < n; i++) s += '<i></i>';
    return '<span class="' + cls + '">' + s + '</span>';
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
        heartsHtml(10, 'mc-hearts') +
        '<span class="mc-level">39</span>' +
        heartsHtml(10, 'mc-food') +
      '</div><div class="mc-xp"><i></i></div>';
    anchor.parentNode.insertBefore(wrap, anchor);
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

  /* 樱花皮肤不用像素噪点纹理：textures.js 会把 --mc-tex-* 写成内联变量，
     内联优先级高于样式表，不清掉的话奶油卡片上会浮着一层石头颗粒。 */
  function clearTextures() {
    TEX_VARS.forEach(function (name) { root.style.removeProperty('--mc-tex-' + name); });
  }

  function safe(fn) {
    try { fn(); } catch (err) { if (window.console && console.warn) console.warn('[block-theme]', err); }
  }

  function activate(skin) {
    skin = skin || THEME;
    /* 两套皮肤之间互切：先整体回滚再重建，避免金块 Logo / 版权行残留 */
    if (state.on && state.skin !== skin) deactivate();
    if (state.on) {
      if (skin === THEME && window.ZFSNSkin) window.ZFSNSkin.initTextures();
      if (skin === THEME) ensureLegal();
      return;
    }
    state.on = true;
    state.skin = skin;
    root.dataset.blockTheme = 'on';
    root.dataset.blockSkin = skin;
    if (!state.managed) injectCss(skin);
    applyMode(null, false);
    /* 属性先落地，世界层 / 像素 Logo / 贴图 / 音效 / HUD 这类装饰件逐个隔离：
       任何一块初始化失败都只丢那一块，不能把整套皮肤拖成"没有 data-block-theme"的半损坏状态 */
    safe(buildWorld);
    if (skin === THEME) {
      safe(drawBlockLogo);
      if (window.ZFSNSkin) safe(function () { window.ZFSNSkin.initTextures(); });
      safe(ensureLegal);
    } else {
      clearTextures();
    }
    safe(buildStatus);
    if (window.ZFSNSfx) safe(function () { window.ZFSNSfx.attach(); });
    safe(buildHud);
    document.dispatchEvent(new CustomEvent('zfsn:block-theme', { detail: { on: true, skin: skin } }));
  }

  function deactivate() {
    if (!state.on) return;
    state.on = false;
    state.skin = null;
    root.removeAttribute('data-block-theme');
    root.removeAttribute('data-block-skin');
    root.removeAttribute('data-block-mode');
    teardownExtras();
    if (!state.managed) removeCss();
    if (state.hud && state.hud.parentNode) state.hud.parentNode.removeChild(state.hud);
    state.hud = null;
    if (state.legal && state.legal.parentNode) state.legal.parentNode.removeChild(state.legal);
    state.legal = null;
    document.dispatchEvent(new CustomEvent('zfsn:block-theme', { detail: { on: false } }));
  }

  function apply(skin) { if (skin) activate(skin); else deactivate(); }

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
      try {
        apply(skinOf(theme));
      } catch (err) {
        /* 单次切换失败不能把 seen 卡死：回滚属性并清掉 seen，下一次外观事件还能重试 */
        seen = null;
        state.on = false;
        state.skin = null;
        root.removeAttribute('data-block-theme');
        root.removeAttribute('data-block-skin');
        root.removeAttribute('data-block-mode');
        if (window.console && console.error) console.error('[block-theme] switch failed', err);
      }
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
      if (pref) apply(skinOf(pref));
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
    skin: function () { return state.skin; },
    version: VERSION,
    setMode: function (mode) { applyMode(mode, true); }
  };
})();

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
  var VERSION = '20261213d';
  var CSS = [
    '/assets/css/block/tokens.css?v=' + VERSION,
    '/assets/css/block/components.css?v=' + VERSION
  ];
  var PREF_KEY = 'zfsn_visitor_theme_v1';
  var SITE_CACHE_KEY = 'zfsn_site_appearance_v1';
  var MODE_KEY = 'zfsn_block_mode';

  var root = document.documentElement;
  var state = { on: false, managed: false, links: [], hud: null, legal: null, fetched: false };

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
    var next = mode || ls(MODE_KEY) || (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'day' : 'night');
    if (next !== 'day' && next !== 'night') next = 'night';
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
    p.textContent = '非官方粉丝风格设计，与 Mojang 和 Microsoft 无关。所有纹理、图标与音效均由本站程序生成。';
    footer.appendChild(p);
    state.legal = p;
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
